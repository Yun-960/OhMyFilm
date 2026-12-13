import { ALL_FORMATS, FilePathSource, Input } from "mediabunny";

const ALLOWED_CONTAINERS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,wav,ogg,aac,flac,avi,mpegts";
export const FILM_MAX_SOURCE_BYTES = 1024 * 1024 * 1024;

export function filmMediaInput(file: string): string[] {
  return ["-protocol_whitelist", "file", "-format_whitelist", ALLOWED_CONTAINERS, "-i", file];
}

export async function readFilmVideoInfo(file: string, signal?: AbortSignal): Promise<{
  duration: number;
  hasAudio: boolean;
  width: number;
  height: number;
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
    const [width, height, audio] = await Promise.all([video.getDisplayWidth(), video.getDisplayHeight(), input.getPrimaryAudioTrack()]);
    signal?.throwIfAborted();
    return { duration, hasAudio: Boolean(audio), width, height };
  } catch (cause) {
    signal?.throwIfAborted();
    throw cause;
  } finally {
    signal?.removeEventListener("abort", abort);
    input.dispose();
  }
}
