import { spawn } from "node:child_process";
import { toFrameRateSpec } from "./film-export.js";
import { filmMediaInput } from "./film-video.js";
import { ffmpegExecutable } from "./media-tools.js";

const MAX_TRACK_WIDTH = 320;
const MAX_TRACK_HEIGHT = 240;
const MAX_TRACK_FRAMES = 1800;
const MAX_FEATURES = 36;
const LK_WINDOW_RADIUS = 3;
const LK_ITERATIONS = 8;
const FB_MAX_ERROR_PX = 1.8;

export interface TrackSubjectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TrackSubjectOptions {
  file: string;
  sourceWidth: number;
  sourceHeight: number;
  durationSeconds: number;
  fps: number;
  target: TrackSubjectBox;
  startSeconds?: number;
  endSeconds?: number;
  smoothing?: number;
  maxKeyframes?: number;
  cropWidth?: number;
  cropHeight?: number;
  signal?: AbortSignal;
}

export interface TrackSubjectKeyframe {
  atSeconds: number;
  centerX: number;
  centerY: number;
  confidence: number;
}

export interface TrackSubjectCropKeyframe {
  atSeconds: number;
  x: number;
  y: number;
}

export interface TrackSubjectResult {
  method: "optical-flow";
  sourceWidth: number;
  sourceHeight: number;
  fps: number;
  frameCount: number;
  keyframes: TrackSubjectKeyframe[];
  cropKeyframes?: TrackSubjectCropKeyframe[];
  confidence: number[];
  averageConfidence: number;
  lostRanges: Array<{ startSeconds: number; endSeconds: number }>;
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

function round(value: number, places = 3): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function decodeGrayscaleFrames(
  file: string,
  procW: number,
  procH: number,
  startSeconds: number,
  durationSeconds: number,
  fpsExpr: string,
  maxFrames: number,
  signal?: AbortSignal,
): Promise<Uint8Array[]> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const args = [
      "-nostdin", "-hide_banner", "-loglevel", "error",
      ...(startSeconds > 0 ? ["-ss", startSeconds.toFixed(6)] : []),
      ...filmMediaInput(file),
      "-map", "0:v:0",
      "-vf", `scale=${procW}:${procH}:flags=bilinear,setpts=PTS-STARTPTS,fps=${fpsExpr},format=gray`,
      "-frames:v", String(maxFrames),
      "-t", durationSeconds.toFixed(6),
      "-f", "rawvideo",
      "pipe:1",
    ];
    const frameBytes = procW * procH;
    const maxTotalBytes = frameBytes * maxFrames + frameBytes;
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let stderr = "";
    let failed: Error | undefined;
    const child = spawn(ffmpegExecutable(), args, {
      signal,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk: Buffer) => {
      if (totalBytes + chunk.length > maxTotalBytes) return;
      chunks.push(chunk);
      totalBytes += chunk.length;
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
      const all = Buffer.concat(chunks);
      const count = Math.floor(all.length / frameBytes);
      const frames: Uint8Array[] = [];
      for (let i = 0; i < count; i += 1) {
        const start = i * frameBytes;
        frames.push(new Uint8Array(all.buffer, all.byteOffset + start, frameBytes));
      }
      resolve(frames);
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

function selectKeyframesRDP(
  points: ReadonlyArray<TrackSubjectKeyframe>,
  maxKeyframes: number,
): TrackSubjectKeyframe[] {
  if (points.length <= maxKeyframes) return [...points];
  const kept = new Set<number>([0, points.length - 1]);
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

/** Tracks a user-specified subject bounding box across video frames using Pyramidal Lucas-Kanade optical flow. */
export async function trackFilmSubject(options: TrackSubjectOptions): Promise<TrackSubjectResult> {
  const {
    file,
    sourceWidth,
    sourceHeight,
    durationSeconds,
    fps,
    target,
    smoothing = 0.65,
    maxKeyframes = 24,
    cropWidth,
    cropHeight,
    signal,
  } = options;
  const startSeconds = Math.max(0, options.startSeconds ?? 0);
  const endSeconds = Math.min(durationSeconds, options.endSeconds ?? durationSeconds);
  if (endSeconds <= startSeconds) throw new Error("Tracking time range must be non-empty.");
  const spec = toFrameRateSpec(fps);
  const scale = Math.min(1, MAX_TRACK_WIDTH / sourceWidth, MAX_TRACK_HEIGHT / sourceHeight);
  const procW = Math.max(32, Math.floor((sourceWidth * scale) / 2) * 2);
  const procH = Math.max(32, Math.floor((sourceHeight * scale) / 2) * 2);
  const scaleX = procW / sourceWidth;
  const scaleY = procH / sourceHeight;

  const frames = await decodeGrayscaleFrames(
    file,
    procW,
    procH,
    startSeconds,
    endSeconds - startSeconds,
    spec.ffmpegExpr,
    MAX_TRACK_FRAMES,
    signal,
  );
  if (frames.length < 2) throw new Error("Video segment must have at least 2 frames to track.");

  let boxX = target.x * scaleX;
  let boxY = target.y * scaleY;
  const boxW = Math.max(8, target.width * scaleX);
  const boxH = Math.max(8, target.height * scaleY);

  let prevPyr = buildPyramid(frames[0]!, procW, procH);
  let features = detectShiTomasiFeatures(prevPyr[0]!, boxX, boxY, boxW, boxH);

  const centersX: number[] = [(boxX + boxW * 0.5) / scaleX];
  const centersY: number[] = [(boxY + boxH * 0.5) / scaleY];
  const confidences: number[] = [1];

  for (let i = 1; i < frames.length; i += 1) {
    signal?.throwIfAborted();
    const currPyr = buildPyramid(frames[i]!, procW, procH);
    const matches: Array<{ pt: Point2D; dx: number; dy: number; fbErr: number }> = [];
    const totalTried = Math.max(1, features.length);
    for (const pt of features) {
      const fwd = trackPointLK(prevPyr, currPyr, pt);
      if (!fwd) continue;
      const bwd = trackPointLK(currPyr, prevPyr, fwd);
      if (!bwd) continue;
      const fbErr = Math.hypot(bwd.x - pt.x, bwd.y - pt.y);
      if (fbErr > FB_MAX_ERROR_PX) continue;
      matches.push({ pt: fwd, dx: fwd.x - pt.x, dy: fwd.y - pt.y, fbErr });
    }

    let dx = 0;
    let dy = 0;
    let confidence = 0;
    const survivors: Point2D[] = [];

    if (matches.length >= 3) {
      const medDx = median(matches.map((m) => m.dx));
      const medDy = median(matches.map((m) => m.dy));
      const residuals = matches.map((m) => Math.hypot(m.dx - medDx, m.dy - medDy));
      const mad = median(residuals);
      const threshold = Math.max(1.5, 2.5 * mad);
      const inliers = matches.filter((_, idx) => residuals[idx]! <= threshold);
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
        confidence = round(clamp(survivalRatio * 0.65 + fbScore * 0.35, 0, 1), 3);
      }
    } else if (matches.length > 0) {
      dx = matches.reduce((s, m) => s + m.dx, 0) / matches.length;
      dy = matches.reduce((s, m) => s + m.dy, 0) / matches.length;
      confidence = round(clamp((matches.length / Math.min(10, totalTried)) * 0.5, 0, 0.5), 3);
      for (const m of matches) survivors.push(m.pt);
    }

    boxX = clamp(boxX + dx, 0, Math.max(0, procW - boxW));
    boxY = clamp(boxY + dy, 0, Math.max(0, procH - boxH));
    centersX.push(clamp((boxX + boxW * 0.5) / scaleX, 0, sourceWidth));
    centersY.push(clamp((boxY + boxH * 0.5) / scaleY, 0, sourceHeight));
    confidences.push(confidence);

    // Re-seed features inside the updated target box whenever tracks thin out.
    if (survivors.length < 10) {
      features = detectShiTomasiFeatures(currPyr[0]!, boxX, boxY, boxW, boxH);
    } else {
      features = survivors;
    }
    prevPyr = currPyr;
  }

  const smoothX = smoothZeroPhase(centersX, smoothing);
  const smoothY = smoothZeroPhase(centersY, smoothing);
  const fullTrack: TrackSubjectKeyframe[] = smoothX.map((cx, idx) => ({
    atSeconds: round(startSeconds + (idx * spec.den) / spec.num, 6),
    centerX: round(clamp(cx, 0, sourceWidth), 1),
    centerY: round(clamp(smoothY[idx]!, 0, sourceHeight), 1),
    confidence: confidences[idx]!,
  }));

  const keyframes = selectKeyframesRDP(fullTrack, clamp(Math.trunc(maxKeyframes), 2, 32));
  const lostRanges: Array<{ startSeconds: number; endSeconds: number }> = [];
  let lostStart: number | undefined;
  for (let i = 0; i < confidences.length; i += 1) {
    const low = confidences[i]! < 0.25;
    if (low && lostStart === undefined) {
      lostStart = round(startSeconds + (i * spec.den) / spec.num, 3);
    } else if (!low && lostStart !== undefined) {
      lostRanges.push({ startSeconds: lostStart, endSeconds: round(startSeconds + ((i - 1) * spec.den) / spec.num, 3) });
      lostStart = undefined;
    }
  }
  if (lostStart !== undefined) {
    lostRanges.push({ startSeconds: lostStart, endSeconds: round(startSeconds + ((confidences.length - 1) * spec.den) / spec.num, 3) });
  }

  const averageConfidence = round(confidences.reduce((sum, c) => sum + c, 0) / confidences.length, 3);
  const requiresReview = lostRanges.length > 0 || averageConfidence < 0.55;

  let cropKeyframes: TrackSubjectCropKeyframe[] | undefined;
  if (cropWidth !== undefined && cropHeight !== undefined) {
    const maxCropX = Math.max(0, sourceWidth - cropWidth);
    const maxCropY = Math.max(0, sourceHeight - cropHeight);
    cropKeyframes = keyframes.map((kf) => ({
      atSeconds: kf.atSeconds,
      x: Math.round(clamp(kf.centerX - cropWidth * 0.5, 0, maxCropX)),
      y: Math.round(clamp(kf.centerY - cropHeight * 0.5, 0, maxCropY)),
    }));
  }

  return {
    method: "optical-flow",
    sourceWidth,
    sourceHeight,
    fps: spec.display,
    frameCount: frames.length,
    keyframes,
    ...(cropKeyframes ? { cropKeyframes } : {}),
    confidence: confidences,
    averageConfidence,
    lostRanges,
    requiresReview,
  };
}
