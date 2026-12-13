import { MINIMAX_RETIRED_PROVIDER, SEEDANCE_RETIRED_PROVIDER } from "../shared/media-migration-errors.js";
import { readFile } from "node:fs/promises";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { CustomProviderDetails, MediaModelCatalog, VideoModel, VideoModelRef } from "../shared/contracts.js";
import { customVideoModel } from "../shared/custom-models.js";
import { customMediaSource } from "./custom-media-source.js";
import {
  VideoGenerationError,
  videoPhaseReporter,
  videoProviderPhase,
  type GeneratedVideo,
  type VideoGenerationInput,
  type VideoGenerationOptions,
  type VideoGenerator,
  type VideoReferenceAsset,
} from "./video-generation.js";
import {
  listOpenRouterVideoModels,
  openRouterHeaders,
  resolveOpenRouterMediaSource,
  type OpenRouterMediaSource,
} from "./openrouter-media.js";
import { SeedanceProvider } from "./seedance-provider.js";
import { isSeedanceProviderId, SEEDANCE_PROVIDER_IDS, SEEDANCE_PROVIDERS, seedanceModel, seedanceModels, type SeedanceProviderId } from "./seedance-models.js";
import { MinimaxProvider } from "./minimax-provider.js";
import { isMinimaxProviderId, MINIMAX_PROVIDER_IDS, MINIMAX_PROVIDERS, minimaxModel, minimaxModels, type MinimaxProviderId } from "./minimax-models.js";
import type { PluginMediaProviders } from "./plugin-media-providers.js";
import type { MediaTaskJournal } from "./media-task-journal.js";
import { DashScopeVideoProvider } from "./dashscope-video-provider.js";
import { rejectedVideoSubmission, videoTaskId, videoTaskRequestIdentity, videoTaskTicket } from "./video-task-recovery.js";

const MAX_WAIT_MS = 15 * 60_000;
const POLL_INTERVAL_MS = 5_000;
type OpenRouterTicket = { id: string; pollingUrl: string };
type RecoverableVideoOptions = VideoGenerationOptions & { resumeOnly?: boolean };

export class ProviderVideos implements VideoGenerator {
  constructor(
    private readonly runtime: () => Promise<ModelRuntime>,
    private readonly request: typeof fetch = fetch,
    private readonly seedanceApiKey: (providerId: SeedanceProviderId) => string | undefined = () => undefined,
    private readonly isEnabled: (provider: string) => boolean = () => true,
    private readonly options: {
      customProviders?: () => Promise<CustomProviderDetails[]>;
      defaultModel?: () => VideoModelRef | undefined;
      minimaxSettingsMigrated?: boolean;
      seedanceSettingsMigrated?: boolean;
      minimaxApiKey?: (providerId: MinimaxProviderId) => string | undefined;
      /** Installed plugins' providers that make videos through an adapter. */
      pluginVideos?: Pick<PluginMediaProviders, "videoProviders" | "generateVideo"> & Partial<Pick<PluginMediaProviders, "waitingForKey">>;
    } = {},
  ) {}

  /** Every connected video provider with its models, or the reason it has none. */
  async catalog(signal?: AbortSignal): Promise<MediaModelCatalog<VideoModel>> {
    const custom = await this.options.customProviders?.() ?? [];
    const entries = await Promise.all([
      this.#openRouterCatalog(signal),
      ...SEEDANCE_PROVIDER_IDS.map(async (providerId) => {
        if (this.options.seedanceSettingsMigrated || !this.isEnabled(providerId) || !this.seedanceApiKey(providerId)) return undefined;
        const definition = SEEDANCE_PROVIDERS[providerId];
        const models = seedanceModels(providerId);
        return {
          models,
          provider: { provider: definition.id, providerName: definition.name, state: "ready" as const },
        };
      }),
      ...MINIMAX_PROVIDER_IDS.map(async (providerId) => {
        if (this.options.minimaxSettingsMigrated || !this.isEnabled(providerId) || !this.options.minimaxApiKey?.(providerId)) return undefined;
        const definition = MINIMAX_PROVIDERS[providerId];
        const models = minimaxModels(providerId);
        return {
          models,
          provider: { provider: definition.id, providerName: definition.name, state: "ready" as const },
        };
      }),
      this.#pluginCatalog(),
      ...custom.filter((provider) => this.isEnabled(provider.id) && provider.models.some((model) => model.usages?.video)).map(async (provider) => {
        if (!(await this.runtime()).hasConfiguredAuth(provider.id)) return undefined;
        const models = provider.models.filter((model) => !provider.hiddenModelIds.includes(model.id)).flatMap((model) => {
          const video = customVideoModel(provider, model);
          return video ? [video] : [];
        });
        return { models, provider: { provider: provider.id, providerName: provider.name, state: models.length ? "ready" as const : "empty" as const,
          ...(!models.length ? { message: "Enable video models in Models." } : {}) } };
      }),
    ]);
    const connected = entries.flat().filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    const defaultModel = this.options.defaultModel?.();
    const models = connected.flatMap((entry) => entry.models);
    const index = models.findIndex((model) => sameModel(model, defaultModel));
    if (index > 0) models.unshift(...models.splice(index, 1));
    const waiting = (await this.options.pluginVideos?.waitingForKey?.("video") ?? []).filter((status) => this.isEnabled(status.provider));
    return { models, providers: [...connected.map((entry) => entry.provider), ...waiting], ...(defaultModel ? { defaultModel } : {}) };
  }

  async #pluginProviders() {
    return (await this.options.pluginVideos?.videoProviders() ?? []).filter((provider) => this.isEnabled(provider.id));
  }

  async #pluginCatalog(): Promise<Array<{ models: VideoModel[]; provider: MediaModelCatalog<VideoModel>["providers"][number] }>> {
    return (await this.#pluginProviders()).map((provider) => ({
      models: provider.models,
      provider: { provider: provider.id, providerName: provider.name, state: "ready" as const },
    }));
  }

  async #openRouterCatalog(signal?: AbortSignal): Promise<{ models: VideoModel[]; provider: MediaModelCatalog<VideoModel>["providers"][number] } | undefined> {
    if (!this.isEnabled("openrouter")) return undefined;
    const source = await this.runtime().then((runtime) => resolveOpenRouterMediaSource(runtime, signal)).catch(() => undefined);
    if (!source) return undefined;
    try {
      const models = await listOpenRouterVideoModels(source, this.request, signal);
      return {
        models,
        provider: models.length
          ? { provider: "openrouter", providerName: "OpenRouter", state: "ready" }
          : { provider: "openrouter", providerName: "OpenRouter", state: "empty", message: "OpenRouter lists no video models for this account." },
      };
    } catch (cause) {
      return { models: [], provider: { provider: "openrouter", providerName: "OpenRouter", state: "error", message: cause instanceof Error ? cause.message : String(cause) } };
    }
  }

  async supportsResume(model: VideoModelRef): Promise<boolean> {
    if (model.provider.startsWith("plugin.") || this.#isDirectRecoveryProvider(model)) return true;
    const protocol = await this.#customVideoProtocol(model);
    return protocol === "dashscope-video" || protocol === "openrouter-videos";
  }

  async supportsResumeWithoutReferences(model: VideoModelRef): Promise<boolean> {
    return this.#isDirectRecoveryProvider(model) || await this.#customVideoProtocol(model) === "openrouter-videos";
  }

  #isDirectRecoveryProvider(model: VideoModelRef): boolean {
    return model.provider === "openrouter" ||
      (isMinimaxProviderId(model.provider) && !this.options.minimaxSettingsMigrated && !!minimaxModel(model.provider, model.id));
  }

  async #customVideoProtocol(model: VideoModelRef) {
    const providers = await this.options.customProviders?.() ?? [];
    return providers.find((provider) => provider.id === model.provider)?.models.find(({ id }) => id === model.id)?.usages?.video?.protocol;
  }

  async resume(
    input: VideoGenerationInput,
    signal: AbortSignal | undefined,
    journal: MediaTaskJournal,
    options?: Pick<VideoGenerationOptions, "onPhase">,
  ): Promise<GeneratedVideo> {
    return this.generate(input, signal, { onPhase: options?.onPhase, journal, resumeOnly: true });
  }

  async generate(input: VideoGenerationInput, signal?: AbortSignal, options: RecoverableVideoOptions = {}): Promise<GeneratedVideo> {
    input = { ...input, model: input.model ?? this.options.defaultModel?.() };
    if (this.options.seedanceSettingsMigrated && input.model && isSeedanceProviderId(input.model.provider)) throw new VideoGenerationError(SEEDANCE_RETIRED_PROVIDER, 409);
    if (this.options.minimaxSettingsMigrated && input.model && isMinimaxProviderId(input.model.provider)) throw new VideoGenerationError(MINIMAX_RETIRED_PROVIDER, 409);
    if (!this.isEnabled(input.model?.provider ?? "openrouter")) throw new VideoGenerationError("The selected provider is disabled", 409);
    if (input.model?.provider.startsWith("plugin.") && input.generateAudio === undefined) {
      const model = (await this.#pluginProviders()).find((provider) => provider.id === input.model?.provider)?.models.find((candidate) => sameModel(candidate, input.model));
      if (!model || !this.options.pluginVideos) throw new VideoGenerationError("The selected video model is not available", 503);
      return this.options.pluginVideos.generateVideo(model, input, signal, options.journal);
    }
    const custom = (await this.options.customProviders?.() ?? []).find((provider) => provider.id === input.model?.provider);
    if (custom) {
      const selected = custom.models.find((model) => model.id === input.model?.id && (options.resumeOnly || !custom.hiddenModelIds.includes(model.id)));
      const model = selected && customVideoModel(custom, selected);
      const config = selected?.usages?.video;
      if (!model || !config) throw new VideoGenerationError("The selected video model is not available", 503);
      if (options.resumeOnly && config.protocol === "seedance") throw new VideoGenerationError("This model cannot resume a recorded video task", 409);
      if (input.generateAudio !== undefined && !model.supportsGenerateAudio) throw new VideoGenerationError("The selected video model does not support an audio generation option", 400);
      const runtime = await this.runtime();
      if (!runtime.hasConfiguredAuth(custom.id)) throw new VideoGenerationError("Video generation is not configured", 503);
      const source = await customMediaSource(runtime, custom, config.baseUrl, signal);
      if (config.protocol === "dashscope-video") return new DashScopeVideoProvider(this.request).generate(source, model, input, signal, options.journal);
      if (config.protocol === "seedance") return new SeedanceProvider("volcengine-ark", () => source.apiKey, this.request, undefined, undefined,
        { name: custom.name, baseUrl: source.baseUrl, headers: source.headers, authentication: source.authentication }).generate(model, input, signal);
      return this.#generateOpenRouter({ ...source, headers: source.headers ?? {} }, input, signal, options, model);
    }
    if (input.generateAudio !== undefined) throw new VideoGenerationError("The selected video model does not support an audio generation option", 400);
    if (input.model && isMinimaxProviderId(input.model.provider)) {
      const providerId = input.model.provider;
      const model = minimaxModel(providerId, input.model.id);
      if (!model) throw new VideoGenerationError("The selected video model is not available", 503);
      return new MinimaxProvider(providerId, () => this.options.minimaxApiKey?.(providerId), this.request)
        .generate(model, input, signal, options);
    }
    if (options.resumeOnly && input.model?.provider !== "openrouter") throw new VideoGenerationError("This model cannot resume a recorded video task", 409);
    if (input.model && isSeedanceProviderId(input.model.provider)) {
      const providerId = input.model.provider;
      const model = seedanceModel(providerId, input.model.id);
      if (!model) throw new VideoGenerationError("The selected video model is not available", 503);
      return new SeedanceProvider(providerId, () => this.seedanceApiKey(providerId), this.request)
        .generate(model, input, signal);
    }
    const runtime = await this.runtime();
    const source = await resolveOpenRouterMediaSource(runtime, signal);
    if (source) {
      if (options.resumeOnly) return this.#generateOpenRouter(source, input, signal, options);
      const models = await listOpenRouterVideoModels(source, this.request, signal);
      const model = models.find((candidate) => sameModel(candidate, input.model));
      if (model) return this.#generateOpenRouter(source, input, signal, options, model);
    }
    throw new VideoGenerationError("The selected video model is not available", 503);
  }

  async #generateOpenRouter(source: OpenRouterMediaSource, input: VideoGenerationInput, signal: AbortSignal | undefined,
    options: RecoverableVideoOptions, model?: VideoModel): Promise<GeneratedVideo> {
    const { journal, resumeOnly = false } = options;
    const identity = { adapter: "openrouter-videos", endpoint: source.baseUrl, apiKey: source.apiKey,
      headers: Object.entries(source.headers).sort(), authentication: source.authentication, request: videoTaskRequestIdentity(input) };
    try {
      const ticket = await videoTaskTicket(journal, identity, resumeOnly, openRouterTicket, () => {
        if (!model) throw new VideoGenerationError("The selected video model is not available", 503);
        return this.#submitOpenRouter(source, model, input, signal, journal);
      });
      return await this.#pollOpenRouter(source, ticket, signal, options);
    } finally {
      journal?.release();
    }
  }

  async #submitOpenRouter(source: OpenRouterMediaSource, model: VideoModel, input: VideoGenerationInput, signal?: AbortSignal,
    journal?: MediaTaskJournal): Promise<OpenRouterTicket> {
    let body;
    try {
      body = await openRouterVideoBody(model, input);
      signal?.throwIfAborted();
    } catch (cause) {
      // No submission occurred; a user can correct the input and retry.
      await journal?.clear();
      throw cause;
    }
    const response = await this.request(`${source.baseUrl}/videos`, {
      method: "POST",
      headers: openRouterHeaders(source, true),
      body,
      signal,
    });
    if (rejectedVideoSubmission(response.status)) await journal?.clear();
    const created = await json(response, "OpenRouter video generation request failed");
    const requestId = videoTaskId(created.id);
    const pollingUrl = httpUrl(created.polling_url, `${source.baseUrl.replace(/\/$/, "")}/`)
      ?? (requestId ? `${source.baseUrl}/videos/${encodeURIComponent(requestId)}` : undefined);
    if (!requestId || !pollingUrl) throw new VideoGenerationError("OpenRouter returned no video job ID");
    return { id: requestId, pollingUrl };
  }

  async #pollOpenRouter(source: OpenRouterMediaSource, { id, pollingUrl }: OpenRouterTicket, signal: AbortSignal | undefined,
    { journal, onPhase }: VideoGenerationOptions): Promise<GeneratedVideo> {
    const deadline = AbortSignal.timeout(MAX_WAIT_MS);
    const workSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const get = (url: string) => getOpenRouterVideoResponse(this.request, source, url, workSignal);
    const report = videoPhaseReporter(onPhase);
    try {
      while (true) {
        workSignal.throwIfAborted();
        const status = await json(await get(pollingUrl), "OpenRouter video status request failed");
        const state = string(status.status)?.toLowerCase();
        if (!state) throw new VideoGenerationError("OpenRouter returned no video task status");
        if (state === "completed" || state === "succeeded" || state === "success") {
          const contentUrl = firstHttpUrl(status.unsigned_urls) ?? httpUrl(status.content_url) ?? `${source.baseUrl}/videos/${encodeURIComponent(id)}/content`;
          workSignal.throwIfAborted();
          report("downloading");
          const content = await get(contentUrl);
          if (!content.ok) throw new VideoGenerationError(`OpenRouter video download failed (${content.status})`, content.status);
          return { bytes: Buffer.from(await content.arrayBuffer()), mediaType: "video/mp4", requestId: id };
        }
        if (["failed", "failure", "error", "expired", "cancelled", "canceled", "rejected"].includes(state)) {
          await journal?.clear();
          throw new VideoGenerationError(errorMessage(status.error) ?? `OpenRouter video generation ${state}`);
        }
        report(videoProviderPhase(state));
        await delay(POLL_INTERVAL_MS, workSignal);
      }
    } catch (cause) {
      signal?.throwIfAborted();
      if (deadline.aborted) throw new VideoGenerationError("OpenRouter video polling timed out", 504);
      throw cause;
    }
  }
}

async function getOpenRouterVideoResponse(request: typeof fetch, source: OpenRouterMediaSource, initialUrl: string, signal: AbortSignal): Promise<Response> {
  const origin = new URL(source.baseUrl).origin;
  let url = initialUrl;
  for (let redirects = 0; redirects <= 20; redirects++) {
    const headers = new URL(url).origin === origin ? openRouterHeaders(source) : undefined;
    let response;
    try {
      response = await request(url, { headers, redirect: "manual", signal });
    } catch {
      signal.throwIfAborted();
      throw new VideoGenerationError("Could not reach the OpenRouter video provider");
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    const destination = location && URL.parse(location, url);
    const next = destination && httpUrl(destination.href);
    if (!next) return response;
    await response.body?.cancel();
    url = next;
  }
  throw new VideoGenerationError("OpenRouter video request has too many redirects");
}

async function openRouterVideoBody(model: VideoModel, input: VideoGenerationInput): Promise<string> {
  const duration = input.duration ?? model.durations[0]!;
  const resolution = input.resolution ?? model.resolutions[0]!;
  const aspectRatio = input.aspectRatio ?? model.aspectRatios[0]!;
  if (!model.durations.includes(duration)) throw new VideoGenerationError("Video duration is not supported by the selected model", 400);
  if (!model.resolutions.includes(resolution)) throw new VideoGenerationError("Video resolution is not supported by the selected model", 400);
  if (!model.aspectRatios.includes(aspectRatio)) throw new VideoGenerationError("Video aspect ratio is not supported by the selected model", 400);
  const references = input.references ?? [];
  const mode = input.referenceMode ?? model.imageReferenceMode ?? "reference";
  if (!(model.referenceModes ?? [model.imageReferenceMode ?? "reference"]).includes(mode)) throw new VideoGenerationError("The selected video model does not support this reference mode", 400);
  if (references.some((reference) => reference.type !== "image")) {
    throw new VideoGenerationError("OpenRouter video generation currently supports image references only", 400);
  }
  const maxReferences = mode === "frame" ? Math.min(2, model.maxImageReferences) : model.maxImageReferences;
  if (references.length > maxReferences) {
    throw new VideoGenerationError(`The selected video model supports up to ${maxReferences} reference images`, 400);
  }
  const referenceItems = await Promise.all(references.map(referenceItem));
  const referencePayload = mode === "frame" && referenceItems.length
    ? { frame_images: referenceItems.map((reference, index) => ({ ...reference, frame_type: index === 0 ? "first_frame" : "last_frame" })) }
    : referenceItems.length ? { input_references: referenceItems } : {};
  return JSON.stringify({ model: model.id, prompt: input.prompt, duration, resolution, aspect_ratio: aspectRatio, ...referencePayload });
}

function openRouterTicket(value: unknown): OpenRouterTicket | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { id, pollingUrl } = value as Partial<OpenRouterTicket>;
  const taskId = videoTaskId(id);
  const url = httpUrl(pollingUrl);
  return taskId && url ? { id: taskId, pollingUrl: url } : undefined;
}

function sameModel(left: VideoModelRef | undefined, right: VideoModelRef | undefined): boolean {
  return Boolean(left && right && left.provider === right.provider && left.id === right.id);
}

async function referenceItem(reference: VideoReferenceAsset) {
  const data = await readFile(reference.absolutePath);
  return {
    type: "image_url" as const,
    image_url: { url: `data:${reference.mediaType};base64,${data.toString("base64")}` },
  };
}

async function json(response: Response, message: string): Promise<Record<string, unknown>> {
  const parsed: unknown = await response.json().catch(() => undefined);
  const body = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  if (response.ok) return body;
  const detail = errorMessage(body.error);
  if (response.status === 401 || response.status === 403) throw new VideoGenerationError("OpenRouter credentials were rejected", 503);
  if (response.status === 429) throw new VideoGenerationError("OpenRouter video generation is temporarily rate limited", 429);
  throw new VideoGenerationError(detail ?? message, response.status >= 500 ? 502 : 400);
}

function errorMessage(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value;
  if (value && typeof value === "object" && "message" in value) return string((value as { message?: unknown }).message);
  return undefined;
}

function firstHttpUrl(value: unknown): string | undefined {
  return Array.isArray(value) ? value.map(item => httpUrl(item)).find(Boolean) : undefined;
}

function httpUrl(value: unknown, base?: string): string | undefined {
  const candidate = string(value);
  if (!candidate || candidate.length > 8192 || (!base && !/^https?:\/\//.test(candidate))) return undefined;
  const url = URL.parse(candidate, base);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return undefined;
  return base ? url.href : candidate;
}

function string(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function delay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Video generation cancelled"));
    };
    timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
}
