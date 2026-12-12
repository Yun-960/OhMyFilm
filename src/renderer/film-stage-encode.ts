import { VIDEO_MAX_DURATION_SECONDS } from "../shared/contracts.js";

export const STAGE_CLIP_WIDTH = 1280;
export const STAGE_CLIP_HEIGHT = 720;
const FRAME_RATE = 24;

/** Encodes a local previsualization with fixed frame timing, independent of playback speed. */
export async function encodeFilmStageClip(canvas: HTMLCanvasElement, duration: number, render: (fraction: number) => void, signal: AbortSignal): Promise<Blob> {
  const { BufferTarget, CanvasSource, Mp4OutputFormat, Output, QUALITY_MEDIUM, WebMOutputFormat, canEncodeVideo } = await import("mediabunny");
  signal.throwIfAborted();
  if (!Number.isFinite(duration) || duration < 1 || duration > VIDEO_MAX_DURATION_SECONDS) throw new Error(`The shot must be between 1 and ${VIDEO_MAX_DURATION_SECONDS} seconds.`);
  const dimensions = { width: STAGE_CLIP_WIDTH, height: STAGE_CLIP_HEIGHT, frameRate: FRAME_RATE, quality: QUALITY_MEDIUM };
  const codec = await canEncodeVideo("avc", dimensions) ? "avc" : await canEncodeVideo("vp9", dimensions) ? "vp9" : undefined;
  signal.throwIfAborted();
  if (!codec) throw new Error("This desktop cannot encode a whitebox clip with its available video codecs.");
  const source = new CanvasSource(canvas, { codec, quality: QUALITY_MEDIUM });
  const output = new Output({ format: codec === "avc" ? new Mp4OutputFormat() : new WebMOutputFormat(), target: new BufferTarget() });
  output.addVideoTrack(source, { frameRate: FRAME_RATE });
  const cancel = () => { void output.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    await output.start();
    const frames = Math.ceil(duration * FRAME_RATE);
    for (let frame = 0; frame < frames; frame++) {
      signal.throwIfAborted();
      const timestamp = frame / FRAME_RATE;
      render(frame / (frames - 1));
      await source.add(timestamp, Math.min(1 / FRAME_RATE, duration - timestamp));
    }
    source.close();
    await output.finalize();
    signal.throwIfAborted();
    const bytes = output.target.buffer;
    if (!bytes?.byteLength) throw new Error("The rendered whitebox clip is empty.");
    return new Blob([bytes], { type: codec === "avc" ? "video/mp4" : "video/webm" });
  } catch (cause) {
    await output.cancel().catch(() => {});
    signal.throwIfAborted();
    throw cause;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
