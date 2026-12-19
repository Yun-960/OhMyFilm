import { spawn } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FilmAudioTrack, FilmCandidate, FilmShot } from "../shared/film.js";
import { FILM_MAX_SOURCE_BYTES, filmMediaInput, readFilmAudioTimeline, readFilmVideoInfo } from "./film-video.js";
import { ffmpegExecutable } from "./media-tools.js";
import { getWorkspaceMedia } from "./workspace.js";

export class FilmExportError extends Error {
  constructor(message: string, readonly statusCode = 400) { super(message); }
}

export const DEFAULT_FILM_FRAME_RATE = 30;
const DEFAULT_FILM_WIDTH = 1920;
const DEFAULT_FILM_HEIGHT = 1080;
const MAX_FILM_DURATION_SECONDS = 300;
const AUDIO_SAMPLE_RATE = 48_000;

export interface FilmExportOptions {
  /** Target output frame rate (`1..120`) or `"source"` to inherit the first shot's FPS. Defaults to 30. */
  fps?: number | "source";
  /** Even output frame width (`16..4096`). Defaults to 1920. */
  width?: number;
  /** Even output frame height (`16..4096`). Defaults to 1080. */
  height?: number;
  /** Optional global timeline audio tracks (narration, BGM, SFX) mixed over the assembled cut. */
  audioTracks?: readonly FilmAudioTrack[];
  /** Optional per-shot time coordinate basis (`"video"` default, or `"presentation"` for shared container timeline). */
  clipTimeBases?: readonly ("presentation" | "video" | undefined)[];
}

export interface ResolvedAudioOverlay {
  file: string;
  startSeconds: number;
  trimStartSeconds: number;
  trimEndSeconds?: number;
  volume: number;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  /** Audio track's presentation end timestamp in seconds (includes leading offset silence when audioStart > 0). */
  sourceAudioEndSeconds?: number;
  sourceDuration?: number;
}

export interface FilmExportMetadata {
  width: number;
  height: number;
  fps: number;
  frameCount: number;
  durationSeconds: number;
}

export interface FrameRateSpec {
  /** Exact rational numerator (e.g. `30000` for `30000/1001`, `24` for `24/1`). */
  num: number;
  /** Exact rational denominator (e.g. `1001` for `30000/1001`, `1` for `24/1`). */
  den: number;
  /** Full-precision floating-point rate (`num / den`). */
  exact: number;
  /** Display-rounded rate (`23.976`, `29.97`, `59.94`, `24`, `30`, etc.). */
  display: number;
  /** Exact FFmpeg rational expression (`"30000/1001"`, `"24"`, etc.). */
  ffmpegExpr: string;
  /** Video track timescale in ticks/sec where each frame has an exact integer tick duration. */
  timescale: number;
}

const STANDARD_NTSC_RATES = [
  { num: 24000, den: 1001, tol: 0.002 },
  { num: 30000, den: 1001, tol: 0.002 },
  { num: 48000, den: 1001, tol: 0.003 },
  { num: 60000, den: 1001, tol: 0.004 },
  { num: 120000, den: 1001, tol: 0.008 },
] as const;

interface Clip {
  video: string;
  sourceHasAudio: boolean;
  sourceVideoStartSeconds: number;
  sourceAudioStartSeconds?: number;
  sourceFps?: number;
  sourceFrameCount?: number;
  sourceFrameRateIsConstant?: boolean;
  sourceDuration: number;
  audio?: string;
  start: number;
  frames: number;
  audioSamples: number;
  exactDurationSeconds: number;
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
  const { clips, totalFrames, totalAudioSamples, frameRate } = await resolveFilmClips(
    workspace,
    shots,
    signal,
    options.fps,
    options.clipTimeBases,
  );
  const overlays = await resolveAudioOverlays(workspace, options.audioTracks ?? [], signal);
  const temporary = await mkdtemp(path.join(tmpdir(), "ohmygame-film-"));
  const timescale = frameRate.timescale;
  try {
    const concat = ["ffconcat version 1.0"];
    for (const [index, clip] of clips.entries()) {
      const name = `clip-${index}.mov`;
      await ffmpeg(normalizeClip(clip, name, frameRate, width, height), temporary, signal);
      concat.push(`file '${name}'`, `duration ${clip.exactDurationSeconds.toFixed(9)}`);
    }
    await writeFile(path.join(temporary, "film.ffconcat"), `${concat.join("\n")}\n`, "utf8");
    const captions = subtitles(clips, frameRate);
    if (captions) await writeFile(path.join(temporary, "film.srt"), captions, "utf8");
    const totalDurationSeconds = (totalFrames * frameRate.den) / frameRate.num;
    const args: string[] = [
      // Preserve overlay container timestamps consistently regardless of whether overlays have positive start offsets.
      ...(overlays.length ? ["-copyts"] : []),
      "-protocol_whitelist", "file", "-f", "concat", "-safe", "1", "-i", "film.ffconcat",
    ];
    const subtitleInputIndex = captions ? 1 : -1;
    if (captions) args.push("-protocol_whitelist", "file", "-f", "srt", "-i", "film.srt");
    const overlayStartIndex = captions ? 2 : 1;
    for (const overlay of overlays) args.push(...filmMediaInput(overlay.file));

    if (overlays.length) {
      const { filterComplex, outputLabel } = buildAudioMixFilter({
        baseAudioInput: { index: 0, volume: 1, continuousSamples: true },
        overlays,
        overlayStartIndex,
        baseDurationSeconds: totalDurationSeconds,
        totalSamples: totalAudioSamples,
      });
      args.push(
        "-filter_complex_threads", "2",
        "-filter_complex", filterComplex,
        "-map", "0:v:0",
        "-map", `[${outputLabel}]`,
      );
    } else {
      args.push(
        "-filter_complex_threads", "2",
        "-filter_complex", `[0:a:0]aresample=${AUDIO_SAMPLE_RATE},aformat=sample_fmts=fltp:sample_rates=${AUDIO_SAMPLE_RATE}:channel_layouts=stereo,asetpts=N/SR/TB,apad,atrim=end_sample=${totalAudioSamples},asetpts=N/SR/TB[aout]`,
        "-map", "0:v:0",
        "-map", "[aout]",
      );
    }
    if (subtitleInputIndex >= 0) {
      args.push("-map", `${subtitleInputIndex}:s:0`, "-c:s", "mov_text", "-disposition:s:0", "default");
    }
    args.push(
      "-map_metadata", "-1", "-c:v", "copy",
      "-video_track_timescale", String(timescale),
      "-movie_timescale", "240000",
      "-c:a", "aac", "-b:a", "192k",
      "-movflags", "+faststart", "film.mp4",
    );
    await ffmpeg(args, temporary, signal);
    const result = path.join(temporary, "film.mp4");
    if (!(await stat(result)).size) throw new FilmExportError("FFmpeg did not produce a film.", 500);
    signal.throwIfAborted();
    const verified = await readFilmVideoInfo(result, signal).catch(() => {
      signal.throwIfAborted();
      throw new FilmExportError("FFmpeg export did not produce a readable video.", 500);
    });
    const actualFrames = verified.frameCount ?? totalFrames;
    if (actualFrames !== totalFrames) {
      throw new FilmExportError(
        `FFmpeg export frame count (${actualFrames}) diverged from planned frame count (${totalFrames}).`,
        500,
      );
    }
    const durationTol = Math.max(0.08, (2.5 * frameRate.den) / frameRate.num);
    if (Math.abs(verified.duration - totalDurationSeconds) > durationTol) {
      throw new FilmExportError(
        `FFmpeg export video duration (${verified.duration.toFixed(3)}s) diverged from planned duration (${totalDurationSeconds.toFixed(3)}s).`,
        500,
      );
    }
    return await save(result, {
      width,
      height,
      fps: frameRate.display,
      frameCount: actualFrames,
      durationSeconds: Math.round(verified.duration * 1000) / 1000,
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
  baseAudioInput?: { index: number; volume: number; continuousSamples?: boolean; preserveTimeline?: boolean };
  overlays: readonly ResolvedAudioOverlay[];
  overlayStartIndex: number;
  baseDurationSeconds: number;
  totalSamples?: number;
}): { filterComplex: string; outputLabel: string } {
  const filters: string[] = [];
  const inputs: string[] = [];
  const baseSamples = options.totalSamples ?? Math.max(1, Math.round(options.baseDurationSeconds * AUDIO_SAMPLE_RATE));
  if (options.baseAudioInput && options.baseAudioInput.volume > 0) {
    const { index, volume, continuousSamples, preserveTimeline } = options.baseAudioInput;
    if (preserveTimeline) {
      // Pad leading silence from container t=0 up to the stream's actual start PTS so delayed audio stays aligned with video.
      filters.push(
        `[${index}:a:0]aresample=${AUDIO_SAMPLE_RATE}:first_pts=0,aformat=sample_fmts=fltp:sample_rates=${AUDIO_SAMPLE_RATE}:channel_layouts=stereo,volume=${volume},apad,atrim=end_sample=${baseSamples},asetpts=N/SR/TB[base_a]`,
      );
    } else {
      const ptsReset = continuousSamples ? "asetpts=N/SR/TB" : "asetpts=PTS-STARTPTS";
      filters.push(
        `[${index}:a:0]aresample=${AUDIO_SAMPLE_RATE},aformat=sample_fmts=fltp:sample_rates=${AUDIO_SAMPLE_RATE}:channel_layouts=stereo,${ptsReset},volume=${volume},apad,atrim=end_sample=${baseSamples},asetpts=N/SR/TB[base_a]`,
      );
    }
    inputs.push("[base_a]");
  } else {
    filters.push(`anullsrc=r=${AUDIO_SAMPLE_RATE}:cl=stereo,atrim=end_sample=${baseSamples},asetpts=N/SR/TB[base_a]`);
    inputs.push("[base_a]");
  }

  for (let i = 0; i < options.overlays.length; i++) {
    const track = options.overlays[i]!;
    const inputIdx = options.overlayStartIndex + i;
    const label = `ov_${i}`;
    const chain: string[] = [`aresample=${AUDIO_SAMPLE_RATE}:first_pts=0`];
    if (track.trimStartSeconds > 0 || track.trimEndSeconds !== undefined) {
      const parts = [
        ...(track.trimStartSeconds > 0 ? [`start=${track.trimStartSeconds.toFixed(6)}`] : []),
        ...(track.trimEndSeconds !== undefined ? [`end=${track.trimEndSeconds.toFixed(6)}`] : []),
      ];
      chain.push(`atrim=${parts.join(":")}`);
    }
    chain.push("asetpts=PTS-STARTPTS", `aformat=sample_fmts=fltp:sample_rates=${AUDIO_SAMPLE_RATE}:channel_layouts=stereo`);
    if (track.fadeInSeconds > 0) {
      chain.push(`afade=t=in:st=0:d=${track.fadeInSeconds.toFixed(6)}`);
    }
    if (track.fadeOutSeconds > 0) {
      const effectiveEnd = track.trimEndSeconds !== undefined
        ? track.trimEndSeconds
        : (track.sourceAudioEndSeconds ?? track.sourceDuration);
      if (effectiveEnd !== undefined && effectiveEnd > track.trimStartSeconds) {
        const clipDuration = effectiveEnd - track.trimStartSeconds;
        const fadeDuration = Math.min(track.fadeOutSeconds, clipDuration);
        const fadeStart = Math.max(0, clipDuration - fadeDuration);
        chain.push(`afade=t=out:st=${fadeStart.toFixed(6)}:d=${fadeDuration.toFixed(6)}`);
      }
    }
    if (track.volume !== 1) chain.push(`volume=${track.volume}`);
    const delaySamples = Math.max(0, Math.round(track.startSeconds * AUDIO_SAMPLE_RATE));
    if (delaySamples > 0) chain.push(`adelay=${delaySamples}S:all=1`);
    filters.push(`[${inputIdx}:a:0]${chain.join(",")}[${label}]`);
    inputs.push(`[${label}]`);
  }

  if (inputs.length === 1) {
    return { filterComplex: filters.join(";"), outputLabel: "base_a" };
  }
  filters.push(
    `${inputs.join("")}amix=inputs=${inputs.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95:level=0:latency=1,apad,atrim=end_sample=${baseSamples},asetpts=N/SR/TB[aout]`,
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
    let sourceAudioEndSeconds: number | undefined;
    let sourceDuration: number | undefined;
    if (media.mediaType === "video") {
      const info = await readFilmVideoInfo(media.absolutePath, signal).catch(() => {
        throw new FilmExportError(`Could not inspect video audio track “${track.name}”.`);
      });
      if (!info.hasAudio) throw new FilmExportError(`Video “${track.name}” does not contain an audio track.`);
      sourceAudioEndSeconds = info.audioEndSeconds ?? info.timeline.presentationEndSeconds;
      sourceDuration = info.audioDuration ?? info.duration;
    } else if (media.mediaType === "audio") {
      const audioTimeline = track.fadeOutSeconds && track.trimEndSeconds === undefined
        ? await readFilmAudioTimeline(media.absolutePath, signal)
        : undefined;
      sourceAudioEndSeconds = audioTimeline?.endSeconds;
      sourceDuration = audioTimeline?.durationSeconds;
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
      ...(sourceAudioEndSeconds !== undefined ? { sourceAudioEndSeconds } : {}),
      sourceDuration,
    });
  }
  return overlays;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const r = x % y;
    x = y;
    y = r;
  }
  return x || 1;
}

export function toFrameRateSpec(rawFps: number): FrameRateSpec {
  for (const ntsc of STANDARD_NTSC_RATES) {
    const exact = ntsc.num / ntsc.den;
    if (Math.abs(rawFps - exact) <= ntsc.tol) {
      return {
        num: ntsc.num,
        den: ntsc.den,
        exact,
        display: Math.round(exact * 1000) / 1000,
        ffmpegExpr: `${ntsc.num}/${ntsc.den}`,
        timescale: ntsc.num,
      };
    }
  }
  const roundedInt = Math.round(rawFps);
  if (Math.abs(rawFps - roundedInt) < 1e-4) {
    return {
      num: roundedInt,
      den: 1,
      exact: roundedInt,
      display: roundedInt,
      ffmpegExpr: String(roundedInt),
      timescale: Math.max(1000, roundedInt * 1000),
    };
  }
  const scaled = Math.max(1000, Math.round(rawFps * 1000));
  const divisor = gcd(scaled, 1000);
  const num = scaled / divisor;
  const den = 1000 / divisor;
  const exact = num / den;
  return {
    num,
    den,
    exact,
    display: Math.round(exact * 1000) / 1000,
    ffmpegExpr: den === 1 ? String(num) : `${num}/${den}`,
    timescale: scaled,
  };
}

function validateFps(fps: number | "source" | undefined, firstSourceFps?: number): FrameRateSpec {
  if (fps === undefined) return toFrameRateSpec(DEFAULT_FILM_FRAME_RATE);
  if (fps === "source") return toFrameRateSpec(firstSourceFps ?? DEFAULT_FILM_FRAME_RATE);
  if (typeof fps !== "number" || !Number.isFinite(fps) || fps < 1 || fps > 120) {
    throw new FilmExportError("Choose an export frame rate between 1 and 120 fps, or \"source\".");
  }
  return toFrameRateSpec(fps);
}

async function resolveFilmClips(
  workspace: string,
  shots: FilmShot[],
  signal: AbortSignal,
  requestedFps?: number | "source",
  clipTimeBases?: readonly ("presentation" | "video" | undefined)[],
) {
  if (!shots.length) throw new FilmExportError("Add a shot before exporting.");
  const rawClips: Array<Omit<Clip, "frames" | "audioSamples" | "exactDurationSeconds"> & { end: number; isFullEnd: boolean }> = [];
  for (let i = 0; i < shots.length; i += 1) {
    signal.throwIfAborted();
    rawClips.push(await resolveRawClip(workspace, shots[i]!, signal, clipTimeBases?.[i]));
  }
  const frameRate = validateFps(requestedFps, rawClips[0]?.sourceFps);
  const maxFrames = Math.round((MAX_FILM_DURATION_SECONDS * frameRate.num) / frameRate.den);
  const halfFrameSeconds = (0.5 * frameRate.den) / frameRate.num;
  const clips: Clip[] = [];
  let totalFrames = 0;
  let totalAudioSamples = 0;
  for (let index = 0; index < rawClips.length; index++) {
    const raw = rawClips[index]!;
    const label = shots[index]!.title || shots[index]!.id;
    const isFullClip = raw.start <= 1e-6 && raw.isFullEnd;
    const sameRate = raw.sourceFps !== undefined && Math.abs(raw.sourceFps - frameRate.exact) <= 0.005;
    // Only reuse raw packet count when the source is truly constant-frame-rate AND packetCount / fps matches full duration
    // within half a frame; VFR sources must compute output frames from actual duration so the tail is never truncated.
    const cfrMatchesDuration = raw.sourceFrameRateIsConstant === true
      && raw.sourceFrameCount !== undefined
      && Math.abs((raw.sourceFrameCount * frameRate.den) / frameRate.num - raw.sourceDuration) <= halfFrameSeconds;
    const frames = isFullClip && sameRate && cfrMatchesDuration
      ? raw.sourceFrameCount!
      : Math.floor(((raw.end - raw.start) * frameRate.num) / frameRate.den + 1e-4);
    if (frames < 1) throw new FilmExportError(`“${label}” has no playable video in its trim range.`);
    const prevTime = (totalFrames * frameRate.den) / frameRate.num;
    totalFrames += frames;
    if (totalFrames > maxFrames) throw new FilmExportError("Film export supports up to five minutes.", 413);
    const nextTime = (totalFrames * frameRate.den) / frameRate.num;
    const nextAudioSamples = Math.round((totalFrames * frameRate.den * AUDIO_SAMPLE_RATE) / frameRate.num);
    const audioSamples = Math.max(1, nextAudioSamples - totalAudioSamples);
    totalAudioSamples = nextAudioSamples;
    const { end: _end, isFullEnd: _isFullEnd, ...clip } = raw;
    clips.push({ ...clip, frames, audioSamples, exactDurationSeconds: nextTime - prevTime });
  }
  signal.throwIfAborted();
  return { clips, totalFrames, totalAudioSamples, frameRate };
}

async function resolveRawClip(
  workspace: string,
  shot: FilmShot,
  signal: AbortSignal,
  timeBase: "presentation" | "video" = "video",
) {
  const label = shot.title || shot.id;
  const selectedVideo = shot.candidates.find((candidate) => candidate.id === shot.selectedVideoId);
  if (!selectedVideo) throw new FilmExportError(`Choose a video for “${label}”.`);
  const video = await sourceFile(workspace, selectedVideo, "video");
  const {
    duration,
    videoStartSeconds,
    videoEndSeconds,
    audioStartSeconds,
    hasAudio,
    fps,
    exactFps,
    frameCount,
    frameRateIsConstant,
  } = await readFilmVideoInfo(video, signal).catch(() => {
    throw new FilmExportError(`The video selected for “${label}” could not be read.`);
  });
  let start: number;
  let requestedEnd: number;
  if (timeBase === "presentation") {
    const presStart = shot.trimStartSeconds ?? videoStartSeconds;
    const presEnd = shot.trimEndSeconds ?? Math.min(videoEndSeconds, presStart + shot.durationSeconds);
    if (presEnd <= videoStartSeconds + 1e-4 || presStart >= videoEndSeconds - 1e-4) {
      throw new FilmExportError(`“${label}” presentation trim range [${presStart}, ${presEnd}] does not overlap video [${videoStartSeconds.toFixed(3)}, ${videoEndSeconds.toFixed(3)}].`);
    }
    start = Math.max(0, presStart - videoStartSeconds);
    requestedEnd = Math.max(start, presEnd - videoStartSeconds);
  } else {
    start = shot.trimStartSeconds ?? 0;
    requestedEnd = shot.trimEndSeconds ?? start + shot.durationSeconds;
  }
  const end = Math.min(requestedEnd, duration);
  const isFullEnd = requestedEnd >= duration - 1e-6;
  const selectedAudio = shot.candidates.find((candidate) => candidate.id === shot.selectedAudioId);
  const audio = selectedAudio ? await sourceFile(workspace, selectedAudio, "audio") : undefined;
  return {
    video,
    sourceHasAudio: hasAudio,
    sourceVideoStartSeconds: videoStartSeconds,
    ...(audioStartSeconds !== undefined ? { sourceAudioStartSeconds: audioStartSeconds } : {}),
    sourceFps: exactFps ?? fps,
    sourceDuration: duration,
    ...(frameCount !== undefined ? { sourceFrameCount: frameCount } : {}),
    ...(frameRateIsConstant !== undefined ? { sourceFrameRateIsConstant: frameRateIsConstant } : {}),
    ...(audio ? { audio } : {}),
    start,
    end,
    isFullEnd,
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

function normalizeClip(clip: Clip, name: string, frameRate: FrameRateSpec, width: number, height: number): string[] {
  const hasStreamOffset = clip.sourceVideoStartSeconds > 1e-4
    || (clip.sourceAudioStartSeconds !== undefined && clip.sourceAudioStartSeconds > 1e-4);
  const needsFullTimelineResample = hasStreamOffset || (clip.start > 1e-6 && clip.sourceFrameRateIsConstant !== true);
  const absStart = Math.max(0, clip.sourceVideoStartSeconds) + clip.start;
  const startFrame = Math.max(0, Math.round((clip.start * frameRate.num) / frameRate.den));
  const audioInputs: string[] = [];
  // For VFR clips or non-zero stream offsets, resample on the FULL original timeline FIRST (holding any
  // held-frame gaps accurately) and trim by output frame index afterward so cut-ins inside held-frame
  // intervals never pull subsequent frames early or lose frame count.
  const videoFilter = needsFullTimelineResample
    ? `[0:v:0]scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${frameRate.ffmpegExpr}:start_time=${Math.max(0, clip.sourceVideoStartSeconds).toFixed(6)},tpad=stop_mode=clone:stop_duration=2.0,trim=start_frame=${startFrame}:end_frame=${startFrame + clip.frames},setpts=PTS-STARTPTS,format=yuv420p[v]`
    : `[0:v:0]scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,setpts=PTS-STARTPTS,fps=${frameRate.ffmpegExpr},tpad=stop_mode=clone:stop_duration=0.5,trim=end_frame=${clip.frames},setpts=PTS-STARTPTS,format=yuv420p[v]`;
  const filters = [videoFilter];
  const audio = (index: number, volume: number, label: string, offsetSeconds = 0, alignContainerStart?: number) => {
    const chain: string[] = [];
    if (alignContainerStart !== undefined) {
      // Align original clip audio on the container timeline so delayed audio keeps leading silence and delayed video trims pre-roll cleanly.
      chain.push(`aresample=${AUDIO_SAMPLE_RATE}:first_pts=0`);
      if (alignContainerStart > 1e-6) chain.push(`atrim=start=${alignContainerStart.toFixed(6)}`);
      chain.push(
        "asetpts=PTS-STARTPTS",
        `aformat=sample_fmts=fltp:sample_rates=${AUDIO_SAMPLE_RATE}:channel_layouts=stereo`,
        `volume=${volume}`,
      );
    } else {
      if (offsetSeconds < 0) chain.push(`atrim=start=${(-offsetSeconds).toFixed(6)}`);
      chain.push(
        `aresample=${AUDIO_SAMPLE_RATE}`,
        `aformat=sample_fmts=fltp:sample_rates=${AUDIO_SAMPLE_RATE}:channel_layouts=stereo`,
        "asetpts=PTS-STARTPTS",
        `volume=${volume}`,
      );
      if (offsetSeconds > 0) {
        const delaySamples = Math.round(offsetSeconds * AUDIO_SAMPLE_RATE);
        if (delaySamples > 0) chain.push(`adelay=${delaySamples}S:all=1`);
      }
    }
    // Pad slightly past clip length before any limiter lookahead, then trim to exact cumulative sample boundary.
    chain.push(`apad=whole_len=${clip.audioSamples}`, `atrim=end_sample=${clip.audioSamples}`, "asetpts=N/SR/TB");
    filters.push(`[${index}:a:0]${chain.join(",")}[${label}]`);
    audioInputs.push(`[${label}]`);
  };
  if (clip.sourceHasAudio && clip.videoVolume > 0) {
    audio(0, clip.videoVolume, "original", 0, needsFullTimelineResample ? absStart : undefined);
  }
  const overlay = clip.audio && clip.audioVolume > 0 ? clip.audio : undefined;
  if (overlay) audio(1, clip.audioVolume, "overlay", clip.audioOffsetSeconds);
  if (audioInputs.length === 2) {
    filters.push(`${audioInputs.join("")}amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95:level=0:latency=1,apad,atrim=end_sample=${clip.audioSamples},asetpts=N/SR/TB[a]`);
  } else if (audioInputs.length === 1) {
    filters.push(`${audioInputs[0]}anull[a]`);
  } else {
    filters.push(`anullsrc=r=${AUDIO_SAMPLE_RATE}:cl=stereo,atrim=end_sample=${clip.audioSamples},asetpts=N/SR/TB[a]`);
  }
  return [
    ...(needsFullTimelineResample ? ["-copyts"] : ["-ss", clip.start.toFixed(6)]),
    ...filmMediaInput(clip.video),
    ...(overlay ? filmMediaInput(overlay) : []),
    "-filter_complex_threads", "2", "-filter_complex", filters.join(";"),
    "-map", "[v]", "-map", "[a]", "-map_metadata", "-1",
    "-threads", "2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-bf", "0",
    "-video_track_timescale", String(frameRate.timescale),
    "-maxrate", "12M", "-bufsize", "24M", "-c:a", "pcm_s16le", name,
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

function subtitles(clips: Clip[], frameRate: FrameRateSpec): string {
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

function timecode(frame: number, frameRate: FrameRateSpec): string {
  const milliseconds = Math.round((frame * frameRate.den * 1000) / frameRate.num);
  const parts = [Math.floor(milliseconds / 3_600_000), Math.floor(milliseconds / 60_000) % 60, Math.floor(milliseconds / 1000) % 60];
  return `${parts.map((part) => String(part).padStart(2, "0")).join(":")},${String(milliseconds % 1000).padStart(3, "0")}`;
}
