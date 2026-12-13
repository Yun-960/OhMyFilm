import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, rmdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ProjectState } from "../shared/contracts.js";
import type { FilmShot } from "../shared/film.js";
import { MAX_MEDIA_TOTAL_PIXELS } from "../shared/media-tools.js";
import { readCanvasAssets } from "./canvas-assets.js";
import { exportFilm } from "./film-export.js";
import { FILM_MAX_SOURCE_BYTES, filmMediaInput, readFilmVideoInfo } from "./film-video.js";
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
    description: "Read a project video's source duration, display width and height in square pixels after rotation, and audio-track availability. Supply exactly one project-relative path or Canvas assetId. Use these values to choose a trim or crop. Creates no files.",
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
    description: "Keep a fixed rectangle for the full video and save a new MP4 with its original audio when present. Supply exactly one project-relative path or Canvas assetId. Use inspect_film_video for dimensions. x and y are offsets from the displayed top-left in square pixels after rotation. Use even output width and height and keep the rectangle inside the frame.",
    parameters: Type.Object({ ...videoInput, x: pixel, y: pixel, width: dimension, height: dimension }, shape),
    execute: async (_callId, { x, y, width, height, ...input }, cancel) => withMediaTask(async () => {
      if (![width, height].every((size) => Number.isSafeInteger(size) && size >= 16 && size <= 4096 && size % 2 === 0) || width * height > 4096 * 2160) {
        throw new Error("Use even crop dimensions from 16 to 4096 pixels and up to 4096 × 2160 pixels total.");
      }
      const signal = deadline(cancel);
      const source = await videoSource(project.workspacePath, input, signal);
      if (![x, y].every((offset) => Number.isSafeInteger(offset) && offset >= 0) || x + width > source.width || y + height > source.height) {
        throw new Error("Choose a crop rectangle within the source frame.");
      }
      if (source.width * source.height > MAX_MEDIA_TOTAL_PIXELS) throw new Error("The source frame exceeds the 64 megapixel processing limit.");
      // FFmpeg applies metadata rotation first. Match the displayed, square-pixel grid used by inspection before cropping.
      const filters = [`scale=${source.width}:${source.height}:flags=lanczos`, "setsar=1", `crop=w=${width}:h=${height}:x=${x}:y=${y}:exact=1`];
      const output = await renderVideo(source.file, filters, signal, saveEdit("cropped-video", source.relativePath, signal), {
        startSeconds: 0, durationSeconds: source.duration,
      });
      return result({ ...output, x, y });
    }),
  }), defineTool({
    name: "join_film_clips", label: "Join edited video clips",
    description: "Join project videos in the supplied order with optional per-clip trims. Keep source audio, normalize all clips to 1080p/30fps, and save an MP4. Maximum total length is five minutes.",
    parameters: Type.Object({
      clips: Type.Array(Type.Object({ path: videoPath, startSeconds: Type.Optional(seconds), endSeconds: Type.Optional(seconds) }, shape), { minItems: 1, maxItems: 36 }),
    }, shape),
    execute: async (_callId, { clips }, cancel) => withMediaTask(async () => {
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
      const output = await exportFilm(project.workspacePath, shots, signal, (file) => save("joined-clips", file));
      return result({ path: output, clipCount: clips.length, width: 1920, height: 1080, fps: 30 });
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

const videoDetails = ({ width, height, duration, hasAudio }: Awaited<ReturnType<typeof readFilmVideoInfo>>) => ({
  width, height, durationSeconds: duration, hasAudio,
});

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

const result = (details: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text: JSON.stringify(details) }],
  details,
});
