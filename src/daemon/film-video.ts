import { ALL_FORMATS, EncodedPacketSink, FilePathSource, Input } from "mediabunny";

const ALLOWED_CONTAINERS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,wav,ogg,aac,flac,avi,mpegts";
export const FILM_MAX_SOURCE_BYTES = 1024 * 1024 * 1024;

export function filmMediaInput(file: string): string[] {
  return ["-protocol_whitelist", "file", "-format_whitelist", ALLOWED_CONTAINERS, "-i", file];
}

export interface MediaTimeline {
  /** Earliest non-negative stream start in the container (seconds). */
  containerStartSeconds: number;
  videoStartSeconds: number;
  videoEndSeconds: number;
  videoDurationSeconds: number;
  audioStartSeconds?: number;
  audioEndSeconds?: number;
  audioDurationSeconds?: number;
  /** Shared presentation end timestamp across video and audio streams (`max(videoEnd, audioEnd)`). */
  presentationEndSeconds: number;
  /** Shared presentation span (`presentationEndSeconds - containerStartSeconds`). */
  presentationDurationSeconds: number;
}

export async function readFilmVideoInfo(file: string, signal?: AbortSignal): Promise<{
  duration: number;
  videoStartSeconds: number;
  videoEndSeconds: number;
  audioDuration?: number;
  audioStartSeconds?: number;
  audioEndSeconds?: number;
  timeline: MediaTimeline;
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
    const [videoEndSeconds, videoStartSeconds] = await Promise.all([
      video.computeDuration(),
      video.getFirstTimestamp(),
    ]);
    const duration = videoEndSeconds - videoStartSeconds;
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("Missing video duration");
    const [width, height, audio, metrics, packetStats] = await Promise.all([
      video.getDisplayWidth(),
      video.getDisplayHeight(),
      input.getPrimaryAudioTrack(),
      // Scan the entire packet timeline (default is only 256 packets) so late-clip VFR switches are never misclassified as CFR.
      video.computeFrameRateMetrics({ targetPacketCount: Infinity }).catch(() => undefined),
      video.computePacketStats(Infinity).catch(() => undefined),
    ]);
    let audioStartSeconds: number | undefined;
    let audioEndSeconds: number | undefined;
    let audioDuration: number | undefined;
    if (audio) {
      const audioBounds = await Promise.all([audio.computeDuration(), audio.getFirstTimestamp()])
        .catch(() => undefined);
      if (audioBounds) {
        const [aEnd, aStart] = audioBounds;
        const aDur = aEnd - aStart;
        if (Number.isFinite(aStart) && Number.isFinite(aEnd) && Number.isFinite(aDur) && aDur > 0) {
          audioStartSeconds = aStart;
          audioEndSeconds = aEnd;
          audioDuration = aDur;
        }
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
    const containerStartSeconds = Math.max(
      0,
      audioStartSeconds !== undefined ? Math.min(videoStartSeconds, audioStartSeconds) : videoStartSeconds,
    );
    const presentationEndSeconds = audioEndSeconds !== undefined
      ? Math.max(videoEndSeconds, audioEndSeconds)
      : videoEndSeconds;
    const timeline: MediaTimeline = {
      containerStartSeconds,
      videoStartSeconds,
      videoEndSeconds,
      videoDurationSeconds: duration,
      ...(audioStartSeconds !== undefined ? { audioStartSeconds } : {}),
      ...(audioEndSeconds !== undefined ? { audioEndSeconds } : {}),
      ...(audioDuration !== undefined ? { audioDurationSeconds: audioDuration } : {}),
      presentationEndSeconds,
      presentationDurationSeconds: Math.max(duration, presentationEndSeconds - containerStartSeconds),
    };
    return {
      duration,
      videoStartSeconds,
      videoEndSeconds,
      ...(audioDuration !== undefined ? { audioDuration } : {}),
      ...(audioStartSeconds !== undefined ? { audioStartSeconds } : {}),
      ...(audioEndSeconds !== undefined ? { audioEndSeconds } : {}),
      timeline,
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

/** Counts raw source video packets whose presentation timestamp falls inside [startSeconds, endSeconds). */
export async function countFilmVideoPacketsInRange(
  file: string,
  startSeconds: number,
  endSeconds: number,
  signal?: AbortSignal,
): Promise<number | undefined> {
  signal?.throwIfAborted();
  const input = new Input({ source: new FilePathSource(file), formats: ALL_FORMATS });
  const abort = () => input.dispose();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) return undefined;
    const sink = new EncodedPacketSink(video);
    let count = 0;
    for await (const packet of sink.packets(undefined, undefined, { metadataOnly: true })) {
      signal?.throwIfAborted();
      if (packet.timestamp >= startSeconds - 1e-4 && packet.timestamp < endSeconds - 1e-4) {
        count += 1;
      }
    }
    return count;
  } catch {
    signal?.throwIfAborted();
    return undefined;
  } finally {
    signal?.removeEventListener("abort", abort);
    input.dispose();
  }
}

export async function readFilmAudioTimeline(
  file: string,
  signal?: AbortSignal,
): Promise<{ startSeconds: number; endSeconds: number; durationSeconds: number } | undefined> {
  signal?.throwIfAborted();
  const input = new Input({ source: new FilePathSource(file), formats: ALL_FORMATS });
  const abort = () => input.dispose();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const audio = await input.getPrimaryAudioTrack();
    if (!audio) return undefined;
    const [endSeconds, startSeconds] = await Promise.all([audio.computeDuration(), audio.getFirstTimestamp()]);
    signal?.throwIfAborted();
    const durationSeconds = endSeconds - startSeconds;
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      return undefined;
    }
    return { startSeconds, endSeconds, durationSeconds };
  } catch {
    return undefined;
  } finally {
    signal?.removeEventListener("abort", abort);
    input.dispose();
  }
}

export async function readFilmAudioDuration(file: string, signal?: AbortSignal): Promise<number | undefined> {
  return (await readFilmAudioTimeline(file, signal))?.durationSeconds;
}
