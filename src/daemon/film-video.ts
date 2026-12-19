import { ALL_FORMATS, FilePathSource, Input } from "mediabunny";

const ALLOWED_CONTAINERS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,wav,ogg,aac,flac,avi,mpegts";
export const FILM_MAX_SOURCE_BYTES = 1024 * 1024 * 1024;

export function filmMediaInput(file: string): string[] {
  return ["-protocol_whitelist", "file", "-format_whitelist", ALLOWED_CONTAINERS, "-i", file];
}

export async function readFilmVideoInfo(file: string, signal?: AbortSignal): Promise<{
  duration: number;
  audioDuration?: number;
  hasAudio: boolean;
  width: number;
  height: number;
  fps?: number;
  exactFps?: number;
  frameCount?: number;
  frameRateIsConstant?: boolean;
}> {
  signal?.throwIfAborted();
  const input = new Input({ source: new FilePathSource(file), formats: ALL_FORMATS });
  const abort = () => input.dispose();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error("Missing video track");
    const duration = await video.computeDuration() - await video.getFirstTimestamp();
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("Missing video duration");
    const [width, height, audio, metrics, packetStats] = await Promise.all([
      video.getDisplayWidth(),
      video.getDisplayHeight(),
      input.getPrimaryAudioTrack(),
      // Scan the entire packet timeline (default is only 256 packets) so late-clip VFR switches are never misclassified as CFR.
      video.computeFrameRateMetrics({ targetPacketCount: Infinity }).catch(() => undefined),
      video.computePacketStats(Infinity).catch(() => undefined),
    ]);
    let audioDuration: number | undefined;
    if (audio) {
      const computedAudio = await Promise.all([audio.computeDuration(), audio.getFirstTimestamp()])
        .then(([end, start]) => end - start)
        .catch(() => undefined);
      if (typeof computedAudio === "number" && Number.isFinite(computedAudio) && computedAudio > 0) {
        audioDuration = computedAudio;
      }
    }
    signal?.throwIfAborted();
    const rawFps = metrics?.bestGuessFrameRate;
    const exactFps = typeof rawFps === "number" && Number.isFinite(rawFps) && rawFps >= 1 && rawFps <= 240
      ? rawFps
      : undefined;
    const fps = exactFps !== undefined ? Math.round(exactFps * 1000) / 1000 : undefined;
    const frameCount = packetStats && Number.isSafeInteger(packetStats.packetCount) && packetStats.packetCount > 0
      ? packetStats.packetCount
      : undefined;
    let frameRateIsConstant = typeof metrics?.frameRateIsConstant === "boolean"
      ? metrics.frameRateIsConstant
      : undefined;
    // Cross-check total packet count against nominal fps * duration: a material discrepancy proves variable frame rate.
    if (
      frameCount !== undefined
      && exactFps !== undefined
      && Math.abs(frameCount / exactFps - duration) > Math.max(0.15, 2.5 / exactFps)
    ) {
      frameRateIsConstant = false;
    }
    return {
      duration,
      ...(audioDuration !== undefined ? { audioDuration } : {}),
      hasAudio: Boolean(audio),
      width,
      height,
      ...(fps !== undefined ? { fps } : {}),
      ...(exactFps !== undefined ? { exactFps } : {}),
      ...(frameCount !== undefined ? { frameCount } : {}),
      ...(frameRateIsConstant !== undefined ? { frameRateIsConstant } : {}),
    };
  } catch (cause) {
    signal?.throwIfAborted();
    throw cause;
  } finally {
    signal?.removeEventListener("abort", abort);
    input.dispose();
  }
}

export async function readFilmAudioDuration(file: string, signal?: AbortSignal): Promise<number | undefined> {
  signal?.throwIfAborted();
  const input = new Input({ source: new FilePathSource(file), formats: ALL_FORMATS });
  const abort = () => input.dispose();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const audio = await input.getPrimaryAudioTrack();
    if (!audio) return undefined;
    const duration = await audio.computeDuration() - await audio.getFirstTimestamp();
    signal?.throwIfAborted();
    return Number.isFinite(duration) && duration > 0 ? duration : undefined;
  } catch {
    return undefined;
  } finally {
    signal?.removeEventListener("abort", abort);
    input.dispose();
  }
}
