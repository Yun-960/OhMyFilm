import { spawn } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FilmAudioTrack, FilmCandidate, FilmShot } from "../shared/film.js";
import { FILM_MAX_SOURCE_BYTES, filmMediaInput, readFilmAudioDuration, readFilmVideoInfo } from "./film-video.js";
import { ffmpegExecutable } from "./media-tools.js";
import { getWorkspaceMedia } from "./workspace.js";

export class FilmExportError extends Error {
  constructor(message: string, readonly statusCode = 400) { super(message); }
}

export const DEFAULT_FILM_FRAME_RATE = 30;
const DEFAULT_FILM_WIDTH = 1920;
const DEFAULT_FILM_HEIGHT = 1080;
const MAX_FILM_DURATION_SECONDS = 300;

export interface FilmExportOptions {
  /** Target output frame rate (`1..120`) or `"source"` to inherit the first shot's FPS. Defaults to 30. */
  fps?: number | "source";
  /** Even output frame width (`16..4096`). Defaults to 1920. */
  width?: number;
  /** Even output frame height (`16..4096`). Defaults to 1080. */
  height?: number;
  /** Optional global timeline audio tracks (narration, BGM, SFX) mixed over the assembled cut. */
  audioTracks?: readonly FilmAudioTrack[];
}

export interface ResolvedAudioOverlay {
  file: string;
  startSeconds: number;
  trimStartSeconds: number;
  trimEndSeconds?: number;
  volume: number;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  sourceDuration?: number;
}

export interface FilmExportMetadata {
  width: number;
  height: number;
  fps: number;
  durationSeconds: number;
}

interface Clip {
  video: string;
  sourceHasAudio: boolean;
  sourceFps?: number;
  audio?: string;
  start: number;
  frames: number;
  subtitle?: string;
  videoVolume: number;
  audioVolume: number;
  audioOffsetSeconds: number;
}

export async function exportFilm<T>(
  workspace: string,
  shots: FilmShot[],
  signal: AbortSignal,
  save: (file: string, metadata: FilmExportMetadata) => Promise<T>,
  options: FilmExportOptions = {},
): Promise<T> {
  const { width, height } = resolveExportDimensions(options.width, options.height);
  const { clips, totalFrames, frameRate } = await resolveFilmClips(workspace, shots, signal, options.fps);
  const overlays = await resolveAudioOverlays(workspace, options.audioTracks ?? [], signal);
  const temporary = await mkdtemp(path.join(tmpdir(), "ohmygame-film-"));
  const timescale = videoTimescale(frameRate);
  try {
    const concat = ["ffconcat version 1.0"];
    for (const [index, clip] of clips.entries()) {
      const name = `clip-${index}.mov`;
      await ffmpeg(normalizeClip(clip, name, frameRate, width, height, timescale), temporary, signal);
      concat.push(`file '${name}'`);
    }
    await writeFile(path.join(temporary, "film.ffconcat"), `${concat.join("\n")}\n`, "utf8");
    const captions = subtitles(clips, frameRate);
    if (captions) await writeFile(path.join(temporary, "film.srt"), captions, "utf8");
    const totalDurationSeconds = totalFrames / frameRate;
    const args: string[] = [
      "-protocol_whitelist", "file", "-f", "concat", "-safe", "1", "-i", "film.ffconcat",
    ];
    const subtitleInputIndex = captions ? 1 : -1;
    if (captions) args.push("-protocol_whitelist", "file", "-f", "srt", "-i", "film.srt");
    const overlayStartIndex = captions ? 2 : 1;
    for (const overlay of overlays) args.push(...filmMediaInput(overlay.file));

    if (overlays.length) {
      const { filterComplex, outputLabel } = buildAudioMixFilter({
        baseAudioInput: { index: 0, volume: 1 },
        overlays,
        overlayStartIndex,
        baseDurationSeconds: totalDurationSeconds,
      });
      args.push(
        "-filter_complex_threads", "2",
        "-filter_complex", filterComplex,
        "-map", "0:v:0",
        "-map", `[${outputLabel}]`,
      );
    } else {
      args.push("-map", "0:v:0", "-map", "0:a:0");
    }
    if (subtitleInputIndex >= 0) {
      args.push("-map", `${subtitleInputIndex}:s:0`, "-c:s", "mov_text", "-disposition:s:0", "default");
    }
    args.push(
      "-map_metadata", "-1", "-c:v", "copy", "-video_track_timescale", String(timescale),
      "-c:a", "aac", "-b:a", "192k",
      "-movflags", "+faststart", "-t", seconds(totalFrames, frameRate), "film.mp4",
    );
    await ffmpeg(args, temporary, signal);
    const result = path.join(temporary, "film.mp4");
    if (!(await stat(result)).size) throw new FilmExportError("FFmpeg did not produce a film.", 500);
    signal.throwIfAborted();
    return await save(result, {
      width,
      height,
      fps: frameRate,
      durationSeconds: Math.round(totalDurationSeconds * 1000) / 1000,
    });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function exportFilmSubtitles(
  workspace: string,
  shots: FilmShot[],
  signal: AbortSignal,
  fps?: number | "source",
): Promise<string> {
  if (!shots.some((shot) => shot.subtitle?.trim())) throw new FilmExportError("Add subtitle text before exporting subtitles.");
  const { clips, frameRate } = await resolveFilmClips(workspace, shots, signal, fps);
  return subtitles(clips, frameRate);
}

export function resolveExportDimensions(width?: number, height?: number): { width: number; height: number } {
  const w = width ?? DEFAULT_FILM_WIDTH;
  const h = height ?? DEFAULT_FILM_HEIGHT;
  if (![w, h].every((size) => Number.isSafeInteger(size) && size >= 16 && size <= 4096 && size % 2 === 0) || w * h > 4096 * 2160) {
    throw new FilmExportError("Use even export dimensions from 16 to 4096 pixels and up to 4096 × 2160 pixels total.");
  }
  return { width: w, height: h };
}

export function buildAudioMixFilter(options: {
  baseAudioInput?: { index: number; volume: number };
  overlays: readonly ResolvedAudioOverlay[];
  overlayStartIndex: number;
  baseDurationSeconds: number;
}): { filterComplex: string; outputLabel: string } {
  const filters: string[] = [];
  const inputs: string[] = [];
  if (options.baseAudioInput && options.baseAudioInput.volume > 0) {
    const { index, volume } = options.baseAudioInput;
    filters.push(
      `[${index}:a:0]aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS,volume=${volume},apad=whole_dur=${options.baseDurationSeconds.toFixed(6)}[base_a]`,
    );
    inputs.push("[base_a]");
  } else {
    filters.push(`anullsrc=r=48000:cl=stereo:d=${options.baseDurationSeconds.toFixed(6)}[base_a]`);
    inputs.push("[base_a]");
  }

  for (let i = 0; i < options.overlays.length; i++) {
    const track = options.overlays[i]!;
    const inputIdx = options.overlayStartIndex + i;
    const label = `ov_${i}`;
    const chain: string[] = [];
    if (track.trimStartSeconds > 0 || track.trimEndSeconds !== undefined) {
      const parts = [
        ...(track.trimStartSeconds > 0 ? [`start=${track.trimStartSeconds.toFixed(6)}`] : []),
        ...(track.trimEndSeconds !== undefined ? [`end=${track.trimEndSeconds.toFixed(6)}`] : []),
      ];
      chain.push(`atrim=${parts.join(":")}`);
    }
    chain.push("asetpts=PTS-STARTPTS", "aresample=48000", "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo");
    if (track.fadeInSeconds > 0) {
      chain.push(`afade=t=in:st=0:d=${track.fadeInSeconds.toFixed(6)}`);
    }
    if (track.fadeOutSeconds > 0) {
      const effectiveEnd = track.trimEndSeconds !== undefined
        ? track.trimEndSeconds
        : track.sourceDuration;
      if (effectiveEnd !== undefined && effectiveEnd > track.trimStartSeconds) {
        const clipDuration = effectiveEnd - track.trimStartSeconds;
        const fadeDuration = Math.min(track.fadeOutSeconds, clipDuration);
        const fadeStart = Math.max(0, clipDuration - fadeDuration);
        chain.push(`afade=t=out:st=${fadeStart.toFixed(6)}:d=${fadeDuration.toFixed(6)}`);
      }
    }
    if (track.volume !== 1) chain.push(`volume=${track.volume}`);
    const delayMs = Math.max(0, Math.round(track.startSeconds * 1000));
    if (delayMs > 0) chain.push(`adelay=${delayMs}:all=1`);
    filters.push(`[${inputIdx}:a:0]${chain.join(",")}[${label}]`);
    inputs.push(`[${label}]`);
  }

  if (inputs.length === 1) {
    return { filterComplex: filters.join(";"), outputLabel: "base_a" };
  }
  filters.push(
    `${inputs.join("")}amix=inputs=${inputs.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95:level=0:latency=1[aout]`,
  );
  return { filterComplex: filters.join(";"), outputLabel: "aout" };
}

async function resolveAudioOverlays(
  workspace: string,
  tracks: readonly FilmAudioTrack[],
  signal: AbortSignal,
): Promise<ResolvedAudioOverlay[]> {
  const overlays: ResolvedAudioOverlay[] = [];
  for (const track of tracks) {
    signal.throwIfAborted();
    const volume = track.volume ?? 1;
    if (volume <= 0) continue;
    const media = await getWorkspaceMedia(workspace, track.path).catch(() => {
      throw new FilmExportError(`Could not open audio track “${track.name}” in this project.`);
    });
    if (media.size > FILM_MAX_SOURCE_BYTES) throw new FilmExportError(`“${track.name}” exceeds the 1 GiB render input limit.`, 413);
    let sourceDuration: number | undefined;
    if (media.mediaType === "video") {
      const info = await readFilmVideoInfo(media.absolutePath, signal).catch(() => {
        throw new FilmExportError(`Could not inspect video audio track “${track.name}”.`);
      });
      if (!info.hasAudio) throw new FilmExportError(`Video “${track.name}” does not contain an audio track.`);
      if (track.fadeOutSeconds && track.trimEndSeconds === undefined) sourceDuration = info.duration;
    } else if (media.mediaType === "audio") {
      sourceDuration = track.fadeOutSeconds && track.trimEndSeconds === undefined
        ? await readFilmAudioDuration(media.absolutePath, signal)
        : undefined;
    } else {
      throw new FilmExportError(`“${track.name}” is not an audio file or a video with an audio track.`);
    }
    overlays.push({
      file: media.absolutePath,
      startSeconds: track.startSeconds,
      trimStartSeconds: track.trimStartSeconds ?? 0,
      trimEndSeconds: track.trimEndSeconds,
      volume,
      fadeInSeconds: track.fadeInSeconds ?? 0,
      fadeOutSeconds: track.fadeOutSeconds ?? 0,
      sourceDuration,
    });
  }
  return overlays;
}

function validateFps(fps: number | "source" | undefined, firstSourceFps?: number): number {
  if (fps === undefined) return DEFAULT_FILM_FRAME_RATE;
  if (fps === "source") return firstSourceFps ?? DEFAULT_FILM_FRAME_RATE;
  if (typeof fps !== "number" || !Number.isFinite(fps) || fps < 1 || fps > 120) {
    throw new FilmExportError("Choose an export frame rate between 1 and 120 fps, or \"source\".");
  }
  return Math.round(fps * 1000) / 1000;
}

async function resolveFilmClips(
  workspace: string,
  shots: FilmShot[],
  signal: AbortSignal,
  requestedFps?: number | "source",
) {
  if (!shots.length) throw new FilmExportError("Add a shot before exporting.");
  const rawClips: Array<Omit<Clip, "frames"> & { end: number }> = [];
  for (const shot of shots) {
    signal.throwIfAborted();
    rawClips.push(await resolveRawClip(workspace, shot, signal));
  }
  const frameRate = validateFps(requestedFps, rawClips[0]?.sourceFps);
  const maxFrames = Math.round(MAX_FILM_DURATION_SECONDS * frameRate);
  const clips: Clip[] = [];
  let totalFrames = 0;
  for (let index = 0; index < rawClips.length; index++) {
    const raw = rawClips[index]!;
    const label = shots[index]!.title || shots[index]!.id;
    const frames = Math.floor((raw.end - raw.start) * frameRate + 1e-6);
    if (frames < 1) throw new FilmExportError(`“${label}” has no playable video in its trim range.`);
    totalFrames += frames;
    if (totalFrames > maxFrames) throw new FilmExportError("Film export supports up to five minutes.", 413);
    const { end: _end, ...clip } = raw;
    clips.push({ ...clip, frames });
  }
  signal.throwIfAborted();
  return { clips, totalFrames, frameRate };
}

async function resolveRawClip(workspace: string, shot: FilmShot, signal: AbortSignal) {
  const label = shot.title || shot.id;
  const selectedVideo = shot.candidates.find((candidate) => candidate.id === shot.selectedVideoId);
  if (!selectedVideo) throw new FilmExportError(`Choose a video for “${label}”.`);
  const video = await sourceFile(workspace, selectedVideo, "video");
  const { duration, hasAudio, fps } = await readFilmVideoInfo(video, signal).catch(() => {
    throw new FilmExportError(`The video selected for “${label}” could not be read.`);
  });
  const start = shot.trimStartSeconds ?? 0;
  const end = Math.min(shot.trimEndSeconds ?? start + shot.durationSeconds, duration);
  const selectedAudio = shot.candidates.find((candidate) => candidate.id === shot.selectedAudioId);
  const audio = selectedAudio ? await sourceFile(workspace, selectedAudio, "audio") : undefined;
  return {
    video, sourceHasAudio: hasAudio, sourceFps: fps, ...(audio ? { audio } : {}), start, end,
    ...(shot.subtitle?.trim() ? { subtitle: shot.subtitle } : {}),
    videoVolume: shot.videoVolume ?? 1,
    audioVolume: shot.audioVolume ?? 1,
    audioOffsetSeconds: shot.audioOffsetSeconds ?? 0,
  };
}

async function sourceFile(workspace: string, candidate: FilmCandidate, expected: "video" | "audio"): Promise<string> {
  try {
    const media = await getWorkspaceMedia(workspace, candidate.path);
    if (media.mediaType !== expected) throw new FilmExportError(`“${candidate.name}” is not a ${expected} file.`);
    if (media.size > FILM_MAX_SOURCE_BYTES) throw new FilmExportError(`“${candidate.name}” exceeds the 1 GiB render input limit.`, 413);
    return media.absolutePath;
  } catch (cause) {
    if (cause instanceof FilmExportError) throw cause;
    throw new FilmExportError(`Could not open “${candidate.name}” in this project.`);
  }
}

function videoTimescale(frameRate: number): number {
  return Math.max(1000, Math.round(frameRate * 1000));
}

function normalizeClip(clip: Clip, name: string, frameRate: number, width: number, height: number, timescale: number): string[] {
  const audioInputs: string[] = [];
  const filters = [
    `[0:v:0]scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${frameRate},tpad=stop_mode=clone:stop_duration=0.1,format=yuv420p,setpts=PTS-STARTPTS[v]`,
  ];
  const audio = (index: number, volume: number, label: string, offsetSeconds = 0) => {
    const chain: string[] = [];
    if (offsetSeconds < 0) chain.push(`atrim=start=${(-offsetSeconds).toFixed(6)}`);
    chain.push(
      "aresample=48000",
      "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo",
      "asetpts=PTS-STARTPTS",
      `volume=${volume}`,
    );
    if (offsetSeconds > 0) chain.push(`adelay=${Math.round(offsetSeconds * 1000)}:all=1`);
    chain.push("apad");
    filters.push(`[${index}:a:0]${chain.join(",")}[${label}]`);
    audioInputs.push(`[${label}]`);
  };
  if (clip.sourceHasAudio && clip.videoVolume > 0) audio(0, clip.videoVolume, "original");
  const overlay = clip.audio && clip.audioVolume > 0 ? clip.audio : undefined;
  if (overlay) audio(1, clip.audioVolume, "overlay", clip.audioOffsetSeconds);
  if (audioInputs.length === 2) filters.push(`${audioInputs.join("")}amix=inputs=2:normalize=0,alimiter=limit=0.95:level=0:latency=1[a]`);
  else if (audioInputs.length === 1) filters.push(`${audioInputs[0]}anull[a]`);
  else filters.push("anullsrc=r=48000:cl=stereo[a]");
  return [
    "-ss", clip.start.toFixed(6), ...filmMediaInput(clip.video), ...(overlay ? filmMediaInput(overlay) : []),
    "-filter_complex_threads", "2", "-filter_complex", filters.join(";"),
    "-map", "[v]", "-map", "[a]", "-map_metadata", "-1",
    "-threads", "2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-bf", "0",
    "-video_track_timescale", String(timescale), "-frames:v", String(clip.frames),
    "-maxrate", "12M", "-bufsize", "24M", "-c:a", "pcm_s16le",
    "-t", seconds(clip.frames, frameRate), name,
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

function seconds(frames: number, frameRate: number): string {
  return (frames / frameRate).toFixed(6);
}

function subtitles(clips: Clip[], frameRate: number): string {
  const captions: string[] = [];
  let frame = 0;
  for (const clip of clips) {
    if (clip.subtitle) {
      const text = clip.subtitle.trim().split(/\r?\n/).filter((line) => line.trim()).join("\n");
      captions.push(`${captions.length + 1}\n${timecode(frame, frameRate)} --> ${timecode(frame + clip.frames, frameRate)}\n${text}\n`);
    }
    frame += clip.frames;
  }
  return captions.join("\n");
}

function timecode(frame: number, frameRate: number): string {
  const milliseconds = Math.round(frame * 1000 / frameRate);
  const parts = [Math.floor(milliseconds / 3_600_000), Math.floor(milliseconds / 60_000) % 60, Math.floor(milliseconds / 1000) % 60];
  return `${parts.map((part) => String(part).padStart(2, "0")).join(":")},${String(milliseconds % 1000).padStart(3, "0")}`;
}
