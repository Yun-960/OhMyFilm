import { spawn } from "node:child_process";
import { toFrameRateSpec } from "./film-export.js";
import { filmMediaInput } from "./film-video.js";
import { ffmpegExecutable } from "./media-tools.js";

const MAX_TRACK_WIDTH = 320;
const MAX_TRACK_HEIGHT = 240;
export const DEFAULT_MAX_TRACK_FRAMES = 7200;
const MAX_FEATURES = 36;
const LK_WINDOW_RADIUS = 3;
const LK_ITERATIONS = 8;
const FB_MAX_ERROR_PX = 1.8;

const FINE_TEMPLATE_SIZE = 16;
const COARSE_TEMPLATE_SIZE = 8;
const APPEARANCE_LOST_THRESHOLD = 0.45;
const APPEARANCE_RESEED_THRESHOLD = 0.45;
const REACQUIRE_THRESHOLD = 0.68;
const MIN_TEMPLATE_STD = 2.5;

export interface TrackSubjectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TrackSubjectAnchor extends TrackSubjectBox {
  atSeconds: number;
}

export interface TrackSubjectOptions {
  file: string;
  sourceWidth: number;
  sourceHeight: number;
  durationSeconds: number;
  /** Video stream's container start timestamp in seconds (0 for standard media). */
  videoStartSeconds?: number;
  /** Whether the source may be variable-frame-rate (enables full-timeline resampling before range slicing). */
  isVfr?: boolean;
  fps: number;
  sourceFrameCount?: number;
  target: TrackSubjectBox;
  anchorTargets?: readonly TrackSubjectAnchor[];
  anchorMode?: "exact" | "soft";
  startSeconds?: number;
  endSeconds?: number;
  smoothing?: number;
  maxKeyframes?: number;
  maxFrames?: number;
  cropWidth?: number;
  cropHeight?: number;
  signal?: AbortSignal;
}

export interface TrackSubjectKeyframe {
  atSeconds: number;
  centerX: number;
  centerY: number;
  confidence: number;
  flowConfidence: number;
  appearanceConfidence: number;
}

export interface TrackSubjectCropKeyframe {
  atSeconds: number;
  x: number;
  y: number;
}

export interface TrackSubjectFramingRisk {
  hasRisk: boolean;
  outOfBoundsFrames: number;
  maxDeviationPx: number;
}

export interface TrackSubjectAnchorBudgetWarning {
  /** Minimum `maxKeyframes` needed to preserve endpoints and all supplied anchor targets (plus pre-cut frames on abrupt jumps). */
  requiredKeyframes: number;
  maxKeyframes: number;
  omittedAnchorCount: number;
}

export interface TrackSubjectResult {
  method: "optical-flow";
  sourceWidth: number;
  sourceHeight: number;
  fps: number;
  frameCount: number;
  sourceFrameCount: number;
  expectedSampleCount: number;
  processedFrameCount: number;
  coveredDurationSeconds: number;
  coverageRatio: number;
  truncated: boolean;
  keyframes: TrackSubjectKeyframe[];
  cropKeyframes?: TrackSubjectCropKeyframe[];
  framingRisk?: TrackSubjectFramingRisk;
  anchorBudgetWarning?: TrackSubjectAnchorBudgetWarning;
  confidence: number[];
  flowConfidence: number[];
  appearanceConfidence: number[];
  averageConfidence: number;
  averageFlowConfidence: number;
  averageAppearanceConfidence: number;
  lostRanges: Array<{ startSeconds: number; endSeconds: number }>;
  reacquiredAtSeconds: number[];
  requiresReview: boolean;
}

interface GrayImage {
  width: number;
  height: number;
  data: Float32Array;
}

type Pyramid = GrayImage[];

interface Point2D {
  x: number;
  y: number;
}

interface AppearanceTemplate {
  size: number;
  /** Zero-mean, unit-L2-norm patch values. */
  norm: Float32Array;
  /** Standard deviation of the source patch intensity (0..255 scale). */
  std: number;
}

interface ProcTargetBox {
  boxX: number;
  boxY: number;
  boxW: number;
  boxH: number;
  /** Exact target center offset relative to (boxX, boxY), preserving sub-box center on 4K small targets. */
  centerOffsetX: number;
  centerOffsetY: number;
}

function round(value: number, places = 3): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function resolveProcBox(
  target: TrackSubjectBox,
  procW: number,
  procH: number,
  scaleX: number,
  scaleY: number,
): ProcTargetBox {
  const rawCx = (target.x + target.width * 0.5) * scaleX;
  const rawCy = (target.y + target.height * 0.5) * scaleY;
  const boxW = Math.min(procW, Math.max(8, target.width * scaleX));
  const boxH = Math.min(procH, Math.max(8, target.height * scaleY));
  const boxX = clamp(rawCx - boxW * 0.5, 0, Math.max(0, procW - boxW));
  const boxY = clamp(rawCy - boxH * 0.5, 0, Math.max(0, procH - boxH));
  return {
    boxX,
    boxY,
    boxW,
    boxH,
    centerOffsetX: rawCx - boxX,
    centerOffsetY: rawCy - boxY,
  };
}

/**
 * Streams decoded grayscale frames one at a time so tracking uses O(1) memory.
 * Decodes up to `maxFrames + 1` frames so we can detect with certainty whether additional resampled
 * frames existed beyond `maxFrames` (critical for VFR sources where raw packet count < resampled count).
 */
function streamGrayscaleFrames(
  file: string,
  procW: number,
  procH: number,
  startSeconds: number,
  videoStartSeconds: number,
  isVfr: boolean,
  durationSeconds: number,
  spec: ReturnType<typeof toFrameRateSpec>,
  maxFrames: number,
  onFrame: (frame: Uint8Array, index: number) => void,
  signal?: AbortSignal,
): Promise<{ processed: number; hasMoreFrames: boolean }> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const decodeLimit = maxFrames + 1;
    const hasVideoOffset = videoStartSeconds > 1e-4;
    // When cutting into a non-zero startSeconds on VFR or offset media, resample on the FULL original timeline FIRST
    // (preserving held-frame gaps accurately) and trim by output frame index afterward so frames never shift early.
    const useFullTimelineResample = startSeconds > 0 && (isVfr || hasVideoOffset);
    const startFrame = Math.max(0, Math.round((startSeconds * spec.num) / spec.den));
    const segmentFrames = Math.max(2, Math.round((durationSeconds * spec.num) / spec.den));
    const endFrame = startFrame + Math.min(decodeLimit, segmentFrames);
    const vf = useFullTimelineResample
      ? `scale=${procW}:${procH}:flags=bilinear,fps=${spec.ffmpegExpr}:start_time=${Math.max(0, videoStartSeconds).toFixed(6)},trim=start_frame=${startFrame}:end_frame=${endFrame},setpts=PTS-STARTPTS,format=gray`
      : `scale=${procW}:${procH}:flags=bilinear,setpts=PTS-STARTPTS,fps=${spec.ffmpegExpr},format=gray`;
    const args = [
      "-nostdin", "-hide_banner", "-loglevel", "error",
      ...(useFullTimelineResample ? ["-copyts"] : startSeconds > 0 ? ["-ss", startSeconds.toFixed(6)] : []),
      ...filmMediaInput(file),
      "-map", "0:v:0",
      "-vf", vf,
      "-frames:v", String(decodeLimit),
      ...(!useFullTimelineResample ? ["-t", durationSeconds.toFixed(6)] : []),
      "-f", "rawvideo",
      "pipe:1",
    ];
    const frameBytes = procW * procH;
    let carry = Buffer.alloc(0);
    let frameIndex = 0;
    let hasMoreFrames = false;
    let stderr = "";
    let failed: Error | undefined;
    const child = spawn(ffmpegExecutable(), args, {
      signal,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk: Buffer) => {
      if (failed || hasMoreFrames) return;
      const combined = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
      let offset = 0;
      try {
        while (offset + frameBytes <= combined.length) {
          if (frameIndex >= maxFrames) {
            hasMoreFrames = true;
            break;
          }
          const view = new Uint8Array(combined.buffer, combined.byteOffset + offset, frameBytes);
          onFrame(view, frameIndex);
          frameIndex += 1;
          offset += frameBytes;
        }
      } catch (error) {
        failed = error instanceof Error ? error : new Error(String(error));
        child.kill();
        return;
      }
      carry = !hasMoreFrames && offset < combined.length ? Buffer.from(combined.subarray(offset)) : Buffer.alloc(0);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-1200);
    });
    child.once("error", (error) => { failed = error; });
    child.once("close", (code) => {
      if (signal?.aborted) { reject(signal.reason); return; }
      if (failed || code !== 0) {
        reject(new Error(`FFmpeg frame decode failed: ${failed?.message ?? (stderr.trim() || `exit ${code}`)}`));
        return;
      }
      resolve({ processed: frameIndex, hasMoreFrames });
    });
  });
}

function downsample2x(src: GrayImage): GrayImage {
  const width = Math.max(8, Math.floor(src.width / 2));
  const height = Math.max(8, Math.floor(src.height / 2));
  const data = new Float32Array(width * height);
  const s = src.data;
  const sw = src.width;
  const sh = src.height;
  for (let y = 0; y < height; y += 1) {
    const sy0 = Math.min(sh - 1, y * 2);
    const sy1 = Math.min(sh - 1, sy0 + 1);
    for (let x = 0; x < width; x += 1) {
      const sx0 = Math.min(sw - 1, x * 2);
      const sx1 = Math.min(sw - 1, sx0 + 1);
      data[y * width + x] = 0.25 * (
        s[sy0 * sw + sx0]! + s[sy0 * sw + sx1]! + s[sy1 * sw + sx0]! + s[sy1 * sw + sx1]!
      );
    }
  }
  return { width, height, data };
}

function buildPyramid(raw: Uint8Array, width: number, height: number): Pyramid {
  const f0 = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) f0[i] = raw[i]!;
  const l0: GrayImage = { width, height, data: f0 };
  const l1 = downsample2x(l0);
  const l2 = downsample2x(l1);
  return [l0, l1, l2];
}

function sampleBilinear(img: GrayImage, x: number, y: number): number {
  const cx = clamp(x, 0, img.width - 1.001);
  const cy = clamp(y, 0, img.height - 1.001);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const fx = cx - x0;
  const fy = cy - y0;
  const w = img.width;
  const d = img.data;
  const row0 = y0 * w + x0;
  const row1 = row0 + w;
  return (
    d[row0]! * (1 - fx) * (1 - fy)
    + d[row0 + 1]! * fx * (1 - fy)
    + d[row1]! * (1 - fx) * fy
    + d[row1 + 1]! * fx * fy
  );
}

/** Extracts a zero-mean, unit-L2-norm grayscale appearance template for NCC verification & re-acquisition. */
function extractTemplate(
  img: GrayImage,
  bx: number,
  by: number,
  bw: number,
  bh: number,
  size: number,
): AppearanceTemplate {
  const count = size * size;
  const values = new Float32Array(count);
  let sum = 0;
  let k = 0;
  for (let iy = 0; iy < size; iy += 1) {
    const sy = by + ((iy + 0.5) / size) * bh;
    for (let ix = 0; ix < size; ix += 1) {
      const sx = bx + ((ix + 0.5) / size) * bw;
      const v = sampleBilinear(img, sx, sy);
      values[k] = v;
      sum += v;
      k += 1;
    }
  }
  const mean = sum / count;
  let sumSq = 0;
  for (let i = 0; i < count; i += 1) {
    const centered = values[i]! - mean;
    values[i] = centered;
    sumSq += centered * centered;
  }
  const std = Math.sqrt(sumSq / count);
  const norm = new Float32Array(count);
  if (sumSq > 1e-6) {
    const invLen = 1 / Math.sqrt(sumSq);
    for (let i = 0; i < count; i += 1) norm[i] = values[i]! * invLen;
  }
  return { size, norm, std };
}

/** Computes Normalized Cross-Correlation in [-1, 1], rejecting low-contrast flat patches to prevent noise matches. */
function templateNCC(candidate: AppearanceTemplate, reference: AppearanceTemplate): number {
  if (reference.std < MIN_TEMPLATE_STD) return 0;
  const minCandidateStd = Math.max(MIN_TEMPLATE_STD, reference.std * 0.25);
  if (candidate.std < minCandidateStd) return 0;
  let dot = 0;
  const a = candidate.norm;
  const b = reference.norm;
  for (let i = 0; i < a.length; i += 1) dot += a[i]! * b[i]!;
  return clamp(dot, -1, 1);
}

function blendTemplate(recent: AppearanceTemplate, current: AppearanceTemplate, alpha: number): AppearanceTemplate {
  const count = recent.norm.length;
  const merged = new Float32Array(count);
  let sumSq = 0;
  for (let i = 0; i < count; i += 1) {
    const v = (1 - alpha) * recent.norm[i]! + alpha * current.norm[i]!;
    merged[i] = v;
    sumSq += v * v;
  }
  if (sumSq > 1e-6) {
    const invLen = 1 / Math.sqrt(sumSq);
    for (let i = 0; i < count; i += 1) merged[i] = merged[i]! * invLen;
  }
  return {
    size: recent.size,
    norm: merged,
    std: (1 - alpha) * recent.std + alpha * current.std,
  };
}

/** Runs one coarse-to-fine NCC search pass at the requested grid stride. */
function searchAppearancePass(
  img: GrayImage,
  boxW: number,
  boxH: number,
  stepX: number,
  stepY: number,
  initCoarse: AppearanceTemplate,
  recentCoarse: AppearanceTemplate,
  initFine: AppearanceTemplate,
  recentFine: AppearanceTemplate,
): { x: number; y: number; score: number } | undefined {
  const maxX = Math.max(0, img.width - boxW);
  const maxY = Math.max(0, img.height - boxH);
  const coarseTop: Array<{ x: number; y: number; score: number }> = [];
  for (let y = 0; y <= maxY; y += stepY) {
    for (let x = 0; x <= maxX; x += stepX) {
      const patch = extractTemplate(img, x, y, boxW, boxH, COARSE_TEMPLATE_SIZE);
      const score = Math.max(templateNCC(patch, initCoarse), templateNCC(patch, recentCoarse));
      if (score < 0.42) continue;
      if (coarseTop.length < 4) {
        coarseTop.push({ x, y, score });
        coarseTop.sort((a, b) => b.score - a.score);
      } else if (score > coarseTop[coarseTop.length - 1]!.score) {
        coarseTop[coarseTop.length - 1] = { x, y, score };
        coarseTop.sort((a, b) => b.score - a.score);
      }
    }
  }
  if (coarseTop.length === 0) return undefined;

  let best: { x: number; y: number; score: number } | undefined;
  for (const cand of coarseTop) {
    let curX = cand.x;
    let curY = cand.y;
    let curScore = -1;
    // Two-pass local refinement: 2px grid, then 1px grid around peak.
    for (const [radius, stride] of [[Math.max(stepX, stepY), 2], [3, 1]] as const) {
      let localBestX = curX;
      let localBestY = curY;
      let localBestScore = curScore;
      const xMin = Math.max(0, Math.round(curX - radius));
      const xMax = Math.min(maxX, Math.round(curX + radius));
      const yMin = Math.max(0, Math.round(curY - radius));
      const yMax = Math.min(maxY, Math.round(curY + radius));
      for (let y = yMin; y <= yMax; y += stride) {
        for (let x = xMin; x <= xMax; x += stride) {
          const fine = extractTemplate(img, x, y, boxW, boxH, FINE_TEMPLATE_SIZE);
          const score = Math.max(templateNCC(fine, initFine), templateNCC(fine, recentFine));
          if (score > localBestScore) {
            localBestScore = score;
            localBestX = x;
            localBestY = y;
          }
        }
      }
      curX = localBestX;
      curY = localBestY;
      curScore = localBestScore;
    }
    if (!best || curScore > best.score) {
      best = { x: curX, y: curY, score: curScore };
    }
  }
  return best;
}

/**
 * Progressive two-tier full-frame NCC search: runs fast box/4 stride first, then falls back to denser box/8
 * stride (min 4px) only when the fast pass does not meet the re-acquisition threshold.
 */
function searchTargetByAppearance(
  img: GrayImage,
  boxW: number,
  boxH: number,
  initCoarse: AppearanceTemplate,
  recentCoarse: AppearanceTemplate,
  initFine: AppearanceTemplate,
  recentFine: AppearanceTemplate,
): { x: number; y: number; score: number } | undefined {
  if (initFine.std < MIN_TEMPLATE_STD) return undefined;
  const fastStepX = Math.max(4, Math.round(boxW / 4));
  const fastStepY = Math.max(4, Math.round(boxH / 4));
  const fast = searchAppearancePass(img, boxW, boxH, fastStepX, fastStepY, initCoarse, recentCoarse, initFine, recentFine);
  if (fast && fast.score >= REACQUIRE_THRESHOLD) return fast;

  const denseStepX = Math.max(4, Math.round(boxW / 8));
  const denseStepY = Math.max(4, Math.round(boxH / 8));
  if (denseStepX === fastStepX && denseStepY === fastStepY) return fast;
  const dense = searchAppearancePass(img, boxW, boxH, denseStepX, denseStepY, initCoarse, recentCoarse, initFine, recentFine);
  if (!dense) return fast;
  if (!fast || dense.score > fast.score) return dense;
  return fast;
}

function detectShiTomasiFeatures(
  img: GrayImage,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): Point2D[] {
  const margin = LK_WINDOW_RADIUS + 2;
  const xStart = Math.max(margin, Math.floor(bx));
  const yStart = Math.max(margin, Math.floor(by));
  const xEnd = Math.min(img.width - 1 - margin, Math.ceil(bx + bw));
  const yEnd = Math.min(img.height - 1 - margin, Math.ceil(by + bh));
  const w = img.width;
  const d = img.data;
  const candidates: Array<{ x: number; y: number; score: number }> = [];

  for (let y = yStart; y <= yEnd; y += 1) {
    for (let x = xStart; x <= xEnd; x += 1) {
      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        const row = (y + dy) * w;
        for (let dx = -1; dx <= 1; dx += 1) {
          const idx = row + x + dx;
          const ix = 0.5 * (d[idx + 1]! - d[idx - 1]!);
          const iy = 0.5 * (d[idx + w]! - d[idx - w]!);
          sxx += ix * ix;
          syy += iy * iy;
          sxy += ix * iy;
        }
      }
      const trace = sxx + syy;
      const diff = sxx - syy;
      const disc = Math.sqrt(Math.max(0, diff * diff + 4 * sxy * sxy));
      const minEigen = 0.5 * (trace - disc);
      if (minEigen > 8) {
        candidates.push({ x, y, score: minEigen });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const picked: Point2D[] = [];
  const minDistSq = 9; // 3px spacing
  for (const c of candidates) {
    if (picked.length >= MAX_FEATURES) break;
    if (picked.every((p) => (p.x - c.x) ** 2 + (p.y - c.y) ** 2 >= minDistSq)) {
      picked.push({ x: c.x, y: c.y });
    }
  }

  // If the region has very sparse interior corners (e.g. solid flat shape), seed boundary/grid points
  // so edge gradients still drive optical flow reliably.
  if (picked.length < 8 && xEnd >= xStart && yEnd >= yStart) {
    const steps = 4;
    for (let iy = 0; iy <= steps && picked.length < MAX_FEATURES; iy += 1) {
      for (let ix = 0; ix <= steps && picked.length < MAX_FEATURES; ix += 1) {
        const px = xStart + ((xEnd - xStart) * ix) / steps;
        const py = yStart + ((yEnd - yStart) * iy) / steps;
        if (picked.every((p) => (p.x - px) ** 2 + (p.y - py) ** 2 >= 4)) {
          picked.push({ x: px, y: py });
        }
      }
    }
  }
  return picked;
}

function trackPointLK(prevPyr: Pyramid, nextPyr: Pyramid, pt: Point2D): Point2D | undefined {
  const levels = prevPyr.length;
  let gx = 0;
  let gy = 0;
  for (let level = levels - 1; level >= 0; level -= 1) {
    const scale = 1 / (1 << level);
    const prev = prevPyr[level]!;
    const next = nextPyr[level]!;
    const px = pt.x * scale;
    const py = pt.y * scale;
    if (
      px < LK_WINDOW_RADIUS + 1 || px > prev.width - LK_WINDOW_RADIUS - 2
      || py < LK_WINDOW_RADIUS + 1 || py > prev.height - LK_WINDOW_RADIUS - 2
    ) {
      if (level === 0) return undefined;
      gx *= 2;
      gy *= 2;
      continue;
    }

    // Precompute patch intensity & spatial gradients on prev image.
    const winSide = LK_WINDOW_RADIUS * 2 + 1;
    const patchSize = winSide * winSide;
    const patchI = new Float32Array(patchSize);
    const patchIx = new Float32Array(patchSize);
    const patchIy = new Float32Array(patchSize);
    let gxx = 0;
    let gyy = 0;
    let gxy = 0;
    let k = 0;
    for (let dy = -LK_WINDOW_RADIUS; dy <= LK_WINDOW_RADIUS; dy += 1) {
      for (let dx = -LK_WINDOW_RADIUS; dx <= LK_WINDOW_RADIUS; dx += 1) {
        const sx = px + dx;
        const sy = py + dy;
        const val = sampleBilinear(prev, sx, sy);
        const ix = 0.5 * (sampleBilinear(prev, sx + 1, sy) - sampleBilinear(prev, sx - 1, sy));
        const iy = 0.5 * (sampleBilinear(prev, sx, sy + 1) - sampleBilinear(prev, sx, sy - 1));
        patchI[k] = val;
        patchIx[k] = ix;
        patchIy[k] = iy;
        gxx += ix * ix;
        gyy += iy * iy;
        gxy += ix * iy;
        k += 1;
      }
    }
    const det = gxx * gyy - gxy * gxy;
    const trace = gxx + gyy;
    const minEigen = 0.5 * (trace - Math.sqrt(Math.max(0, (gxx - gyy) ** 2 + 4 * gxy * gxy)));
    if (det < 1e-2 || minEigen < 0.5) {
      if (level === 0) return undefined;
      gx *= 2;
      gy *= 2;
      continue;
    }
    const invDet = 1 / det;

    let vx = 0;
    let vy = 0;
    let outOfBounds = false;
    for (let iter = 0; iter < LK_ITERATIONS; iter += 1) {
      let bx = 0;
      let by = 0;
      let idx = 0;
      const nxCenter = px + gx + vx;
      const nyCenter = py + gy + vy;
      if (
        nxCenter < LK_WINDOW_RADIUS + 1 || nxCenter > next.width - LK_WINDOW_RADIUS - 2
        || nyCenter < LK_WINDOW_RADIUS + 1 || nyCenter > next.height - LK_WINDOW_RADIUS - 2
      ) {
        outOfBounds = true;
        break;
      }
      for (let dy = -LK_WINDOW_RADIUS; dy <= LK_WINDOW_RADIUS; dy += 1) {
        for (let dx = -LK_WINDOW_RADIUS; dx <= LK_WINDOW_RADIUS; dx += 1) {
          const diff = patchI[idx]! - sampleBilinear(next, nxCenter + dx, nyCenter + dy);
          bx += diff * patchIx[idx]!;
          by += diff * patchIy[idx]!;
          idx += 1;
        }
      }
      const stepX = (gyy * bx - gxy * by) * invDet;
      const stepY = (-gxy * bx + gxx * by) * invDet;
      vx += stepX;
      vy += stepY;
      if (stepX * stepX + stepY * stepY < 1e-4) break;
    }
    if (outOfBounds) {
      if (level === 0) return undefined;
      gx *= 2;
      gy *= 2;
      continue;
    }

    if (level === 0) {
      const fx = px + gx + vx;
      const fy = py + gy + vy;
      if (fx < 1 || fx > next.width - 2 || fy < 1 || fy > next.height - 2) return undefined;
      return { x: fx, y: fy };
    }
    gx = 2 * (gx + vx);
    gy = 2 * (gy + vy);
  }
  return undefined;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : 0.5 * (sorted[mid - 1]! + sorted[mid]!);
}

function smoothZeroPhase(values: number[], smoothing: number): number[] {
  if (values.length <= 2 || smoothing <= 0.01) return [...values];
  const alpha = clamp(1 - smoothing * 0.85, 0.12, 1);
  const fwd = new Array<number>(values.length);
  fwd[0] = values[0]!;
  for (let i = 1; i < values.length; i += 1) {
    fwd[i] = alpha * values[i]! + (1 - alpha) * fwd[i - 1]!;
  }
  const bwd = new Array<number>(values.length);
  bwd[values.length - 1] = fwd[values.length - 1]!;
  for (let i = values.length - 2; i >= 0; i -= 1) {
    bwd[i] = alpha * fwd[i]! + (1 - alpha) * bwd[i + 1]!;
  }
  // Pin endpoints to preserve start/end target fidelity.
  bwd[0] = values[0]!;
  bwd[values.length - 1] = values[values.length - 1]!;
  return bwd;
}

function smoothSegmented(
  values: number[],
  smoothing: number,
  boundaries: readonly number[],
): number[] {
  if (values.length <= 2 || smoothing <= 0.01) return [...values];
  const cuts = [...new Set(boundaries.filter((idx) => idx > 0 && idx < values.length))].sort((a, b) => a - b);
  if (cuts.length === 0) return smoothZeroPhase(values, smoothing);
  const out = new Array<number>(values.length);
  let start = 0;
  for (const cut of [...cuts, values.length]) {
    const segment = smoothZeroPhase(values.slice(start, cut), smoothing);
    for (let i = 0; i < segment.length; i += 1) out[start + i] = segment[i]!;
    start = cut;
  }
  return out;
}

function selectKeyframesRDP(
  points: ReadonlyArray<TrackSubjectKeyframe>,
  maxKeyframes: number,
  pinnedIndices: ReadonlyArray<number> = [],
): TrackSubjectKeyframe[] {
  if (points.length <= maxKeyframes) return [...points];
  const kept = new Set<number>([0, points.length - 1]);
  for (const idx of pinnedIndices) {
    if (kept.size >= maxKeyframes) break;
    if (idx > 0 && idx < points.length - 1) kept.add(idx);
  }
  const pointError = (idx: number, aIdx: number, bIdx: number): number => {
    const a = points[aIdx]!;
    const b = points[bIdx]!;
    const p = points[idx]!;
    const dt = b.atSeconds - a.atSeconds;
    const u = dt > 1e-9 ? (p.atSeconds - a.atSeconds) / dt : 0;
    const ix = a.centerX + (b.centerX - a.centerX) * u;
    const iy = a.centerY + (b.centerY - a.centerY) * u;
    return Math.hypot(p.centerX - ix, p.centerY - iy);
  };

  while (kept.size < maxKeyframes) {
    const sortedIndices = [...kept].sort((a, b) => a - b);
    let bestIdx = -1;
    let bestErr = -1;
    for (let s = 0; s < sortedIndices.length - 1; s += 1) {
      const a = sortedIndices[s]!;
      const b = sortedIndices[s + 1]!;
      for (let i = a + 1; i < b; i += 1) {
        const err = pointError(i, a, b);
        if (err > bestErr) {
          bestErr = err;
          bestIdx = i;
        }
      }
    }
    if (bestIdx < 0 || bestErr < 0.75) break;
    kept.add(bestIdx);
  }
  return [...kept].sort((a, b) => a - b).map((idx) => points[idx]!);
}

function interpolateCropAt(
  cropKeyframes: ReadonlyArray<TrackSubjectCropKeyframe>,
  atSeconds: number,
): { x: number; y: number } {
  if (cropKeyframes.length === 1 || atSeconds <= cropKeyframes[0]!.atSeconds) {
    return { x: cropKeyframes[0]!.x, y: cropKeyframes[0]!.y };
  }
  const last = cropKeyframes[cropKeyframes.length - 1]!;
  if (atSeconds >= last.atSeconds) return { x: last.x, y: last.y };
  for (let i = 0; i < cropKeyframes.length - 1; i += 1) {
    const a = cropKeyframes[i]!;
    const b = cropKeyframes[i + 1]!;
    if (atSeconds >= a.atSeconds && atSeconds <= b.atSeconds) {
      const dt = b.atSeconds - a.atSeconds;
      const u = dt > 1e-9 ? (atSeconds - a.atSeconds) / dt : 0;
      return {
        x: a.x + (b.x - a.x) * u,
        y: a.y + (b.y - a.y) * u,
      };
    }
  }
  return { x: last.x, y: last.y };
}

/** Tracks a user-specified subject bounding box (plus optional multi-timepoint anchor boxes) using streaming Pyramidal LK optical flow + NCC appearance verification and occlusion re-acquisition. */
export async function trackFilmSubject(options: TrackSubjectOptions): Promise<TrackSubjectResult> {
  const {
    file,
    sourceWidth,
    sourceHeight,
    durationSeconds,
    videoStartSeconds = 0,
    isVfr = false,
    fps,
    sourceFrameCount,
    target,
    anchorTargets = [],
    anchorMode = "exact",
    smoothing = 0.65,
    maxKeyframes = 24,
    maxFrames = DEFAULT_MAX_TRACK_FRAMES,
    cropWidth,
    cropHeight,
    signal,
  } = options;
  const startSeconds = Math.max(0, options.startSeconds ?? 0);
  const endSeconds = Math.min(durationSeconds, options.endSeconds ?? durationSeconds);
  if (endSeconds <= startSeconds) throw new Error("Tracking time range must be non-empty.");
  const spec = toFrameRateSpec(fps);
  const frameDuration = spec.den / spec.num;
  const scale = Math.min(1, MAX_TRACK_WIDTH / sourceWidth, MAX_TRACK_HEIGHT / sourceHeight);
  const procW = Math.max(32, Math.floor((sourceWidth * scale) / 2) * 2);
  const procH = Math.max(32, Math.floor((sourceHeight * scale) / 2) * 2);
  const scaleX = procW / sourceWidth;
  const scaleY = procH / sourceHeight;

  let activeBox = resolveProcBox(target, procW, procH, scaleX, scaleY);
  const sortedAnchors = [...anchorTargets]
    .filter((anchor) => anchor.atSeconds > startSeconds + frameDuration * 0.25 && anchor.atSeconds <= endSeconds + frameDuration * 0.5)
    .sort((a, b) => a.atSeconds - b.atSeconds);
  let nextAnchorIdx = 0;

  let prevPyr: Pyramid | undefined;
  let features: Point2D[] = [];
  let initFine!: AppearanceTemplate;
  let recentFine!: AppearanceTemplate;
  let prevFine!: AppearanceTemplate;
  let initCoarse!: AppearanceTemplate;
  let recentCoarse!: AppearanceTemplate;
  let isLost = false;
  let lostStartIdx: number | undefined;
  let lowAppStaticStreak = 0;

  const centersX: number[] = [];
  const centersY: number[] = [];
  const confidences: number[] = [];
  const flowConfidences: number[] = [];
  const appearanceConfidences: number[] = [];
  const reacquiredAtSeconds: number[] = [];
  const anchorFrameIndices: number[] = [];

  const sourceCenterOf = (box: ProcTargetBox) => ({
    cx: clamp((box.boxX + box.centerOffsetX) / scaleX, 0, sourceWidth),
    cy: clamp((box.boxY + box.centerOffsetY) / scaleY, 0, sourceHeight),
  });

  const initializeFromBox = (img: GrayImage, box: ProcTargetBox) => {
    activeBox = box;
    initFine = extractTemplate(img, box.boxX, box.boxY, box.boxW, box.boxH, FINE_TEMPLATE_SIZE);
    recentFine = initFine;
    prevFine = initFine;
    initCoarse = extractTemplate(img, box.boxX, box.boxY, box.boxW, box.boxH, COARSE_TEMPLATE_SIZE);
    recentCoarse = initCoarse;
    features = detectShiTomasiFeatures(img, box.boxX, box.boxY, box.boxW, box.boxH);
    lowAppStaticStreak = 0;
  };

  const frameLimit = clamp(Math.trunc(maxFrames), 2, 18_000);
  const { processed: processedFrameCount, hasMoreFrames } = await streamGrayscaleFrames(
    file,
    procW,
    procH,
    startSeconds,
    videoStartSeconds,
    isVfr,
    endSeconds - startSeconds,
    spec,
    frameLimit,
    (frame, idx) => {
      signal?.throwIfAborted();
      const frameTime = startSeconds + idx * frameDuration;
      const currPyr = buildPyramid(frame, procW, procH);
      if (idx === 0) {
        prevPyr = currPyr;
        initializeFromBox(currPyr[0]!, activeBox);
        const hasTexture = initFine.std >= MIN_TEMPLATE_STD;
        const { cx, cy } = sourceCenterOf(activeBox);
        centersX.push(cx);
        centersY.push(cy);
        const initialScore = hasTexture ? 1 : 0;
        flowConfidences.push(initialScore);
        appearanceConfidences.push(initialScore);
        confidences.push(initialScore);
        if (!hasTexture) {
          isLost = true;
          lostStartIdx = 0;
        }
        return;
      }

      // Check whether the user supplied a manual anchor target box at this timestamp (e.g. after a turn/occlusion).
      if (nextAnchorIdx < sortedAnchors.length && frameTime >= sortedAnchors[nextAnchorIdx]!.atSeconds - frameDuration * 0.5) {
        const anchor = sortedAnchors[nextAnchorIdx]!;
        while (nextAnchorIdx < sortedAnchors.length && frameTime >= sortedAnchors[nextAnchorIdx]!.atSeconds - frameDuration * 0.5) {
          nextAnchorIdx += 1;
        }
        const anchoredBox = resolveProcBox(anchor, procW, procH, scaleX, scaleY);
        anchorFrameIndices.push(idx);
        initializeFromBox(currPyr[0]!, anchoredBox);
        const { cx, cy } = sourceCenterOf(anchoredBox);
        if (isLost && lostStartIdx !== undefined && lostStartIdx > 0 && idx > lostStartIdx) {
          const anchorIdx = lostStartIdx - 1;
          const ax = centersX[anchorIdx]!;
          const ay = centersY[anchorIdx]!;
          const span = idx - anchorIdx;
          for (let j = lostStartIdx; j < idx; j += 1) {
            const u = (j - anchorIdx) / span;
            centersX[j] = ax + (cx - ax) * u;
            centersY[j] = ay + (cy - ay) * u;
          }
          reacquiredAtSeconds.push(round(frameTime, 3));
        }
        isLost = false;
        lostStartIdx = undefined;
        const score = initFine.std >= MIN_TEMPLATE_STD ? 1 : 0;
        centersX.push(cx);
        centersY.push(cy);
        flowConfidences.push(score);
        appearanceConfidences.push(score);
        confidences.push(score);
        prevPyr = currPyr;
        return;
      }

      if (isLost) {
        // Stay in lost state instead of locking onto occluders or static background; attempt progressive NCC re-acquisition.
        const found = searchTargetByAppearance(
          currPyr[0]!,
          activeBox.boxW,
          activeBox.boxH,
          initCoarse,
          recentCoarse,
          initFine,
          recentFine,
        );
        if (found && found.score >= REACQUIRE_THRESHOLD) {
          activeBox = { ...activeBox, boxX: found.x, boxY: found.y };
          const { cx: reacquiredX, cy: reacquiredY } = sourceCenterOf(activeBox);
          // Smoothly bridge occluded center positions between last reliable frame and re-acquired location.
          if (lostStartIdx !== undefined && lostStartIdx > 0 && idx > lostStartIdx) {
            const anchorIdx = lostStartIdx - 1;
            const ax = centersX[anchorIdx]!;
            const ay = centersY[anchorIdx]!;
            const span = idx - anchorIdx;
            for (let j = lostStartIdx; j < idx; j += 1) {
              const u = (j - anchorIdx) / span;
              centersX[j] = ax + (reacquiredX - ax) * u;
              centersY[j] = ay + (reacquiredY - ay) * u;
            }
          }
          isLost = false;
          lostStartIdx = undefined;
          lowAppStaticStreak = 0;
          reacquiredAtSeconds.push(round(frameTime, 3));
          features = detectShiTomasiFeatures(currPyr[0]!, activeBox.boxX, activeBox.boxY, activeBox.boxW, activeBox.boxH);
          prevFine = extractTemplate(currPyr[0]!, activeBox.boxX, activeBox.boxY, activeBox.boxW, activeBox.boxH, FINE_TEMPLATE_SIZE);
          const appScore = round(clamp(found.score, 0, 1), 3);
          centersX.push(reacquiredX);
          centersY.push(reacquiredY);
          flowConfidences.push(appScore);
          appearanceConfidences.push(appScore);
          confidences.push(appScore);
          prevPyr = currPyr;
          return;
        }
        // Still occluded or absent: hold last center and report zero confidence so lostRanges stays accurate.
        const bestScore = found ? round(clamp(found.score * 0.4, 0, 0.2), 3) : 0;
        centersX.push(centersX[centersX.length - 1]!);
        centersY.push(centersY[centersY.length - 1]!);
        flowConfidences.push(0);
        appearanceConfidences.push(bestScore);
        confidences.push(0);
        prevPyr = currPyr;
        return;
      }

      const matches: Array<{ pt: Point2D; dx: number; dy: number; fbErr: number }> = [];
      const totalTried = Math.max(1, features.length);
      for (const pt of features) {
        const fwd = trackPointLK(prevPyr!, currPyr, pt);
        if (!fwd) continue;
        const bwd = trackPointLK(currPyr, prevPyr!, fwd);
        if (!bwd) continue;
        const fbErr = Math.hypot(bwd.x - pt.x, bwd.y - pt.y);
        if (fbErr > FB_MAX_ERROR_PX) continue;
        matches.push({ pt: fwd, dx: fwd.x - pt.x, dy: fwd.y - pt.y, fbErr });
      }

      let dx = 0;
      let dy = 0;
      let flowConf = 0;
      const survivors: Point2D[] = [];

      if (matches.length >= 3) {
        const medDx = median(matches.map((m) => m.dx));
        const medDy = median(matches.map((m) => m.dy));
        const residuals = matches.map((m) => Math.hypot(m.dx - medDx, m.dy - medDy));
        const mad = median(residuals);
        const threshold = Math.max(1.5, 2.5 * mad);
        const inliers = matches.filter((_, mIdx) => residuals[mIdx]! <= threshold);
        if (inliers.length >= 2) {
          let sumDx = 0;
          let sumDy = 0;
          let sumFb = 0;
          for (const m of inliers) {
            sumDx += m.dx;
            sumDy += m.dy;
            sumFb += m.fbErr;
            survivors.push(m.pt);
          }
          dx = sumDx / inliers.length;
          dy = sumDy / inliers.length;
          const avgFb = sumFb / inliers.length;
          const survivalRatio = Math.min(1, inliers.length / Math.min(12, totalTried));
          const fbScore = clamp(1 - avgFb / FB_MAX_ERROR_PX, 0, 1);
          flowConf = round(clamp(survivalRatio * 0.65 + fbScore * 0.35, 0, 1), 3);
        }
      } else if (matches.length > 0) {
        dx = matches.reduce((s, m) => s + m.dx, 0) / matches.length;
        dy = matches.reduce((s, m) => s + m.dy, 0) / matches.length;
        flowConf = round(clamp((matches.length / Math.min(10, totalTried)) * 0.5, 0, 0.5), 3);
        for (const m of matches) survivors.push(m.pt);
      }

      const candidateX = clamp(activeBox.boxX + dx, 0, Math.max(0, procW - activeBox.boxW));
      const candidateY = clamp(activeBox.boxY + dy, 0, Math.max(0, procH - activeBox.boxH));
      const currFine = extractTemplate(currPyr[0]!, candidateX, candidateY, activeBox.boxW, activeBox.boxH, FINE_TEMPLATE_SIZE);
      const nccInit = templateNCC(currFine, initFine);
      const nccRecent = templateNCC(currFine, recentFine);
      const refAppConf = round(clamp(Math.max(nccInit, nccRecent), 0, 1), 3);
      const stepAppConf = round(clamp(templateNCC(currFine, prevFine), 0, 1), 3);

      const stationaryMismatch = refAppConf < APPEARANCE_LOST_THRESHOLD && Math.hypot(dx, dy) < 0.35;
      lowAppStaticStreak = stationaryMismatch ? lowAppStaticStreak + 1 : 0;

      // Distinguish gradual real-world human pose/head turns (strong optical flow + high frame-to-frame continuity)
      // from abrupt occlusions or target exit (collapsed flow, abrupt frame-to-frame appearance drop, or static mismatch).
      const abruptDiscontinuity = refAppConf < 0.3 && stepAppConf < 0.55;
      const weakFlowMismatch = refAppConf < APPEARANCE_LOST_THRESHOLD && flowConf < 0.6;
      const stuckOnBackground = lowAppStaticStreak >= 2;
      if (flowConf < 0.25 || abruptDiscontinuity || weakFlowMismatch || stuckOnBackground) {
        // Before marking lost, check if the target moved quickly within the frame and is immediately re-acquirable.
        const recovered = searchTargetByAppearance(
          currPyr[0]!,
          activeBox.boxW,
          activeBox.boxH,
          initCoarse,
          recentCoarse,
          initFine,
          recentFine,
        );
        if (recovered && recovered.score >= REACQUIRE_THRESHOLD) {
          activeBox = { ...activeBox, boxX: recovered.x, boxY: recovered.y };
          features = detectShiTomasiFeatures(currPyr[0]!, activeBox.boxX, activeBox.boxY, activeBox.boxW, activeBox.boxH);
          prevFine = extractTemplate(currPyr[0]!, activeBox.boxX, activeBox.boxY, activeBox.boxW, activeBox.boxH, FINE_TEMPLATE_SIZE);
          lowAppStaticStreak = 0;
          const recScore = round(clamp(recovered.score, 0, 1), 3);
          const { cx, cy } = sourceCenterOf(activeBox);
          centersX.push(cx);
          centersY.push(cy);
          flowConfidences.push(flowConf);
          appearanceConfidences.push(recScore);
          confidences.push(round(Math.max(0.35, recScore * 0.8), 3));
          prevPyr = currPyr;
          return;
        }
        isLost = true;
        lostStartIdx = idx;
        features = [];
        centersX.push(centersX[centersX.length - 1]!);
        centersY.push(centersY[centersY.length - 1]!);
        flowConfidences.push(flowConf);
        appearanceConfidences.push(refAppConf);
        confidences.push(0);
        prevPyr = currPyr;
        return;
      }

      activeBox = { ...activeBox, boxX: candidateX, boxY: candidateY };
      const effectiveAppConf = round(clamp(Math.max(refAppConf, flowConf >= 0.6 ? stepAppConf * 0.9 : 0), 0, 1), 3);
      const combinedConf = round(clamp(flowConf * 0.65 + effectiveAppConf * 0.35, 0, 1), 3);
      const { cx, cy } = sourceCenterOf(activeBox);
      centersX.push(cx);
      centersY.push(cy);
      flowConfidences.push(flowConf);
      appearanceConfidences.push(effectiveAppConf);
      confidences.push(combinedConf);
      prevFine = currFine;

      // Adapt recent appearance template gently on healthy continuous frames so real human nods/turns stay locked.
      if (flowConf >= 0.55 && (refAppConf >= 0.62 || stepAppConf >= 0.72)) {
        recentFine = blendTemplate(recentFine, currFine, 0.14);
        const currCoarse = extractTemplate(currPyr[0]!, activeBox.boxX, activeBox.boxY, activeBox.boxW, activeBox.boxH, COARSE_TEMPLATE_SIZE);
        recentCoarse = blendTemplate(recentCoarse, currCoarse, 0.14);
      }

      // Re-seed features inside the updated box ONLY when appearance/continuity confirms we are still on the target.
      if (survivors.length < 10 && effectiveAppConf >= APPEARANCE_RESEED_THRESHOLD) {
        features = detectShiTomasiFeatures(currPyr[0]!, activeBox.boxX, activeBox.boxY, activeBox.boxW, activeBox.boxH);
      } else {
        features = survivors;
      }
      prevPyr = currPyr;
    },
    signal,
  );
  if (processedFrameCount < 2) throw new Error("Video segment must have at least 2 frames to track.");

  const nominalSampleCount = Math.max(1, Math.round(((endSeconds - startSeconds) * spec.num) / spec.den));
  const expectedSampleCount = Math.max(
    hasMoreFrames ? processedFrameCount + 1 : processedFrameCount,
    nominalSampleCount,
  );
  const reportedSourceFrames = sourceFrameCount !== undefined ? sourceFrameCount : expectedSampleCount;
  const truncated = hasMoreFrames || (processedFrameCount >= frameLimit && expectedSampleCount > processedFrameCount);
  const coverageRatio = round(
    truncated
      ? Math.min(processedFrameCount / Math.max(processedFrameCount + 1, expectedSampleCount), 0.999999)
      : Math.min(1, processedFrameCount / expectedSampleCount),
    6,
  );
  const coveredDurationSeconds = round(processedFrameCount * frameDuration, 3);

  // In "exact" anchorMode (default), segment smoothing at anchor frames and large position cuts so manual
  // anchors and abrupt cuts are never smeared away from the true subject position.
  const segmentBoundaries: number[] = [];
  const pinnedForRdp: number[] = [];
  if (anchorMode === "exact") {
    const jumpThreshold = Math.max(48, sourceWidth * 0.15);
    const boundarySet = new Set<number>(anchorFrameIndices);
    for (let i = 1; i < centersX.length; i += 1) {
      if (Math.hypot(centersX[i]! - centersX[i - 1]!, centersY[i]! - centersY[i - 1]!) >= jumpThreshold) {
        boundarySet.add(i);
      }
    }
    segmentBoundaries.push(...boundarySet);
    // Prioritize exact anchor frames first, then immediately preceding frames on abrupt jumps so cuts stay crisp.
    for (const idx of [...boundarySet].sort((a, b) => a - b)) {
      pinnedForRdp.push(idx);
    }
    for (const idx of [...boundarySet].sort((a, b) => a - b)) {
      if (idx > 0 && Math.hypot(centersX[idx]! - centersX[idx - 1]!, centersY[idx]! - centersY[idx - 1]!) > 12) {
        pinnedForRdp.push(idx - 1);
      }
    }
  }

  const smoothX = smoothSegmented(centersX, smoothing, segmentBoundaries);
  const smoothY = smoothSegmented(centersY, smoothing, segmentBoundaries);
  const fullTrack: TrackSubjectKeyframe[] = smoothX.map((cx, idx) => ({
    atSeconds: round(startSeconds + idx * frameDuration, 6),
    centerX: round(clamp(cx, 0, sourceWidth), 1),
    centerY: round(clamp(smoothY[idx]!, 0, sourceHeight), 1),
    confidence: confidences[idx]!,
    flowConfidence: flowConfidences[idx]!,
    appearanceConfidence: appearanceConfidences[idx]!,
  }));

  const effectiveMaxKeyframes = clamp(Math.trunc(maxKeyframes), 2, 32);
  const keyframes = selectKeyframesRDP(fullTrack, effectiveMaxKeyframes, pinnedForRdp);
  // Check whether the requested maxKeyframes budget forced any supplied anchorTargets (or sharp cut anchors) to be omitted,
  // even when cropWidth/cropHeight were not provided so framingRisk is absent.
  let anchorBudgetWarning: TrackSubjectAnchorBudgetWarning | undefined;
  if (anchorFrameIndices.length > 0) {
    const interiorAnchors = [...new Set(anchorFrameIndices.filter((idx) => idx > 0 && idx < fullTrack.length - 1))];
    const keptTimestamps = new Set(keyframes.map((kf) => kf.atSeconds));
    const omittedAnchorCount = interiorAnchors.filter((idx) => !keptTimestamps.has(fullTrack[idx]!.atSeconds)).length;
    const requiredSet = new Set<number>([0, fullTrack.length - 1, ...interiorAnchors]);
    for (const idx of interiorAnchors) {
      if (idx > 0 && Math.hypot(centersX[idx]! - centersX[idx - 1]!, centersY[idx]! - centersY[idx - 1]!) > 12) {
        requiredSet.add(idx - 1);
      }
    }
    if (omittedAnchorCount > 0 || requiredSet.size > effectiveMaxKeyframes) {
      anchorBudgetWarning = {
        requiredKeyframes: requiredSet.size,
        maxKeyframes: effectiveMaxKeyframes,
        omittedAnchorCount,
      };
    }
  }
  const lostRanges: Array<{ startSeconds: number; endSeconds: number }> = [];
  let lostRangeStart: number | undefined;
  for (let i = 0; i < confidences.length; i += 1) {
    const low = confidences[i]! < 0.25;
    if (low && lostRangeStart === undefined) {
      lostRangeStart = round(startSeconds + i * frameDuration, 3);
    } else if (!low && lostRangeStart !== undefined) {
      lostRanges.push({ startSeconds: lostRangeStart, endSeconds: round(startSeconds + (i - 1) * frameDuration, 3) });
      lostRangeStart = undefined;
    }
  }
  if (lostRangeStart !== undefined) {
    lostRanges.push({ startSeconds: lostRangeStart, endSeconds: round(startSeconds + (confidences.length - 1) * frameDuration, 3) });
  }

  let cropKeyframes: TrackSubjectCropKeyframe[] | undefined;
  let framingRisk: TrackSubjectFramingRisk | undefined;
  if (cropWidth !== undefined && cropHeight !== undefined) {
    const maxCropX = Math.max(0, sourceWidth - cropWidth);
    const maxCropY = Math.max(0, sourceHeight - cropHeight);
    cropKeyframes = keyframes.map((kf) => ({
      atSeconds: kf.atSeconds,
      x: Math.round(clamp(kf.centerX - cropWidth * 0.5, 0, maxCropX)),
      y: Math.round(clamp(kf.centerY - cropHeight * 0.5, 0, maxCropY)),
    }));
    // Audit the final simplified crop trajectory against every raw tracked frame so smoothing/RDP drift never silently drops the subject.
    let outOfBoundsFrames = 0;
    let maxDeviationPx = 0;
    for (let i = 0; i < centersX.length; i += 1) {
      const t = startSeconds + i * frameDuration;
      const crop = interpolateCropAt(cropKeyframes, t);
      const rawX = centersX[i]!;
      const rawY = centersY[i]!;
      const cropCenterX = crop.x + cropWidth * 0.5;
      const cropCenterY = crop.y + cropHeight * 0.5;
      const dev = Math.hypot(rawX - cropCenterX, rawY - cropCenterY);
      if (dev > maxDeviationPx) maxDeviationPx = dev;
      if (rawX < crop.x || rawX > crop.x + cropWidth || rawY < crop.y || rawY > crop.y + cropHeight) {
        outOfBoundsFrames += 1;
      }
    }
    framingRisk = {
      hasRisk: outOfBoundsFrames > 0,
      outOfBoundsFrames,
      maxDeviationPx: round(maxDeviationPx, 1),
    };
  }

  const averageConfidence = round(confidences.reduce((sum, c) => sum + c, 0) / confidences.length, 3);
  const averageFlowConfidence = round(flowConfidences.reduce((sum, c) => sum + c, 0) / flowConfidences.length, 3);
  const averageAppearanceConfidence = round(appearanceConfidences.reduce((sum, c) => sum + c, 0) / appearanceConfidences.length, 3);
  const requiresReview = truncated
    || coverageRatio < 0.95
    || lostRanges.length > 0
    || Boolean(framingRisk?.hasRisk)
    || Boolean(anchorBudgetWarning)
    || averageConfidence < 0.55
    || averageAppearanceConfidence < 0.5;

  return {
    method: "optical-flow",
    sourceWidth,
    sourceHeight,
    fps: spec.display,
    frameCount: processedFrameCount,
    sourceFrameCount: reportedSourceFrames,
    expectedSampleCount,
    processedFrameCount,
    coveredDurationSeconds,
    coverageRatio,
    truncated,
    keyframes,
    ...(cropKeyframes ? { cropKeyframes } : {}),
    ...(framingRisk ? { framingRisk } : {}),
    ...(anchorBudgetWarning ? { anchorBudgetWarning } : {}),
    confidence: confidences,
    flowConfidence: flowConfidences,
    appearanceConfidence: appearanceConfidences,
    averageConfidence,
    averageFlowConfidence,
    averageAppearanceConfidence,
    lostRanges,
    reacquiredAtSeconds,
    requiresReview,
  };
}
