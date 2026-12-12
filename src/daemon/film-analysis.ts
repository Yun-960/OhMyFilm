import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { FILM_ANALYSIS_MAX_SECONDS } from "../shared/film.js";
import { filmMediaInput, readFilmVideoInfo } from "./film-video.js";
import { ffmpegExecutable } from "./media-tools.js";

const exec = promisify(execFile);
const SAMPLE_RATE = 12;
const MIN_SHOT_SECONDS = 0.5;

export class FilmAnalysisError extends Error {
  constructor(message: string, readonly statusCode = 400) { super(message); }
}

interface ClipRange {
  start: number;
  end: number;
}

export async function detectFilmShots(file: string, maxShots: number, signal: AbortSignal): Promise<ClipRange[]> {
  signal.throwIfAborted();
  const { duration } = await readFilmVideoInfo(file).catch(() => {
    throw new FilmAnalysisError("The reference video could not be read.");
  });
  if (duration > FILM_ANALYSIS_MAX_SECONDS) {
    throw new FilmAnalysisError(`Choose a reference video up to ${FILM_ANALYSIS_MAX_SECONDS} seconds long.`, 413);
  }
  if (duration < 0.04) throw new FilmAnalysisError("The reference video has no playable footage.");
  signal.throwIfAborted();
  const { stdout } = await exec(ffmpegExecutable(), [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-threads", "2", "-filter_threads", "2",
    "-max_pixels", "33177600", "-t", String(FILM_ANALYSIS_MAX_SECONDS), ...filmMediaInput(file),
    "-map", "0:V:0", "-an", "-sn", "-dn",
    "-vf", `setpts=PTS-STARTPTS,fps=${SAMPLE_RATE}:start_time=0,scale=320:180:force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p,scdet=threshold=10:sc_pass=1,metadata=mode=print:file=-`,
    "-frames:v", String(FILM_ANALYSIS_MAX_SECONDS * SAMPLE_RATE), "-f", "null", "-",
  ], { signal, windowsHide: true, maxBuffer: 256 * 1024 }).catch(() => {
    signal.throwIfAborted();
    throw new FilmAnalysisError("The reference video could not be analyzed.");
  });
  signal.throwIfAborted();

  // Keep the strongest cuts when several compete for the same short interval or shot limit.
  const cuts = Array.from(stdout.matchAll(/lavfi\.scd\.score=([\d.]+)\r?\nlavfi\.scd\.time=([\d.]+)/g), (match) => ({
    score: Number(match[1]),
    time: Number(match[2]),
  })).sort((left, right) => right.score - left.score || left.time - right.time);
  const boundaries = [0, duration];
  for (const cut of cuts) {
    if (boundaries.length > maxShots) break;
    if (cut.time > 0 && cut.time < duration && boundaries.every((time) => Math.abs(time - cut.time) >= MIN_SHOT_SECONDS)) {
      boundaries.push(cut.time);
    }
  }
  boundaries.sort((left, right) => left - right);
  return boundaries.slice(1).map((end, index) => ({ start: boundaries[index]!, end }));
}
