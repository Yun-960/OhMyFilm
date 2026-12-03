import { spawn } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ALL_FORMATS, FilePathSource, Input } from "mediabunny";
import type { FilmCandidate, FilmShot } from "../shared/film.js";
import { ffmpegExecutable } from "./media-tools.js";
import { getWorkspaceMedia } from "./workspace.js";

export class FilmExportError extends Error {
  constructor(message: string, readonly statusCode = 400) { super(message); }
}

const FRAME_RATE = 30;
const MAX_FILM_FRAMES = 300 * FRAME_RATE;
const MAX_SOURCE_BYTES = 1024 * 1024 * 1024;
const ALLOWED_CONTAINERS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,wav,ogg,aac,flac,avi,mpegts";

interface Clip {
  video: string;
  sourceHasAudio: boolean;
  audio?: string;
  start: number;
  frames: number;
  subtitle?: string;
  videoVolume: number;
  audioVolume: number;
}

export async function exportFilm<T>(
  workspace: string,
  shots: FilmShot[],
  signal: AbortSignal,
  save: (file: string) => Promise<T>,
): Promise<T> {
  if (!shots.length) throw new FilmExportError("Add a shot before exporting.");
  const clips: Clip[] = [];
  let totalFrames = 0;
  for (const shot of shots) {
    signal.throwIfAborted();
    const clip = await resolveClip(workspace, shot);
    totalFrames += clip.frames;
    if (totalFrames > MAX_FILM_FRAMES) throw new FilmExportError("Film export supports up to five minutes.", 413);
    clips.push(clip);
  }
  signal.throwIfAborted();
  const temporary = await mkdtemp(path.join(tmpdir(), "ohmygame-film-"));
  try {
    const concat = ["ffconcat version 1.0"];
    for (const [index, clip] of clips.entries()) {
      const name = `clip-${index}.mkv`;
      await ffmpeg(normalizeClip(clip, name), temporary, signal);
      concat.push(`file '${name}'`, `duration ${seconds(clip.frames)}`);
    }
    await writeFile(path.join(temporary, "film.ffconcat"), `${concat.join("\n")}\n`, "utf8");
    const captions = subtitles(clips);
    if (captions) await writeFile(path.join(temporary, "film.srt"), captions, "utf8");
    await ffmpeg([
      "-protocol_whitelist", "file", "-f", "concat", "-safe", "1", "-i", "film.ffconcat",
      ...(captions ? ["-protocol_whitelist", "file", "-f", "srt", "-i", "film.srt"] : []),
      "-map", "0:v:0", "-map", "0:a:0",
      ...(captions ? ["-map", "1:s:0", "-c:s", "mov_text", "-disposition:s:0", "default"] : []),
      "-map_metadata", "-1", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
      "-movflags", "+faststart", "-t", seconds(totalFrames), "film.mp4",
    ], temporary, signal);
    const result = path.join(temporary, "film.mp4");
    if (!(await stat(result)).size) throw new FilmExportError("FFmpeg did not produce a film.", 500);
    signal.throwIfAborted();
    return await save(result);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function resolveClip(workspace: string, shot: FilmShot): Promise<Clip> {
  const label = shot.title || shot.id;
  const selectedVideo = shot.candidates.find((candidate) => candidate.id === shot.selectedVideoId);
  if (!selectedVideo) throw new FilmExportError(`Choose a video for “${label}”.`);
  const video = await sourceFile(workspace, selectedVideo, "video");
  const { duration, hasAudio } = await videoInfo(video, label);
  const start = shot.trimStartSeconds ?? 0;
  const end = Math.min(shot.trimEndSeconds ?? start + shot.durationSeconds, duration);
  const frames = Math.floor((end - start) * FRAME_RATE + 1e-6);
  if (frames < 1) throw new FilmExportError(`“${label}” has no playable video in its trim range.`);
  const selectedAudio = shot.candidates.find((candidate) => candidate.id === shot.selectedAudioId);
  const audio = selectedAudio ? await sourceFile(workspace, selectedAudio, "audio") : undefined;
  return {
    video, sourceHasAudio: hasAudio, ...(audio ? { audio } : {}), start, frames,
    ...(shot.subtitle?.trim() ? { subtitle: shot.subtitle } : {}),
    videoVolume: shot.videoVolume ?? 1,
    audioVolume: shot.audioVolume ?? 1,
  };
}

async function sourceFile(workspace: string, candidate: FilmCandidate, expected: "video" | "audio"): Promise<string> {
  try {
    const media = await getWorkspaceMedia(workspace, candidate.path);
    if (media.mediaType !== expected) throw new FilmExportError(`“${candidate.name}” is not a ${expected} file.`);
    if (media.size > MAX_SOURCE_BYTES) throw new FilmExportError(`“${candidate.name}” exceeds the 1 GiB render input limit.`, 413);
    return media.absolutePath;
  } catch (cause) {
    if (cause instanceof FilmExportError) throw cause;
    throw new FilmExportError(`Could not open “${candidate.name}” in this project.`);
  }
}

async function videoInfo(file: string, label: string): Promise<{ duration: number; hasAudio: boolean }> {
  const input = new Input({ source: new FilePathSource(file), formats: ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error("Missing video track");
    const duration = await video.computeDuration() - await video.getFirstTimestamp();
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("Missing video duration");
    return { duration, hasAudio: Boolean(await input.getPrimaryAudioTrack()) };
  } catch {
    throw new FilmExportError(`The video selected for “${label}” could not be read.`);
  } finally {
    input.dispose();
  }
}

function mediaInput(file: string): string[] {
  return ["-protocol_whitelist", "file", "-format_whitelist", ALLOWED_CONTAINERS, "-i", file];
}

function normalizeClip(clip: Clip, name: string): string[] {
  const audioInputs: string[] = [];
  const filters = [
    "[0:v:0]scale=1920:1080:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,tpad=stop_mode=clone:stop_duration=0.1,format=yuv420p,setpts=PTS-STARTPTS[v]",
  ];
  const audio = (index: number, volume: number, label: string) => {
    filters.push(`[${index}:a:0]aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS,volume=${volume},apad[${label}]`);
    audioInputs.push(`[${label}]`);
  };
  if (clip.sourceHasAudio && clip.videoVolume > 0) audio(0, clip.videoVolume, "original");
  const overlay = clip.audio && clip.audioVolume > 0 ? clip.audio : undefined;
  if (overlay) audio(1, clip.audioVolume, "overlay");
  if (audioInputs.length === 2) filters.push(`${audioInputs.join("")}amix=inputs=2:normalize=0,alimiter=limit=0.95:level=0[a]`);
  else if (audioInputs.length === 1) filters.push(`${audioInputs[0]}anull[a]`);
  else filters.push("anullsrc=r=48000:cl=stereo[a]");
  return [
    "-ss", clip.start.toFixed(6), ...mediaInput(clip.video), ...(overlay ? mediaInput(overlay) : []),
    "-filter_complex_threads", "2", "-filter_complex", filters.join(";"),
    "-map", "[v]", "-map", "[a]", "-map_metadata", "-1",
    "-threads", "2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-bf", "0",
    "-maxrate", "12M", "-bufsize", "24M", "-c:a", "pcm_s16le",
    "-t", seconds(clip.frames), name,
  ];
}

function ffmpeg(args: string[], cwd: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let failure: Error | undefined;
    let diagnostics = "";
    const child = spawn(ffmpegExecutable(), ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args], {
      cwd, signal, windowsHide: true, stdio: ["ignore", "ignore", "pipe"],
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      diagnostics = (diagnostics + chunk).slice(-1800);
    });
    child.once("error", (error) => { failure = error; });
    child.once("close", (code) => {
      if (signal.aborted) reject(signal.reason);
      else if (failure || code !== 0) reject(new FilmExportError(`FFmpeg export failed: ${failure?.message ?? (diagnostics.trim() || `exit ${code}`)}`, 500));
      else resolve();
    });
  });
}

function seconds(frames: number): string {
  return (frames / FRAME_RATE).toFixed(6);
}

function subtitles(clips: Clip[]): string {
  const captions: string[] = [];
  let frame = 0;
  for (const clip of clips) {
    if (clip.subtitle) {
      const text = clip.subtitle.trim().split(/\r?\n/).filter((line) => line.trim()).join("\n");
      captions.push(`${captions.length + 1}\n${timecode(frame)} --> ${timecode(frame + clip.frames)}\n${text}\n`);
    }
    frame += clip.frames;
  }
  return captions.join("\n");
}

function timecode(frame: number): string {
  const milliseconds = Math.round(frame * 1000 / FRAME_RATE);
  const parts = [Math.floor(milliseconds / 3_600_000), Math.floor(milliseconds / 60_000) % 60, Math.floor(milliseconds / 1000) % 60];
  return `${parts.map((part) => String(part).padStart(2, "0")).join(":")},${String(milliseconds % 1000).padStart(3, "0")}`;
}
