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
import { buildAudioMixFilter, exportFilm, toFrameRateSpec, type ResolvedAudioOverlay } from "./film-export.js";
import { trackFilmSubject } from "./film-track.js";
import { countFilmVideoPacketsInRange, FILM_MAX_SOURCE_BYTES, filmMediaInput, readFilmAudioTimeline, readFilmVideoInfo } from "./film-video.js";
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
  const saveEdit = (
    prefix: string,
    sourcePath: string,
    signal: AbortSignal,
    validate?: (info: Awaited<ReturnType<typeof readFilmVideoInfo>>) => void,
  ) => async (file: string) => {
    if ((await stat(file)).size > FILM_MAX_SOURCE_BYTES) throw new Error("The edited video exceeds the 1 GiB output limit.");
    const info = await readFilmVideoInfo(file, signal).catch((cause) => {
      signal.throwIfAborted();
      throw new Error("The render did not contain a playable video.", { cause });
    });
    signal.throwIfAborted();
    validate?.(info);
    const output = await save(prefix, file);
    return { path: output, sourcePath, ...videoDetails(info), artifact: { type: "video", path: output, mediaType: "video/mp4" } };
  };
  const assertConsistentOutputDuration = (
    source: {
      duration: number;
      videoStartSeconds: number;
      videoEndSeconds: number;
      audioDuration?: number;
      audioStartSeconds?: number;
      audioEndSeconds?: number;
    },
    output: Awaited<ReturnType<typeof readFilmVideoInfo>>,
    targetFps: number,
    operation: string,
  ) => {
    const durationTol = Math.max(0.08, 2.5 / Math.max(1, targetFps));
    const offsetTol = Math.max(0.05, 2 / Math.max(1, targetFps));
    if (Math.abs(output.duration - source.duration) > durationTol) {
      throw new Error(
        `${operation} output video duration (${output.duration.toFixed(3)}s) diverged from source duration (${source.duration.toFixed(3)}s). Specify an explicit numeric fps to resample variable-frame-rate input cleanly.`,
      );
    }
    if (output.hasAudio && output.audioStartSeconds !== undefined && source.audioStartSeconds !== undefined) {
      const srcStartDelta = source.videoStartSeconds - source.audioStartSeconds;
      const outStartDelta = output.videoStartSeconds - output.audioStartSeconds;
      if (Math.abs(outStartDelta - srcStartDelta) > offsetTol) {
        throw new Error(
          `${operation} output audio/video start offset (${outStartDelta.toFixed(3)}s) diverged from source (${srcStartDelta.toFixed(3)}s).`,
        );
      }
    }
    if (output.hasAudio && output.audioEndSeconds !== undefined && source.audioEndSeconds !== undefined) {
      const srcEndDelta = source.videoEndSeconds - source.audioEndSeconds;
      const outEndDelta = output.videoEndSeconds - output.audioEndSeconds;
      if (Math.abs(outEndDelta - srcEndDelta) > durationTol) {
        throw new Error(
          `${operation} output audio/video end alignment (${outEndDelta.toFixed(3)}s) diverged from source (${srcEndDelta.toFixed(3)}s).`,
        );
      }
    }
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
    description: "Keep one time range of a project video and save it as a new MP4 with its original audio when present. Supply exactly one project-relative path or Canvas assetId, and startSeconds and endSeconds. Defaults to timeBase=\"presentation\" (shared container timeline from inspect_film_video.timeline); pass timeBase=\"video\" to supply video-local [0, durationSeconds] coordinates. The source video remains available.",
    parameters: Type.Object({
      ...videoInput,
      startSeconds: seconds,
      endSeconds: seconds,
      timeBase: Type.Optional(Type.Union([Type.Literal("presentation"), Type.Literal("video")], {
        description: "Coordinate basis for startSeconds/endSeconds: \"presentation\" (default, shared container timeline) or \"video\" (video-local 0..durationSeconds).",
      })),
    }, shape),
    execute: async (_callId, { startSeconds, endSeconds, timeBase = "presentation", ...input }, cancel) => withMediaTask(async () => {
      const signal = deadline(cancel);
      const source = await videoSource(project.workspacePath, input, signal);
      const presStart = timeBase === "video" ? source.videoStartSeconds + startSeconds : startSeconds;
      const presEnd = timeBase === "video" ? source.videoStartSeconds + endSeconds : endSeconds;
      const maxEnd = timeBase === "video" ? source.videoEndSeconds : source.timeline.presentationEndSeconds;
      if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 ||
          presEnd > maxEnd + 0.0000005 || presEnd - presStart < 0.000001) {
        throw new Error("Choose a non-empty time range within the source video.");
      }
      const clampedEnd = Math.min(presEnd, maxEnd);
      if (clampedEnd <= source.videoStartSeconds + 1e-4 || presStart >= source.videoEndSeconds - 1e-4) {
        throw new Error("The selected trim range does not overlap any video frames.");
      }
      const hasStreamOffset = source.videoStartSeconds > 1e-4
        || (source.audioStartSeconds !== undefined && source.audioStartSeconds > 1e-4);
      if (!hasStreamOffset) {
        const output = await renderVideo(source.file, [evenFrame], signal, saveEdit("trimmed-video", source.relativePath, signal), {
          startSeconds: presStart, durationSeconds: clampedEnd - presStart,
        });
        return result({ ...output, startSeconds, endSeconds: timeBase === "video" ? clampedEnd - source.videoStartSeconds : clampedEnd, timeBase });
      }
      // Preserve shared container-timeline alignment on media with delayed video/audio start offsets.
      const relVideoStart = Math.max(0, source.videoStartSeconds - presStart);
      const spec = toFrameRateSpec(source.exactFps ?? source.fps ?? 24);
      const vFilters: string[] = [
        `trim=start=${Math.max(0, presStart - 1e-4).toFixed(6)}:end=${clampedEnd.toFixed(6)}`,
        evenFrame,
      ];
      let fpsMode: "passthrough" | undefined;
      let encTimeBase: string | undefined;
      let videoTrackTimescale: number | undefined;
      if (relVideoStart > 1e-4) {
        fpsMode = "passthrough";
        if (source.frameRateIsConstant === false) {
          encTimeBase = "demux";
          vFilters.push(`setpts=PTS-${presStart.toFixed(6)}/TB`);
        } else {
          videoTrackTimescale = spec.timescale;
          encTimeBase = `1/${spec.timescale}`;
          const ticksPerFrame = Math.round((spec.timescale * spec.den) / spec.num);
          const offsetTicks = Math.round(relVideoStart * spec.timescale);
          vFilters.push("setpts=PTS-STARTPTS", `settb=1/${spec.timescale}`, `setpts=N*${ticksPerFrame}+${offsetTicks}`);
        }
      } else {
        vFilters.push("setpts=PTS-STARTPTS");
        if (source.frameRateIsConstant === false) {
          fpsMode = "passthrough";
          encTimeBase = "demux";
        } else {
          videoTrackTimescale = spec.timescale;
        }
      }
      const audioFilter = source.hasAudio
        ? `aresample=48000:first_pts=0,atrim=start=${presStart.toFixed(6)}:end=${clampedEnd.toFixed(6)},asetpts=PTS-STARTPTS`
        : undefined;
      const output = await renderVideo(source.file, vFilters, signal, saveEdit("trimmed-video", source.relativePath, signal), {
        copyTs: true,
        ...(audioFilter ? { audioFilter } : {}),
        ...(fpsMode ? { fpsMode } : {}),
        ...(encTimeBase ? { encTimeBase } : {}),
        ...(videoTrackTimescale ? { videoTrackTimescale } : {}),
      });
      return result({ ...output, startSeconds, endSeconds: timeBase === "video" ? clampedEnd - source.videoStartSeconds : clampedEnd, timeBase });
    }),
  }), defineTool({
    name: "crop_film_video", label: "Crop video frame",
    description: "Crop a project video with either a fixed rectangle (x, y, width, height) or smooth keyframed pan/follow reframing (keyframes + width, height, optional easing) and save a new MP4 with its original audio when present. Supply exactly one project-relative path or Canvas assetId. Use inspect_film_video for dimensions. Coordinates are offsets from the displayed top-left in square pixels after rotation. Use even output width and height and keep every rectangle inside the source frame. For variable-frame-rate sources, omit fps or pass \"source\" to preserve original VFR timestamps without stuttering, or pass a numeric fps (e.g. 30) to convert to CFR before cropping.",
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
      fps: fpsOption,
    }, shape),
    execute: async (_callId, { x, y, width, height, keyframes, easing = "linear", fps, ...input }, cancel) => withMediaTask(async () => {
      if (![width, height].every((size) => Number.isSafeInteger(size) && size >= 16 && size <= 4096 && size % 2 === 0) || width * height > 4096 * 2160) {
        throw new Error("Use even crop dimensions from 16 to 4096 pixels and up to 4096 × 2160 pixels total.");
      }
      if (typeof fps === "number" && (!Number.isFinite(fps) || fps < 1 || fps > 120)) {
        throw new Error("Choose an output frame rate between 1 and 120 fps, or \"source\".");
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
      const videoOffset = source.videoStartSeconds > 1e-4 ? source.videoStartSeconds : 0;
      const hasDualPositiveStart = videoOffset > 0
        && source.audioStartSeconds !== undefined
        && source.audioStartSeconds > 1e-4;
      const filters: string[] = [`scale=${source.width}:${source.height}:flags=lanczos`, "setsar=1"];
      let fpsMode: "passthrough" | undefined;
      let encTimeBase: string | undefined;
      let videoTrackTimescale: number | undefined;
      let cfrSpec: ReturnType<typeof toFrameRateSpec> | undefined;
      if (typeof fps === "number") {
        // Convert to CFR BEFORE cropping so interpolated keyframes sample every output frame smoothly (zero VFR stutter).
        cfrSpec = toFrameRateSpec(fps);
        filters.push("setpts=PTS-STARTPTS", `fps=${cfrSpec.ffmpegExpr}`);
        videoTrackTimescale = cfrSpec.timescale;
      } else if (source.frameRateIsConstant === false) {
        // Preserve original VFR timestamps without duplicating already-cropped frames.
        fpsMode = "passthrough";
        encTimeBase = "demux";
        if (videoOffset > 0) filters.push("setpts=PTS-STARTPTS");
      } else {
        if (videoOffset > 0) filters.push("setpts=PTS-STARTPTS");
        if (source.exactFps !== undefined) {
          cfrSpec = toFrameRateSpec(source.exactFps);
          videoTrackTimescale = cfrSpec.timescale;
        }
      }
      filters.push(cropFilter);
      // Restore the original video stream start offset relative to audio using passthrough + explicit encoder timebase
      // so sub-frame offsets (e.g. 200ms @ 24fps, 217ms @ 30fps) are never snapped to whole-frame boundaries.
      if (videoOffset > 0) {
        fpsMode = "passthrough";
        if (cfrSpec && !encTimeBase) {
          const ticksPerFrame = Math.round((cfrSpec.timescale * cfrSpec.den) / cfrSpec.num);
          const offsetTicks = Math.round(videoOffset * cfrSpec.timescale);
          filters.push(`settb=1/${cfrSpec.timescale}`, `setpts=N*${ticksPerFrame}+${offsetTicks}`);
          encTimeBase = `1/${cfrSpec.timescale}`;
        } else {
          filters.push(`setpts=PTS+${videoOffset.toFixed(6)}/TB`);
        }
      }
      const canCopyAudio = /\.(mp4|mov|m4v)$/i.test(source.relativePath);
      const output = await renderVideo(
        source.file,
        filters,
        signal,
        saveEdit("cropped-video", source.relativePath, signal, (info) =>
          assertConsistentOutputDuration(source, info, typeof fps === "number" ? fps : (source.exactFps ?? source.fps ?? 24), "crop_film_video"),
        ),
        {
          ...(hasDualPositiveStart ? { copyTs: true } : {}),
          ...(fpsMode ? { fpsMode } : {}),
          ...(encTimeBase ? { encTimeBase } : {}),
          ...(videoTrackTimescale ? { videoTrackTimescale } : {}),
          copyAudio: canCopyAudio,
        },
      );
      return result({
        ...output,
        ...summary,
        inputFrameRateMode: source.frameRateIsConstant === false ? "vfr" : "cfr",
        outputFrameRateMode: encTimeBase === "demux" ? "vfr" : "cfr",
      });
    }),
  }), defineTool({
    name: "reframe_film_video", label: "Reframe video with dynamic zoom and pan",
    description: "Reframe a project video with smooth keyframed dynamic zoom and camera pan (e.g. slow push-in, medium-to-closeup, moving-subject follow + zoom, or landscape-to-portrait reframing) while preserving original fractional frame rate and copying the source audio stream bit-for-bit when present. Supply width, height (even dimensions), 2-32 keyframes ({ atSeconds, centerX?, centerY?, zoom }), optional easing (\"linear\" | \"ease-in-out\"), and optional fps (default \"source\").",
    parameters: Type.Object({
      ...videoInput,
      width: dimension,
      height: dimension,
      keyframes: Type.Array(Type.Object({
        atSeconds: seconds,
        centerX: Type.Optional(Type.Number({ minimum: 0, maximum: 8192 })),
        centerY: Type.Optional(Type.Number({ minimum: 0, maximum: 8192 })),
        zoom: Type.Number({ minimum: 1, maximum: 8 }),
      }, shape), { minItems: 2, maxItems: 32 }),
      easing: Type.Optional(Type.Union([Type.Literal("linear"), Type.Literal("ease-in-out")])),
      fps: fpsOption,
    }, shape),
    execute: async (_callId, { width, height, keyframes, easing = "ease-in-out", fps = "source", ...input }, cancel) => withMediaTask(async () => {
      if (![width, height].every((size) => Number.isSafeInteger(size) && size >= 16 && size <= 4096 && size % 2 === 0) || width * height > 4096 * 2160) {
        throw new Error("Use even output dimensions from 16 to 4096 pixels and up to 4096 × 2160 pixels total.");
      }
      if (typeof fps === "number" && (!Number.isFinite(fps) || fps < 1 || fps > 120)) {
        throw new Error("Choose an output frame rate between 1 and 120 fps, or \"source\".");
      }
      const signal = deadline(cancel);
      const source = await videoSource(project.workspacePath, input, signal);
      if (source.width * source.height > MAX_MEDIA_TOTAL_PIXELS) throw new Error("The source frame exceeds the 64 megapixel processing limit.");

      const sorted = [...keyframes].sort((a, b) => a.atSeconds - b.atSeconds).map((kf) => ({
        atSeconds: kf.atSeconds,
        centerX: kf.centerX ?? source.width / 2,
        centerY: kf.centerY ?? source.height / 2,
        zoom: kf.zoom,
      }));
      for (let i = 0; i < sorted.length; i += 1) {
        const kf = sorted[i]!;
        if (!Number.isFinite(kf.atSeconds) || kf.atSeconds < 0) throw new Error("Keyframe timestamps must be non-negative numbers.");
        if (i > 0 && kf.atSeconds <= sorted[i - 1]!.atSeconds) throw new Error("Keyframe timestamps must be strictly increasing.");
        if (!Number.isFinite(kf.zoom) || kf.zoom < 1 || kf.zoom > 8) throw new Error(`Keyframe ${i + 1} zoom must be between 1 and 8.`);
        if (!Number.isFinite(kf.centerX) || kf.centerX < 0 || kf.centerX > source.width || !Number.isFinite(kf.centerY) || kf.centerY < 0 || kf.centerY > source.height) {
          throw new Error(`Keyframe ${i + 1} center point must lie within the source frame (${source.width}×${source.height}).`);
        }
      }

      const rawTargetFps = typeof fps === "number" ? fps : (source.exactFps ?? source.fps ?? 30);
      const spec = toFrameRateSpec(rawTargetFps);

      // Keep exact 1:1 square pixels AND full 1x..8x zoom headroom even across extreme aspect ratios (e.g. 16:9 -> 9:16):
      // First pre-crop a target-aspect moving window centered on (centerX(t), centerY(t)), then apply zoompan inside that window
      // so zoompan's aspect compensation stays near 1.0x instead of hitting FFmpeg zoompan's internal 10x ceiling.
      const srcAspect = source.width / source.height;
      const dstAspect = width / height;
      let baseW = source.width;
      let baseH = source.height;
      let padW = source.width;
      let padH = source.height;
      let aspectZoom = 1;
      if (Math.abs(srcAspect - dstAspect) > 1e-4) {
        if (srcAspect > dstAspect) {
          baseW = Math.min(source.width, Math.max(2, Math.ceil(source.height * dstAspect)));
          baseH = source.height;
          padW = baseW;
          padH = Math.max(baseH, Math.ceil(baseW / dstAspect));
          aspectZoom = padH / baseH;
        } else {
          baseW = source.width;
          baseH = Math.min(source.height, Math.max(2, Math.ceil(source.width / dstAspect)));
          padW = Math.max(baseW, Math.ceil(baseH * dstAspect));
          padH = baseH;
          aspectZoom = padW / baseW;
        }
      }
      const maxRequestedZoom = Math.max(...sorted.map((kf) => kf.zoom));
      if (maxRequestedZoom * aspectZoom > 10) {
        const supportedMax = Math.floor((10 / aspectZoom) * 100) / 100;
        throw new Error(`Requested zoom (${maxRequestedZoom}x) exceeds the supported limit (${supportedMax}x) for ${source.width}×${source.height} → ${width}×${height}.`);
      }

      const tCropExpr = `(n*${spec.den}/${spec.num})`;
      const tZoomExpr = `(on*${spec.den}/${spec.num})`;
      const zExpr = buildPiecewiseExpression(
        sorted.map((kf) => ({ t: kf.atSeconds, v: kf.zoom * aspectZoom })),
        tZoomExpr,
        easing,
        aspectZoom,
        Math.min(10, 8 * aspectZoom),
      );
      const cxZoomExpr = buildPiecewiseExpression(
        sorted.map((kf) => ({ t: kf.atSeconds, v: kf.centerX })),
        tZoomExpr,
        easing,
        0,
        source.width,
      );
      const cyZoomExpr = buildPiecewiseExpression(
        sorted.map((kf) => ({ t: kf.atSeconds, v: kf.centerY })),
        tZoomExpr,
        easing,
        0,
        source.height,
      );

      const filters: string[] = [`scale=${source.width}:${source.height}:flags=lanczos`, "setsar=1"];
      if (typeof fps === "number" || source.frameRateIsConstant === false) {
        filters.push("setpts=PTS-STARTPTS", `fps=${spec.ffmpegExpr}`);
      } else {
        filters.push("setpts=PTS-STARTPTS");
      }

      const needsPreCrop = baseW < source.width || baseH < source.height;
      const needsPad = padW !== baseW || padH !== baseH;
      if (needsPreCrop || needsPad) {
        // Use 4:4:4 during sub-frame pre-crop/pad so odd pixel boundaries keep exact geometry before final yuv420p encode.
        filters.push("format=yuv444p");
      }

      let relCxExpr = cxZoomExpr;
      let relCyExpr = cyZoomExpr;
      if (needsPreCrop) {
        const maxPreX = Math.max(0, source.width - baseW);
        const maxPreY = Math.max(0, source.height - baseH);
        const cxCropExpr = buildPiecewiseExpression(
          sorted.map((kf) => ({ t: kf.atSeconds, v: kf.centerX })),
          tCropExpr,
          easing,
          0,
          source.width,
        );
        const cyCropExpr = buildPiecewiseExpression(
          sorted.map((kf) => ({ t: kf.atSeconds, v: kf.centerY })),
          tCropExpr,
          easing,
          0,
          source.height,
        );
        const preXCropExpr = maxPreX > 0 ? `trunc(clip((${cxCropExpr})-${(baseW / 2).toFixed(6)},0,${maxPreX}))` : "0";
        const preYCropExpr = maxPreY > 0 ? `trunc(clip((${cyCropExpr})-${(baseH / 2).toFixed(6)},0,${maxPreY}))` : "0";
        filters.push(`crop=w=${baseW}:h=${baseH}:x='${preXCropExpr}':y='${preYCropExpr}':exact=1`);
        if (maxPreX > 0) {
          const preXZoomExpr = `trunc(clip((${cxZoomExpr})-${(baseW / 2).toFixed(6)},0,${maxPreX}))`;
          relCxExpr = `((${cxZoomExpr})-(${preXZoomExpr}))`;
        }
        if (maxPreY > 0) {
          const preYZoomExpr = `trunc(clip((${cyZoomExpr})-${(baseH / 2).toFixed(6)},0,${maxPreY}))`;
          relCyExpr = `((${cyZoomExpr})-(${preYZoomExpr}))`;
        }
      }
      if (needsPad) {
        filters.push(`pad=${padW}:${padH}:0:0:color=black`);
      }

      // Clamp crop top-left strictly inside the real unpadded pre-crop window [0, baseW - iw/zoom] x [0, baseH - ih/zoom].
      const xExpr = `clip((${relCxExpr})-iw/(2*zoom),0,max(0,${baseW}-iw/zoom))`;
      const yExpr = `clip((${relCyExpr})-ih/(2*zoom),0,max(0,${baseH}-ih/zoom))`;
      filters.push(
        `zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=1:s=${width}x${height}:fps=${spec.ffmpegExpr}`,
        "setsar=1",
      );
      // Restore the source video start timestamp offset (e.g. when audio begins earlier than video) using exact timescale ticks
      // with passthrough + explicit encoder timebase so sub-frame offsets stay exact and frame 0 is never duplicated.
      const hasVideoOffset = source.videoStartSeconds > 1e-4;
      const hasDualPositiveStart = hasVideoOffset
        && source.audioStartSeconds !== undefined
        && source.audioStartSeconds > 1e-4;
      if (hasVideoOffset) {
        const ticksPerFrame = Math.round((spec.timescale * spec.den) / spec.num);
        const offsetTicks = Math.round(source.videoStartSeconds * spec.timescale);
        filters.push(`settb=1/${spec.timescale}`, `setpts=N*${ticksPerFrame}+${offsetTicks}`);
      }

      const canCopyAudio = /\.(mp4|mov|m4v)$/i.test(source.relativePath);
      const output = await renderVideo(
        source.file,
        filters,
        signal,
        saveEdit("reframed-video", source.relativePath, signal, (info) =>
          assertConsistentOutputDuration(source, info, spec.display, "reframe_film_video"),
        ),
        {
          ...(hasDualPositiveStart ? { copyTs: true } : {}),
          ...(hasVideoOffset ? { fpsMode: "passthrough" as const, encTimeBase: `1/${spec.timescale}` } : {}),
          videoTrackTimescale: spec.timescale,
          copyAudio: canCopyAudio,
        },
      );
      return result({
        ...output,
        keyframes: sorted,
        easing,
        targetFps: spec.display,
        inputFrameRateMode: source.frameRateIsConstant === false ? "vfr" : "cfr",
        outputFrameRateMode: "cfr",
      });
    }),
  }), defineTool({
    name: "track_film_subject", label: "Track subject motion in video",
    description: "Track a user-specified target bounding box (head, actor, or prop) across a project video using streaming pyramidal Lucas-Kanade optical flow with forward-backward consistency, adaptive NCC appearance verification, two-tier occlusion re-acquisition, optional multi-timepoint anchorTargets (for mid-shot turns or manual corrections), and trajectory smoothing (no external detection models). Input startSeconds/endSeconds/anchorTargets default to timeBase=\"video\" (video-local [0, durationSeconds], matching crop_film_video/reframe_film_video); pass timeBase=\"presentation\" to supply container-timeline timestamps. Returns simplified keyframes (video-local atSeconds), split flowConfidence/appearanceConfidence, expectedSampleCount/coverageRatio/truncated status, lostRanges, anchorBudgetWarning, requiresReview, and optional ready-to-use cropKeyframes when cropWidth/cropHeight are provided.",
    parameters: Type.Object({
      ...videoInput,
      target: Type.Object({
        x: pixel,
        y: pixel,
        width: Type.Integer({ minimum: 8, maximum: 4096 }),
        height: Type.Integer({ minimum: 8, maximum: 4096 }),
      }, shape),
      anchorTargets: Type.Optional(Type.Array(Type.Object({
        atSeconds: seconds,
        x: pixel,
        y: pixel,
        width: Type.Integer({ minimum: 8, maximum: 4096 }),
        height: Type.Integer({ minimum: 8, maximum: 4096 }),
      }, shape), { maxItems: 16, description: "Optional later-timepoint target boxes to re-anchor tracking after complex turns or occlusions." })),
      anchorMode: Type.Optional(Type.Union([Type.Literal("exact"), Type.Literal("soft")], { description: "How smoothing treats anchorTargets and abrupt cuts: \"exact\" (default) segments smoothing at anchors so anchors are passed through precisely; \"soft\" smooths continuously across anchors." })),
      timeBase: Type.Optional(Type.Union([Type.Literal("video"), Type.Literal("presentation")], {
        description: "Coordinate basis for startSeconds, endSeconds, and anchorTargets[].atSeconds: \"video\" (default, 0..durationSeconds) or \"presentation\" (shared container timeline).",
      })),
      startSeconds: Type.Optional(seconds),
      endSeconds: Type.Optional(seconds),
      smoothing: Type.Optional(Type.Number({ minimum: 0, maximum: 1, description: "Trajectory smoothing factor 0 (raw) to 1 (very smooth). Defaults to 0.65." })),
      maxKeyframes: Type.Optional(Type.Integer({ minimum: 2, maximum: 32, description: "Maximum simplified keyframes returned (2-32). Defaults to 24." })),
      maxFrames: Type.Optional(Type.Integer({ minimum: 2, maximum: 18000, description: "Optional cap on processed frames (defaults to 7200). If exceeded, returns truncated: true and requiresReview: true." })),
      cropWidth: Type.Optional(dimension),
      cropHeight: Type.Optional(dimension),
    }, shape),
    execute: async (_callId, { target, anchorTargets, anchorMode = "exact", timeBase = "video", startSeconds, endSeconds, smoothing, maxKeyframes, maxFrames, cropWidth, cropHeight, ...input }, cancel) => withMediaTask(async () => {
      const signal = deadline(cancel);
      const source = await videoSource(project.workspacePath, input, signal);
      if (target.x + target.width > source.width || target.y + target.height > source.height) {
        throw new Error(`Target box exceeds the source frame (${source.width}×${source.height}).`);
      }
      if (anchorTargets) {
        for (let i = 0; i < anchorTargets.length; i += 1) {
          const anchor = anchorTargets[i]!;
          if (anchor.x + anchor.width > source.width || anchor.y + anchor.height > source.height) {
            throw new Error(`Anchor target ${i + 1} box exceeds the source frame (${source.width}×${source.height}).`);
          }
        }
      }
      if ((cropWidth !== undefined) !== (cropHeight !== undefined)) {
        throw new Error("Supply both cropWidth and cropHeight together when requesting cropKeyframes.");
      }
      if (cropWidth !== undefined && cropHeight !== undefined) {
        if (cropWidth > source.width || cropHeight > source.height) {
          throw new Error(`Crop size (${cropWidth}×${cropHeight}) exceeds the source frame (${source.width}×${source.height}).`);
        }
      }
      const localStart = startSeconds !== undefined
        ? (timeBase === "presentation" ? Math.max(0, startSeconds - source.videoStartSeconds) : startSeconds)
        : undefined;
      const localEnd = endSeconds !== undefined
        ? (timeBase === "presentation" ? Math.max(0, endSeconds - source.videoStartSeconds) : endSeconds)
        : undefined;
      const localAnchors = anchorTargets && timeBase === "presentation"
        ? anchorTargets.map((anchor) => ({ ...anchor, atSeconds: Math.max(0, anchor.atSeconds - source.videoStartSeconds) }))
        : anchorTargets;
      const rangeStart = Math.max(0, localStart ?? 0);
      const rangeEnd = Math.min(source.duration, localEnd ?? source.duration);
      const isSubRange = localStart !== undefined || localEnd !== undefined;
      const rangeSourceFrameCount = isSubRange
        ? await countFilmVideoPacketsInRange(source.file, source.videoStartSeconds + rangeStart, source.videoStartSeconds + rangeEnd, signal)
        : source.frameCount;
      const tracked = await trackFilmSubject({
        file: source.file,
        sourceWidth: source.width,
        sourceHeight: source.height,
        durationSeconds: source.duration,
        videoStartSeconds: source.videoStartSeconds,
        isVfr: source.frameRateIsConstant !== true,
        fps: source.exactFps ?? source.fps ?? 24,
        sourceFrameCount: rangeSourceFrameCount,
        target,
        anchorTargets: localAnchors,
        anchorMode,
        startSeconds: localStart,
        endSeconds: localEnd,
        smoothing,
        maxKeyframes,
        maxFrames,
        cropWidth,
        cropHeight,
        signal,
      });
      return result({ path: source.relativePath, timeBase, ...tracked });
    }),
  }), defineTool({
    name: "join_film_clips", label: "Join edited video clips",
    description: "Join project videos in the supplied order with optional per-clip trims (timeBase defaults to \"video\" [0..durationSeconds]; pass timeBase=\"presentation\" for container-timeline coordinates), custom or source frame rate (fps), custom output dimensions, and optional multi-track audio overlays (narration, BGM, SFX, or audio extracted directly from project videos with audio streams). Maximum total length is five minutes.",
    parameters: Type.Object({
      clips: Type.Array(Type.Object({
        path: videoPath,
        startSeconds: Type.Optional(seconds),
        endSeconds: Type.Optional(seconds),
        timeBase: Type.Optional(Type.Union([Type.Literal("video"), Type.Literal("presentation")], {
          description: "Coordinate basis for this clip's startSeconds/endSeconds: \"video\" (default) or \"presentation\".",
        })),
      }, shape), { minItems: 1, maxItems: 36 }),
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
        const start = clip.startSeconds ?? (clip.timeBase === "presentation" ? undefined : 0);
        if (clip.endSeconds !== undefined && start !== undefined && clip.endSeconds <= start) throw new Error(`Clip ${id} has an empty trim range.`);
        return {
          id, sceneId: "sequence", title: `Clip ${id}`, prompt: "", durationSeconds: 300,
          ...(start !== undefined ? { trimStartSeconds: start } : {}),
          ...(clip.endSeconds !== undefined ? { trimEndSeconds: clip.endSeconds } : {}),
          selectedVideoId: id,
          candidates: [{ id, kind: "video", path: clip.path, name: path.basename(clip.path), createdAt: time }],
        };
      });
      const clipTimeBases = clips.map((clip) => clip.timeBase);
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
        { fps, width, height, clipTimeBases, ...(tracks?.length ? { audioTracks: tracks } : {}) },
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
        const audioTimeline = track.fadeOutSeconds && track.trimEndSeconds === undefined
          ? await readFilmAudioTimeline(resolved.file, signal)
          : undefined;
        overlays.push({
          file: resolved.file,
          startSeconds: track.startSeconds ?? 0,
          trimStartSeconds: trimStart,
          trimEndSeconds: track.trimEndSeconds,
          volume: track.volume ?? 1,
          fadeInSeconds: track.fadeInSeconds ?? 0,
          fadeOutSeconds: track.fadeOutSeconds ?? 0,
          ...(audioTimeline ? { sourceAudioEndSeconds: audioTimeline.endSeconds, sourceDuration: audioTimeline.durationSeconds } : {}),
        });
      }
      const activeOverlays = overlays.filter((overlay) => overlay.volume > 0);
      const presentationEnd = source.timeline.presentationEndSeconds;
      const { filterComplex, outputLabel } = buildAudioMixFilter({
        baseAudioInput: source.hasAudio && videoVolume > 0
          ? { index: 0, volume: videoVolume, preserveTimeline: true }
          : undefined,
        overlays: activeOverlays,
        overlayStartIndex: 1,
        baseDurationSeconds: presentationEnd,
      });
      const directory = await mkdtemp(path.join(tmpdir(), "ohmyfilm-mix-"));
      const file = path.join(directory, "mixed.mp4");
      try {
        await execute(ffmpegExecutable(), [
          "-nostdin", "-hide_banner", "-loglevel", "error", "-max_alloc", "134217728", "-threads", "2",
          // Always preserve container timestamps so both base video and positive-start audio/video overlays evaluate consistently.
          "-copyts",
          ...filmMediaInput(source.file),
          ...activeOverlays.flatMap((overlay) => filmMediaInput(overlay.file)),
          "-filter_complex_threads", "2", "-filter_complex", filterComplex,
          "-map", "0:v:0", "-map", `[${outputLabel}]`,
          "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
          "-movie_timescale", "240000",
          "-map_metadata", "-1", "-movflags", "+faststart", file,
        ], { signal, windowsHide: true, maxBuffer: 32_000 });
        if (!(await stat(file)).size) throw new Error("FFmpeg did not produce an output.");
        signal.throwIfAborted();
        const saved = await saveEdit("mixed-audio", source.relativePath, signal, (info) => {
          if (source.frameCount !== undefined && info.frameCount !== undefined && info.frameCount !== source.frameCount) {
            throw new Error(`mix_film_audio output frame count (${info.frameCount}) diverged from source (${source.frameCount}).`);
          }
          const tol = Math.max(0.08, 2.5 / Math.max(1, source.exactFps ?? source.fps ?? 24));
          if (Math.abs(info.duration - source.duration) > tol) {
            throw new Error(`mix_film_audio output video duration (${info.duration.toFixed(3)}s) diverged from source (${source.duration.toFixed(3)}s).`);
          }
          if (Math.abs(info.videoStartSeconds - source.videoStartSeconds) > tol) {
            throw new Error(`mix_film_audio output video start (${info.videoStartSeconds.toFixed(3)}s) diverged from source (${source.videoStartSeconds.toFixed(3)}s).`);
          }
          if (info.audioEndSeconds !== undefined && Math.abs(info.audioEndSeconds - presentationEnd) > tol) {
            throw new Error(`mix_film_audio output audio end (${info.audioEndSeconds.toFixed(3)}s) diverged from presentation end (${presentationEnd.toFixed(3)}s).`);
          }
        })(file);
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

const videoDetails = ({ width, height, duration, hasAudio, fps, frameCount, timeline }: Awaited<ReturnType<typeof readFilmVideoInfo>>) => ({
  width, height, durationSeconds: duration, hasAudio,
  ...(fps !== undefined ? { fps } : {}),
  ...(frameCount !== undefined ? { frameCount } : {}),
  timeline,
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
  options?: {
    startSeconds?: number;
    durationSeconds?: number;
    copyTs?: boolean;
    audioFilter?: string;
    fpsMode?: "passthrough";
    encTimeBase?: string;
    videoTrackTimescale?: number;
    copyAudio?: boolean;
  }) {
  signal.throwIfAborted();
  const directory = await mkdtemp(path.join(tmpdir(), "ohmyfilm-edit-"));
  const file = path.join(directory, "edited.mp4");
  try {
    await execute(ffmpegExecutable(), [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-max_alloc", "134217728", "-threads", "2",
      ...(options?.copyTs ? ["-copyts"] : []),
      ...(options?.startSeconds ? ["-ss", options.startSeconds.toFixed(6)] : []), ...filmMediaInput(source),
      "-map", "0:v:0", "-map", "0:a:0?", "-filter_threads", "2", "-vf", filters.join(","),
      ...(options?.audioFilter ? ["-af", options.audioFilter] : []),
      "-threads", "2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p",
      ...(options?.fpsMode ? ["-fps_mode", options.fpsMode] : []),
      ...(options?.encTimeBase ? ["-enc_time_base:v", options.encTimeBase] : []),
      ...(options?.videoTrackTimescale ? ["-video_track_timescale", String(options.videoTrackTimescale)] : []),
      "-movie_timescale", "240000",
      ...(options?.copyAudio && !options?.audioFilter ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "192k"]),
      "-map_metadata", "-1", "-movflags", "+faststart",
      ...(options?.durationSeconds !== undefined ? ["-t", options.durationSeconds.toFixed(6)] : []),
      file,
    ], { signal, windowsHide: true, maxBuffer: 32_000 });
    if (!(await stat(file)).size) throw new Error("FFmpeg did not produce an output.");
    signal.throwIfAborted();
    return await save(file);
  } finally {
    await rm(file, { force: true });
    await rmdir(directory);
  }
}

function buildPiecewiseExpression(
  points: ReadonlyArray<{ t: number; v: number }>,
  timeExpr: string,
  easing: "linear" | "ease-in-out",
  minVal: number,
  maxVal: number,
): string {
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const terms: string[] = [];
  if (first.t > 0) {
    terms.push(`lt(${timeExpr},${first.t.toFixed(6)})*${first.v.toFixed(6)}`);
  }
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const t0 = a.t.toFixed(6);
    const t1 = b.t.toFixed(6);
    const dt = (b.t - a.t).toFixed(6);
    const dv = b.v - a.v;
    const u = `((${timeExpr}-${t0})/${dt})`;
    const valueExpr = Math.abs(dv) < 1e-9
      ? a.v.toFixed(6)
      : easing === "ease-in-out"
      ? `(${a.v.toFixed(6)}+(${dv.toFixed(6)})*pow(${u},2)*(3-2*${u}))`
      : `(${a.v.toFixed(6)}+(${dv.toFixed(6)})*${u})`;
    terms.push(`gte(${timeExpr},${t0})*lt(${timeExpr},${t1})*${valueExpr}`);
  }
  terms.push(`gte(${timeExpr},${last.t.toFixed(6)})*${last.v.toFixed(6)}`);
  return `clip(${terms.join("+")},${minVal.toFixed(6)},${maxVal.toFixed(6)})`;
}

function buildCropAxisExpression(
  keyframes: ReadonlyArray<{ atSeconds: number; x: number; y: number }>,
  axis: "x" | "y",
  maxOffset: number,
  easing: "linear" | "ease-in-out",
): string {
  return buildPiecewiseExpression(
    keyframes.map((kf) => ({ t: kf.atSeconds, v: kf[axis] })),
    "t",
    easing,
    0,
    maxOffset,
  );
}

const result = (details: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text: JSON.stringify(details) }],
  details,
});
