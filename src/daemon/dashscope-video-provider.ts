import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import sharp from "sharp";
import type { VideoModel } from "../shared/contracts.js";
import { defaultVideoSettings } from "../shared/custom-models.js";
import { dashscopeVideoWorkspaceUrl, isDashScopeVideoModel, isHappyWanVideoModel } from "../shared/dashscope-video.js";
import { MEDIA_TASK_FILE_MAX_BYTES, MediaTaskBusyError, type MediaTaskJournal } from "./media-task-journal.js";
import { VideoGenerationError, type GeneratedVideo, type VideoGenerationInput, type VideoReferenceAsset } from "./video-generation.js";

const MAX_REFERENCE_BYTES = 20_000_000;
const HAPPY_WAN_INLINE_MEDIA_BYTES = 48 * 1024 * 1024;
const MAX_WAIT_MS = 30 * 60_000;
const POLL_INTERVAL_MS = 15_000;

type TaskResult = { task_id?: string; task_status?: string; video_url?: string; code?: string };
type DashScopeResponse = { output?: TaskResult; code?: string };
type ReferenceType = "first_frame" | "last_frame" | "reference_image";

export class DashScopeVideoProvider {
  constructor(private readonly request: typeof fetch) {}

  async generate(source: { baseUrl: string; apiKey: string; authentication?: "api_key" | "none" }, model: VideoModel, input: VideoGenerationInput, signal?: AbortSignal, journal?: MediaTaskJournal): Promise<GeneratedVideo> {
    let baseUrl: string;
    try { baseUrl = dashscopeVideoWorkspaceUrl(source.baseUrl, model.id); }
    catch (cause) { throw new VideoGenerationError((cause as Error).message, 400); }
    if (source.authentication === "none" || !source.apiKey) throw new VideoGenerationError("Alibaba DashScope requires an API key", 503);
    if (!isDashScopeVideoModel(model.id)) throw new VideoGenerationError("Select a supported Wan 3.0 or HappyWan video model", 400);
    const nativeOptions = defaultVideoSettings("dashscope-video", model.id);
    const happyWan = isHappyWanVideoModel(model.id);
    const duration = input.duration ?? model.durations[0]!;
    const resolution = input.resolution ?? model.resolutions[0]!;
    const ratio = input.aspectRatio ?? model.aspectRatios[0]!;
    const mode = input.referenceMode ?? model.imageReferenceMode ?? "reference";
    const references = input.references ?? [];
    const maxReferences = Math.min(model.maxImageReferences, mode === "frame" ? 2 : nativeOptions.maxReferenceImages);
    if (!model.durations.includes(duration) || !nativeOptions.durations.includes(duration)
      || !model.resolutions.includes(resolution) || !nativeOptions.resolutions.includes(resolution)
      || !model.aspectRatios.includes(ratio) || !nativeOptions.aspectRatios.includes(ratio)) {
      throw new VideoGenerationError("The selected Alibaba video model does not support these video settings", 400);
    }
    if (!(model.referenceModes ?? [model.imageReferenceMode ?? "reference"]).includes(mode) || references.length > maxReferences) {
      throw new VideoGenerationError("The selected Alibaba video reference mode does not support this number of images", 400);
    }
    if (references.some((reference) => reference.type !== "image")) {
      throw new VideoGenerationError("This Alibaba video workflow accepts project images as references", 400);
    }
    const media = [];
    let inlineBytes = 0;
    for (const [index, reference] of references.entries()) {
      signal?.throwIfAborted();
      const type = mode === "reference" ? "reference_image" : index === 0 ? "first_frame" : "last_frame";
      const prepared = await prepareReference(reference, type);
      inlineBytes += prepared.url.length;
      if (happyWan && inlineBytes > HAPPY_WAN_INLINE_MEDIA_BYTES) throw new VideoGenerationError("The combined HappyWan image references are too large. Use fewer or smaller images.", 413);
      media.push(prepared);
    }
    const parameters = { duration, resolution: resolution.toUpperCase(), ratio, ...(input.generateAudio !== undefined ? { audio: input.generateAudio } : {}),
      ...(happyWan ? { reference_task_type: mode === "reference" && media.length ? "reference" : "auto" } : {}) };
    const headers = { authorization: `Bearer ${source.apiKey}` };
    const deadline = AbortSignal.timeout(MAX_WAIT_MS);
    const workSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try {
      const started = await journal?.begin({ baseUrl, model: model.id, prompt: input.prompt, parameters,
        account: createHash("sha256").update(source.apiKey).digest("hex"),
        media: media.map(({ type, digest }) => ({ type, digest })),
      });
      if (started?.state === "changed" || started?.state === "unconfirmed") {
        throw new VideoGenerationError("The earlier DashScope task could not be matched. Check its status in Alibaba Model Studio before starting a new generation.", 409);
      }
      if (started?.state === "done") {
        const result = started.outputs as { id?: string; url?: string } | undefined;
        if (!validTaskId(result?.id) || typeof result?.url !== "string") throw new VideoGenerationError("The saved DashScope result is invalid", 409);
        return await this.#download(result.url, result.id, workSignal);
      }
      let id: unknown = started?.state === "resume" ? started.task : undefined;
      if (!id) {
        const submission = await this.request(`${baseUrl}/services/aigc/video-generation/video-synthesis`, {
          method: "POST", redirect: "error", signal: workSignal,
          headers: { ...headers, "content-type": "application/json", "x-dashscope-async": "enable" },
          body: JSON.stringify({ model: model.id, input: { prompt: input.prompt,
            ...(media.length ? { media: media.map(({ type, url }) => ({ type, url })) } : {}) }, parameters }),
        });
        if ([400, 401, 403, 404, 422, 429].includes(submission.status)) await journal?.clear();
        const created = await responseBody(submission);
        id = created.output?.task_id;
        if (!validTaskId(id)) throw new VideoGenerationError("DashScope did not return a video task ID");
        await journal?.save(id);
      }
      if (!validTaskId(id)) throw new VideoGenerationError("The saved DashScope task ID is invalid", 409);
      while (true) {
        const body = await responseBody(await this.request(`${baseUrl}/tasks/${encodeURIComponent(id)}`, { headers, redirect: "error", signal: workSignal }));
        const status = body.output?.task_status;
        if (status === "SUCCEEDED" && body.output?.video_url) {
          const url = resultUrl(body.output.video_url).href;
          await journal?.finish({ id, url });
          return await this.#download(url, id, workSignal);
        }
        if (status !== "PENDING" && status !== "RUNNING") {
          if (status === "FAILED" || status === "CANCELED" || status === "UNKNOWN") await journal?.clear();
          throw new VideoGenerationError(`DashScope video task could not complete${errorCode(body.output?.code ?? status)}.`, status === "UNKNOWN" ? 409 : 502);
        }
        await delay(POLL_INTERVAL_MS, undefined, { signal: workSignal });
      }
    } catch (cause) {
      signal?.throwIfAborted();
      if (deadline.aborted) throw new VideoGenerationError("DashScope video generation timed out. The provider task can still be resumed.", 504);
      if (cause instanceof MediaTaskBusyError) throw new VideoGenerationError(cause.message, 409);
      if (cause instanceof VideoGenerationError) throw cause;
      throw new VideoGenerationError("Could not reach DashScope or its video storage. Check the workspace endpoint and network connection.");
    } finally {
      journal?.release();
    }
  }

  async #download(value: string, requestId: string, signal: AbortSignal): Promise<GeneratedVideo> {
    const result = await this.request(resultUrl(value), { redirect: "error", signal });
    if (!result.ok || !result.body) throw new VideoGenerationError(`DashScope video download failed (HTTP ${result.status})`);
    const reader = result.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > MEDIA_TASK_FILE_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new VideoGenerationError("The DashScope video exceeds the 64 MB project import limit", 413);
      }
      chunks.push(chunk.value);
    }
    const bytes = Buffer.concat(chunks, total);
    if (bytes.toString("ascii", 4, 8) !== "ftyp") throw new VideoGenerationError("DashScope did not return an MP4 video");
    return { bytes, mediaType: "video/mp4", requestId };
  }
}

async function prepareReference(reference: VideoReferenceAsset, type: ReferenceType) {
  try {
    if ((await stat(reference.absolutePath)).size > MAX_REFERENCE_BYTES) throw new Error("File exceeds 20 MB");
    const source = await readFile(reference.absolutePath);
    if (source.byteLength > MAX_REFERENCE_BYTES) throw new Error("File exceeds 20 MB");
    const image = sharp(source, { limitInputPixels: 64_000_000 });
    const { width, height } = await image.metadata();
    if (Math.min(width, height) < 240 || Math.max(width, height) > 8000 || Math.max(width, height) > Math.min(width, height) * 8) {
      throw new Error("Use an image between 240 and 8000 pixels per side with an aspect ratio no wider or taller than 8:1");
    }
    const bytes = await image.autoOrient().flatten({ background: "#ffffff" }).jpeg({ quality: 92 }).toBuffer();
    if (bytes.length > MAX_REFERENCE_BYTES) throw new Error("Encoded file exceeds 20 MB");
    return { type, url: `data:image/jpeg;base64,${bytes.toString("base64")}`, digest: createHash("sha256").update(bytes).digest("hex") };
  } catch (cause) {
    const message = cause instanceof Error && /^(File exceeds|Use an image|Encoded file)/.test(cause.message) ? cause.message : "Could not read image";
    throw new VideoGenerationError(`DashScope image reference: ${message}.`, 400);
  }
}

async function responseBody(response: Response): Promise<DashScopeResponse> {
  if (response.status === 401 || response.status === 403) throw new VideoGenerationError("DashScope rejected the workspace credentials", 503);
  if (response.status === 429) throw new VideoGenerationError("DashScope video generation is rate limited", 429);
  const body = await response.json().catch(() => undefined) as DashScopeResponse | undefined;
  if (!response.ok || !body) throw new VideoGenerationError(`DashScope video request failed (HTTP ${response.status}${errorCode(body?.code)}).`, response.status >= 500 || response.ok ? 502 : 400);
  return body;
}

function errorCode(value: unknown): string {
  return typeof value === "string" && /^[a-z\d_.-]{1,80}$/i.test(value) ? ` / ${value}` : "";
}

function validTaskId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z\d_-]{1,160}$/i.test(value);
}

function resultUrl(value: string): URL {
  let url: URL | undefined;
  try { url = new URL(value); } catch { /* Report the same URL error below. */ }
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password || !url.hostname.endsWith(".aliyuncs.com")) {
    throw new VideoGenerationError("DashScope returned an invalid video storage URL");
  }
  return url;
}
