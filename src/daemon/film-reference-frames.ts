import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import type { FilmShot } from "../shared/film.js";
import { FILM_MAX_SOURCE_BYTES, filmMediaInput, readFilmVideoInfo } from "./film-video.js";
import { ffmpegExecutable, withMediaTask } from "./media-tools.js";
import { getWorkspaceMedia } from "./workspace.js";

const execute = promisify(execFile);

export async function sampleFilmReferenceFrames(workspace: string, shot: FilmShot, cancellation?: AbortSignal) {
  const selected = shot.candidates.find((take) => take.id === shot.selectedVideoId && take.kind === "video");
  if (!selected) throw new Error("Select a video take on this shot before sampling reference frames.");
  return withMediaTask(async () => {
    const deadline = AbortSignal.timeout(45_000);
    const signal = cancellation ? AbortSignal.any([cancellation, deadline]) : deadline;
    signal.throwIfAborted();
    const media = await getWorkspaceMedia(workspace, selected.path);
    if (media.mediaType !== "video") throw new Error("The selected take is not a video.");
    if ((await stat(media.absolutePath)).size > FILM_MAX_SOURCE_BYTES) throw new Error("The reference video exceeds 1 GiB.");
    const { duration, hasAudio } = await readFilmVideoInfo(media.absolutePath);
    const start = shot.trimStartSeconds ?? 0;
    const end = Math.min(shot.trimEndSeconds ?? duration, duration);
    if (start >= end) throw new Error("Adjust the shot trim to select a valid video interval.");
    // Sample inside the cut so the last seek does not cross an edit boundary.
    const fractions = end - start < 0.4 ? [0.5] : [0.1, 0.5, 0.9];
    const images = [];
    for (const fraction of fractions) {
      const seconds = Number((start + (end - start) * fraction).toFixed(3));
      let image: Buffer;
      try {
        const { stdout } = await execute(ffmpegExecutable(), ["-nostdin", "-hide_banner", "-loglevel", "error", "-max_alloc", "67108864",
          "-threads", "2", "-ss", String(seconds), ...filmMediaInput(media.absolutePath), "-map", "0:v:0", "-frames:v", "1", "-an",
          "-filter_threads", "1", "-vf", "scale=640:640:force_original_aspect_ratio=decrease", "-c:v", "mjpeg", "-q:v", "4", "-f", "image2pipe", "pipe:1"],
        { encoding: "buffer", maxBuffer: 2 * 1024 * 1024, windowsHide: true, signal });
        image = stdout;
      } catch {
        cancellation?.throwIfAborted();
        throw new Error(deadline.aborted ? "Reference frame extraction timed out." : "FFmpeg could not sample this video take.");
      }
      if (image.length) images.push({ seconds, data: image.toString("base64") });
    }
    if (!images.length) throw new Error("This interval has no readable frames. Adjust its trim and retry.");
    return { path: selected.path, start, end, hasAudio, images };
  });
}
