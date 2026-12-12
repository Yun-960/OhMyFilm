import { ALL_FORMATS, FilePathSource, Input } from "mediabunny";

const ALLOWED_CONTAINERS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,wav,ogg,aac,flac,avi,mpegts";
export const FILM_MAX_SOURCE_BYTES = 1024 * 1024 * 1024;

export function filmMediaInput(file: string): string[] {
  return ["-protocol_whitelist", "file", "-format_whitelist", ALLOWED_CONTAINERS, "-i", file];
}

export async function readFilmVideoInfo(file: string): Promise<{ duration: number; hasAudio: boolean }> {
  const input = new Input({ source: new FilePathSource(file), formats: ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error("Missing video track");
    const duration = await video.computeDuration() - await video.getFirstTimestamp();
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("Missing video duration");
    return { duration, hasAudio: Boolean(await input.getPrimaryAudioTrack()) };
  } finally {
    input.dispose();
  }
}
