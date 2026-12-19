import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, rmdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ProjectState } from "../shared/contracts.js";
import { FILM_MAX_AUDIO_TRACKS, type FilmAudioTrack, type FilmShot } from "../shared/film.js";
import { MAX_MEDIA_TOTAL_PIXELS } from "../shared/media-tools.js";
import { readCanvasAssets } from "./canvas-assets.js";
import { buildAudioMixFilter, exportFilm, type ResolvedAudioOverlay } from "./film-export.js";
import { FILM_MAX_SOURCE_BYTES, filmMediaInput, readFilmAudioDuration, readFilmVideoInfo } from "./film-video.js";
import { ffmpegExecutable, withMediaTask } from "./media-tools.js";
import type { ProjectManager } from "./projects.js";
import { getWorkspaceMedia } from "./workspace.js";

const execute = promisify(execFile);
const videoPath = Type.String({ minLength: 1, maxLength: 1024 });
const seconds = Type.Number({ minimum: 0, maximum: 300 });
const coordinate = Type.Number({ minimum: 0, maximum: 1 });
const extent = Type.Number({ minimum: 0.001, maximum: 1 });
const dimension = Type.Integer({ minimum: 16, maximum: 4096, multipleOf: 2 });
const pixel = Type.Integer({ minimum: 0, maximum: MAX_MEDIA_TOTAL_PIXELS });
const shape = { additionalProperties: false };
const videoInput = {
  path: Type.Optional(Type.String({ minLength: 1, maxLength: 1024, description: "Video path relative to the current project." })),
  assetId: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: "Canvas video asset ID in the current project." })),
};
const audioInput = {
  path: Type.Optional(Type.String({ minLength: 1, maxLength: 1024, description: "Audio path relative to the current project." })),
  assetId: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: "Canvas audio asset ID in the current project." })),
};
const fpsOption = Type.Optional(Type.Union([
  Type.Literal("source"),
  Type.Number({ minimum: 1, maximum: 120 }),
], { description: "Output frame rate (1-120) or \"source\" to keep the first clip's original frame rate. Defaults to 30." }));
const mixTrackSchema = Type.Object({
  ...audioInput,
  startSeconds: Type.Optional(Type.Number({ minimum: 0, maximum: 3600, description: "Timeline start position in seconds. Defaults to 0." })),
  trimStartSeconds: Type.Optional(Type.Number({ minimum: 0, maximum: 3600 })),
  trimEndSeconds: Type.Optional(Type.Number({ minimum: 0.01, maximum: 3600 })),
  volume: Type.Optional(Type.Number({ minimum: 0, maximum: 2, description: "Mix level from 0 (mute) to 2 (boost). Defaults to 1." })),
  fadeInSeconds: Type.Optional(Type.Number({ minimum: 0, maximum: 60 })),
  fadeOutSeconds: Type.Optional(Type.Number({ minimum: 0, maximum: 60 })),
}, shape);
const evenFrame = "pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0";

export function createFilmEditTools(project: ProjectState, projects: Pick<ProjectManager, "addMedia">): ToolDefinition[] {
  const save = (prefix: string, file: string) => projects.addMedia(project.id, `${prefix}-${randomUUID()}.mp4`, { file }, { origin: "generated" });
  const saveEdit = (prefix: string, sourcePath: string, signal: AbortSignal) => async (file: string) => {
    if ((await stat(file)).size > FILM_MAX_SOURCE_BYTES) throw new Error("The edited video exceeds the 1 GiB output limit.");
    const info = await readFilmVideoInfo(file, signal).catch((cause) => {
      signal.throwIfAborted();
      throw new Error("The render did not contain a playable video.", { cause });
    });
    signal.throwIfAborted();
    const output = await save(prefix, file);
    return { path: output, sourcePath, ...videoDetails(info), artifact: { type: "video", path: output, mediaType: "video/mp4" } };
  };
  return [defineTool({
    name: "inspect_film_video", label: "Inspect project video",
    description: "Read a project video's source duration, display width and height in square pixels after rotation, frame rate (fps), and audio-track availability. Supply exactly one project-relative path or Canvas assetId. Use these values to choose a trim, crop, or export frame rate. Creates no files.",
    parameters: Type.Object(videoInput, shape),
    execute: async (_callId, input, cancel) => withMediaTask(async () => {
      const source = await videoSource(project.workspacePath, input, deadline(cancel));
      return result({ path: source.relativePath, ...videoDetails(source) });
    }),
  }), defineTool({
    name: "trim_film_video", label: "Trim video by time",
    description: "Keep one time range of a project video and save it as a new MP4 with its original audio when present. Supply exactly one project-relative path or Canvas assetId, and startSeconds and endSeconds from the source timeline. Use inspect_film_video to find the duration. The source video remains available.",
    parameters: Type.Object({ ...videoInput, startSeconds: seconds, endSeconds: seconds }, shape),
    execute: async (_callId, { startSeconds, endSeconds, ...input }, cancel) => withMediaTask(async () => {
      const signal = deadline(cancel);
      const source = await videoSource(project.workspacePath, input, signal);
      if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 ||
          endSeconds > source.duration + 0.0000005 || endSeconds - startSeconds < 0.000001) {
        throw new Error("Choose a non-empty time range within the source video.");
      }
      const output = await renderVideo(source.file, [evenFrame], signal, saveEdit("trimmed-video", source.relativePath, signal), {
        startSeconds, durationSeconds: Math.min(endSeconds, source.duration) - startSeconds,
      });
      return result({ ...output, startSeconds, endSeconds: Math.min(endSeconds, source.duration) });
    }),
  }), defineTool({
    name: "crop_film_video", label: "Crop video frame",
    description: "Crop a project video with either a fixed rectangle (x, y, width, height) or smooth keyframed pan/follow reframing (keyframes + width, height, optional easing) and save a new MP4 with its original audio when present. Supply exactly one project-relative path or Canvas assetId. Use inspect_film_video for dimensions. Coordinates are offsets from the displayed top-left in square pixels after rotation. Use even output width and height and keep every rectangle inside the source frame.",
    parameters: Type.Object({
      ...videoInput,
      x: Type.Optional(pixel),
      y: Type.Optional(pixel),
      width: dimension,
      height: dimension,
      keyframes: Type.Optional(Type.Array(Type.Object({
        atSeconds: seconds,
        x: pixel,
        y: pixel,
      }, shape), { minItems: 2, maxItems: 32 })),
      easing: Type.Optional(Type.Union([Type.Literal("linear"), Type.Literal("ease-in-out")])),
    }, shape),
    execute: async (_callId, { x, y, width, height, keyframes, easing = "linear", ...input }, cancel) => withMediaTask(async () => {
      if (![width, height].every((size) => Number.isSafeInteger(size) && size >= 16 && size <= 4096 && size % 2 === 0) || width * height > 4096 * 2160) {
        throw new Error("Use even crop dimensions from 16 to 4096 pixels and up to 4096 × 2160 pixels total.");
      }
      const signal = deadline(cancel);
      const source = await videoSource(project.workspacePath, input, signal);
      if (source.width * source.height > MAX_MEDIA_TOTAL_PIXELS) throw new Error("The source frame exceeds the 64 megapixel processing limit.");

      let cropFilter: string;
      let summary: Record<string, unknown>;
      if (keyframes && keyframes.length > 0) {
        if (keyframes.length < 2) throw new Error("Supply at least two keyframes for dynamic cropping.");
        const sorted = [...keyframes].sort((a, b) => a.atSeconds - b.atSeconds);
        for (let i = 0; i < sorted.length; i += 1) {
          const kf = sorted[i]!;
          if (!Number.isFinite(kf.atSeconds) || kf.atSeconds < 0) {
            throw new Error("Keyframe timestamps must be non-negative numbers.");
          }
          if (i > 0 && kf.atSeconds <= sorted[i - 1]!.atSeconds) {
            throw new Error("Keyframe timestamps must be strictly increasing.");
          }
          if (![kf.x, kf.y].every((offset) => Number.isSafeInteger(offset) && offset >= 0) || kf.x + width > source.width || kf.y + height > source.height) {
            throw new Error(`Keyframe ${i + 1} crop rectangle exceeds the source frame.`);
          }
        }
        const xExpr = buildCropAxisExpression(sorted, "x", source.width - width, easing);
        const yExpr = buildCropAxisExpression(sorted, "y", source.height - height, easing);
        cropFilter = `crop=w=${width}:h=${height}:x='${xExpr}':y='${yExpr}':exact=1`;
        summary = { keyframes: sorted, easing };
      } else {
        if (x === undefined || y === undefined || ![x, y].every((offset) => Number.isSafeInteger(offset) && offset >= 0) || x + width > source.width || y + height > source.height) {
          throw new Error("Choose a crop rectangle within the source frame.");
        }
        cropFilter = `crop=w=${width}:h=${height}:x=${x}:y=${y}:exact=1`;
        summary = { x, y };
      }
      // FFmpeg applies metadata rotation first. Match the displayed, square-pixel grid used by inspection before cropping.
      const filters = [`scale=${source.width}:${source.height}:flags=lanczos`, "setsar=1", cropFilter];
      const output = await renderVideo(source.file, filters, signal, saveEdit("cropped-video", source.relativePath, signal), {
        startSeconds: 0, durationSeconds: source.duration,
      });
      return result({ ...output, ...summary });
    }),
  }), defineTool({
    name: "join_film_clips", label: "Join edited video clips",
    description: "Join project videos in the supplied order with optional per-clip trims, custom or source frame rate (fps), custom output dimensions, and optional multi-track audio overlays (narration, BGM, SFX, or audio extracted directly from project videos with audio streams). Maximum total length is five minutes.",
    parameters: Type.Object({
      clips: Type.Array(Type.Object({ path: videoPath, startSeconds: Type.Optional(seconds), endSeconds: Type.Optional(seconds) }, shape), { minItems: 1, maxItems: 36 }),
      fps: fpsOption,
      width: Type.Optional(dimension),
      height: Type.Optional(dimension),
      audioTracks: Type.Optional(Type.Array(Type.Object({
        path: videoPath,
        startSeconds: Type.Optional(Type.Number({ minimum: 0, maximum: 3600 })),
        trimStartSeconds: Type.Optional(Type.Number({ minimum: 0, maximum: 3600 })),
        trimEndSeconds: Type.Optional(Type.Number({ minimum: 0.01, maximum: 3600 })),
        volume: Type.Optional(Type.Number({ minimum: 0, maximum: 2 })),
        fadeInSeconds: Type.Optional(Type.Number({ minimum: 0, maximum: 60 })),
        fadeOutSeconds: Type.Optional(Type.Number({ minimum: 0, maximum: 60 })),
      }, shape), { maxItems: FILM_MAX_AUDIO_TRACKS })),
    }, shape),
    execute: async (_callId, { clips, fps, width, height, audioTracks }, cancel) => withMediaTask(async () => {
      const signal = deadline(cancel);
      const time = new Date().toISOString();
      const shots: FilmShot[] = clips.map((clip, index) => {
        const id = String(index + 1);
        const start = clip.startSeconds ?? 0;
        if (clip.endSeconds !== undefined && clip.endSeconds <= start) throw new Error(`Clip ${id} has an empty trim range.`);
        return {
          id, sceneId: "sequence", title: `Clip ${id}`, prompt: "", durationSeconds: 300,
          trimStartSeconds: start, trimEndSeconds: clip.endSeconds, selectedVideoId: id,
          candidates: [{ id, kind: "video", path: clip.path, name: path.basename(clip.path), createdAt: time }],
        };
      });
      const tracks: FilmAudioTrack[] | undefined = audioTracks?.map((track, index) => ({
        id: `track-${index + 1}`,
        path: track.path,
        name: path.basename(track.path),
        startSeconds: track.startSeconds ?? 0,
        ...(track.trimStartSeconds !== undefined ? { trimStartSeconds: track.trimStartSeconds } : {}),
        ...(track.trimEndSeconds !== undefined ? { trimEndSeconds: track.trimEndSeconds } : {}),
        ...(track.volume !== undefined ? { volume: track.volume } : {}),
        ...(track.fadeInSeconds !== undefined ? { fadeInSeconds: track.fadeInSeconds } : {}),
        ...(track.fadeOutSeconds !== undefined ? { fadeOutSeconds: track.fadeOutSeconds } : {}),
      }));
      const saved = await exportFilm(
        project.workspacePath,
        shots,
        signal,
        async (file, metadata) => ({ path: await save("joined-clips", file), ...metadata }),
        { fps, width, height, ...(tracks?.length ? { audioTracks: tracks } : {}) },
      );
      return result({ ...saved, clipCount: clips.length });
    }),
  }), defineTool({
    name: "mix_film_audio", label: "Mix audio tracks into video",
    description: "Mix one or more project audio tracks (narration, BGM, SFX, or audio from video files with audio streams for L-cut/J-cut sound bridges) onto an existing project video with independent timeline start times, trims, volumes, and fades. Copies the source video stream without re-encoding so original frame rate, frame count, and visual quality stay intact.",
    parameters: Type.Object({
      ...videoInput,
      videoVolume: Type.Optional(Type.Number({ minimum: 0, maximum: 2, description: "Volume of the base video's original audio (0 mutes it). Defaults to 1." })),
      audioTracks: Type.Array(mixTrackSchema, { minItems: 1, maxItems: FILM_MAX_AUDIO_TRACKS }),
    }, shape),
    execute: async (_callId, { videoVolume = 1, audioTracks, ...input }, cancel) => withMediaTask(async () => {
      const signal = deadline(cancel);
      const source = await videoSource(project.workspacePath, input, signal);
      const overlays: ResolvedAudioOverlay[] = [];
      for (let index = 0; index < audioTracks.length; index++) {
        const track = audioTracks[index]!;
        const trimStart = track.trimStartSeconds ?? 0;
        if (track.trimEndSeconds !== undefined && track.trimEndSeconds <= trimStart) {
          throw new Error(`Audio track ${index + 1} has an empty trim range.`);
        }
        const resolved = await audioSource(project.workspacePath, track, signal);
        const sourceDuration = track.fadeOutSeconds && track.trimEndSeconds === undefined
          ? await readFilmAudioDuration(resolved.file, signal)
          : undefined;
        overlays.push({
          file: resolved.file,
          startSeconds: track.startSeconds ?? 0,
          trimStartSeconds: trimStart,
          trimEndSeconds: track.trimEndSeconds,
          volume: track.volume ?? 1,
          fadeInSeconds: track.fadeInSeconds ?? 0,
          fadeOutSeconds: track.fadeOutSeconds ?? 0,
          sourceDuration,
        });
      }
      const activeOverlays = overlays.filter((overlay) => overlay.volume > 0);
      const { filterComplex, outputLabel } = buildAudioMixFilter({
        baseAudioInput: source.hasAudio && videoVolume > 0 ? { index: 0, volume: videoVolume } : undefined,
        overlays: activeOverlays,
        overlayStartIndex: 1,
        baseDurationSeconds: source.duration,
      });
      const directory = await mkdtemp(path.join(tmpdir(), "ohmyfilm-mix-"));
      const file = path.join(directory, "mixed.mp4");
      try {
        await execute(ffmpegExecutable(), [
          "-nostdin", "-hide_banner", "-loglevel", "error", "-max_alloc", "134217728", "-threads", "2",
          ...filmMediaInput(source.file),
          ...activeOverlays.flatMap((overlay) => filmMediaInput(overlay.file)),
          "-filter_complex_threads", "2", "-filter_complex", filterComplex,
          "-map", "0:v:0", "-map", `[${outputLabel}]`,
          "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
          "-map_metadata", "-1", "-movflags", "+faststart", "-t", source.duration.toFixed(6), file,
        ], { signal, windowsHide: true, maxBuffer: 32_000 });
        if (!(await stat(file)).size) throw new Error("FFmpeg did not produce an output.");
        signal.throwIfAborted();
        const saved = await saveEdit("mixed-audio", source.relativePath, signal)(file);
        return result({ ...saved, trackCount: audioTracks.length });
      } finally {
        await rm(file, { force: true });
        await rmdir(directory);
      }
    }),
  }), defineTool({
    name: "mask_film_video_regions", label: "Cover marked video regions",
    description: "Cover explicitly marked areas with opaque black rectangles. Coordinates are fractions of the video frame measured from the top-left. Supply time ranges for moving subjects. The tool uses the exact marked regions and does not track faces, detect logos, or reconstruct the image.",
    parameters: Type.Object({
      path: videoPath,
      regions: Type.Array(Type.Object({
        x: coordinate, y: coordinate, width: extent, height: extent,
        startSeconds: Type.Optional(seconds), endSeconds: Type.Optional(seconds),
      }, shape), { minItems: 1, maxItems: 24 }),
    }, shape),
    execute: async (_callId, request, cancel) => withMediaTask(async () => {
      const signal = deadline(cancel);
      const { file, duration } = await videoSource(project.workspacePath, request.path, signal);
      const filters = request.regions.map(({ x, y, width, height, startSeconds, endSeconds }, index) => {
        if (x + width > 1.000000001 || y + height > 1.000000001) throw new Error(`Region ${index + 1} must fit within the frame.`);
        const conditional = startSeconds !== undefined || endSeconds !== undefined;
        const start = startSeconds ?? 0;
        const end = endSeconds ?? duration;
        if (conditional && (start >= duration || end <= start)) throw new Error(`Region ${index + 1} has an empty time range.`);
        const horizontal = `floor(iw*${x})`, vertical = `floor(ih*${y})`;
        return `drawbox=x=${horizontal}:y=${vertical}:w=ceil(iw*${x + width})-${horizontal}:h=ceil(ih*${y + height})-${vertical}:color=black:t=fill${conditional ? `:enable='between(t,${start},${end})'` : ""}`;
      });
      const output = await renderVideo(file, [...filters, evenFrame], signal, (file) => save("masked-video", file));
      return result({ path: output, regionCount: request.regions.length });
    }),
  }), defineTool({
    name: "resize_film_video", label: "Resize video frame",
    description: "Fit a project video into an exact output frame using local Lanczos scaling and letterboxing, preserving aspect ratio and source audio. This is a normal resize and does not generate detail with AI.",
    parameters: Type.Object({ path: videoPath, width: dimension, height: dimension }, shape),
    execute: async (_callId, { path: input, width, height }, cancel) => withMediaTask(async () => {
      if (width % 2 || height % 2 || width * height > 4096 * 2160) throw new Error("Use even dimensions up to 4096 pixels and up to 4096 × 2160 pixels total.");
      const signal = deadline(cancel);
      const { file } = await videoSource(project.workspacePath, input, signal);
      const filters = [`scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos`, `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`, "setsar=1"];
      const output = await renderVideo(file, filters, signal, (file) => save("resized-video", file));
      return result({ path: output, width, height, method: "Lanczos" });
    }),
  })];
}

function deadline(cancel?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(180_000);
  return cancel ? AbortSignal.any([timeout, cancel]) : timeout;
}

async function videoSource(workspace: string, input: string | { path?: string; assetId?: string }, signal: AbortSignal) {
  signal.throwIfAborted();
  if (typeof input !== "string") {
    if ((input.path === undefined) === (input.assetId === undefined)) throw new Error("Provide exactly one path or Canvas assetId.");
  }
  const requestedPath = typeof input === "string" ? input
    : input.assetId === undefined ? input.path : (await readCanvasAssets(workspace)).assets[input.assetId]?.path;
  if (requestedPath === undefined) throw new Error("Canvas video asset not found in this project.");
  const source = await getWorkspaceMedia(workspace, requestedPath);
  if (source.mediaType !== "video" || source.size > FILM_MAX_SOURCE_BYTES) throw new Error("Choose a project video up to 1 GiB.");
  const info = await readFilmVideoInfo(source.absolutePath, signal);
  if (info.duration > 300) throw new Error("Choose a video up to five minutes.");
  if (![info.width, info.height].every((size) => Number.isSafeInteger(size) && size > 0)) throw new Error("Missing video display dimensions.");
  return { file: source.absolutePath, relativePath: source.relativePath, ...info };
}

const videoDetails = ({ width, height, duration, hasAudio, fps, frameCount }: Awaited<ReturnType<typeof readFilmVideoInfo>>) => ({
  width, height, durationSeconds: duration, hasAudio,
  ...(fps !== undefined ? { fps } : {}),
  ...(frameCount !== undefined ? { frameCount } : {}),
});

async function audioSource(workspace: string, input: { path?: string; assetId?: string }, signal: AbortSignal) {
  signal.throwIfAborted();
  if ((input.path === undefined) === (input.assetId === undefined)) {
    throw new Error("Provide exactly one audio path or Canvas assetId.");
  }
  const requestedPath = input.assetId === undefined
    ? input.path
    : (await readCanvasAssets(workspace)).assets[input.assetId]?.path;
  if (requestedPath === undefined) throw new Error("Canvas audio asset not found in this project.");
  const source = await getWorkspaceMedia(workspace, requestedPath);
  if (source.size > FILM_MAX_SOURCE_BYTES) {
    throw new Error("Choose a project audio or video file up to 1 GiB.");
  }
  if (source.mediaType === "audio") {
    return { file: source.absolutePath, relativePath: source.relativePath };
  }
  if (source.mediaType === "video") {
    const info = await readFilmVideoInfo(source.absolutePath, signal);
    if (!info.hasAudio) {
      throw new Error(`Video “${source.relativePath}” does not contain an audio track.`);
    }
    return { file: source.absolutePath, relativePath: source.relativePath };
  }
  throw new Error("Choose a project audio file or a video file with an audio track up to 1 GiB.");
}

async function renderVideo<T>(source: string, filters: string[], signal: AbortSignal, save: (file: string) => Promise<T>,
  range?: { startSeconds: number; durationSeconds: number }) {
  signal.throwIfAborted();
  const directory = await mkdtemp(path.join(tmpdir(), "ohmyfilm-edit-"));
  const file = path.join(directory, "edited.mp4");
  try {
    await execute(ffmpegExecutable(), [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-max_alloc", "134217728", "-threads", "2",
      ...(range?.startSeconds ? ["-ss", range.startSeconds.toFixed(6)] : []), ...filmMediaInput(source),
      "-map", "0:v:0", "-map", "0:a:0?", "-filter_threads", "2", "-vf", filters.join(","),
      "-threads", "2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "192k", "-map_metadata", "-1", "-movflags", "+faststart", "-t", range ? range.durationSeconds.toFixed(6) : "300", file,
    ], { signal, windowsHide: true, maxBuffer: 32_000 });
    if (!(await stat(file)).size) throw new Error("FFmpeg did not produce an output.");
    signal.throwIfAborted();
    return await save(file);
  } finally {
    await rm(file, { force: true });
    await rmdir(directory);
  }
}

function buildCropAxisExpression(
  keyframes: ReadonlyArray<{ atSeconds: number; x: number; y: number }>,
  axis: "x" | "y",
  maxOffset: number,
  easing: "linear" | "ease-in-out",
): string {
  const first = keyframes[0]!;
  const last = keyframes[keyframes.length - 1]!;
  const terms: string[] = [];
  if (first.atSeconds > 0) {
    terms.push(`lt(t,${first.atSeconds.toFixed(6)})*${first[axis]}`);
  }
  for (let i = 0; i < keyframes.length - 1; i += 1) {
    const a = keyframes[i]!;
    const b = keyframes[i + 1]!;
    const t0 = a.atSeconds.toFixed(6);
    const t1 = b.atSeconds.toFixed(6);
    const dt = (b.atSeconds - a.atSeconds).toFixed(6);
    const dv = b[axis] - a[axis];
    const valueExpr = dv === 0
      ? String(a[axis])
      : easing === "ease-in-out"
      ? `(${a[axis]}+(${dv})*pow((t-${t0})/${dt},2)*(3-2*((t-${t0})/${dt})))`
      : `(${a[axis]}+(${dv})*((t-${t0})/${dt}))`;
    terms.push(`gte(t,${t0})*lt(t,${t1})*${valueExpr}`);
  }
  terms.push(`gte(t,${last.atSeconds.toFixed(6)})*${last[axis]}`);
  return `clip(${terms.join("+")},0,${maxOffset})`;
}

const result = (details: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text: JSON.stringify(details) }],
  details,
});
