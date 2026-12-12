import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { AUDIO_PROMPT_MAX_LENGTH, AUDIO_VOICE_ID_MAX_LENGTH, AUDIO_VOICE_ID_PATTERN, type AudioGenerationRequest, type AudioModel, type GeneratedAudio } from "../shared/audio.js";
import type { CustomProviderDetails } from "../shared/contracts.js";
import { DASHSCOPE_AUDIO_VOICES, dashscopeAudioModel, dashscopeAudioWorkspaceUrl } from "../shared/dashscope-audio.js";
import { AudioGenerationError, validateAudioOutputFormat, type AudioProviderAdapter } from "./audio-generation.js";
import { inspectAudio, MAX_AUDIO_BYTES } from "./audio-media.js";
import { customMediaSource } from "./custom-media-source.js";
import { MediaTaskBusyError, type MediaTaskJournal } from "./media-task-journal.js";

const endpointPath = "/services/audio/tts/SpeechSynthesizer";
const voiceId = new RegExp(AUDIO_VOICE_ID_PATTERN);

interface AudioReceipt {
  url: string;
  requestId?: string;
  usageCharacters?: number;
}

/** One ordinary provider connection, with the audio models enabled in Model Settings. */
export class DashScopeAudioProvider implements AudioProviderAdapter {
  readonly id: string;
  readonly name: string;
  readonly voices?: AudioProviderAdapter["voices"];
  readonly defaultVoiceId?: AudioProviderAdapter["defaultVoiceId"];

  constructor(
    private readonly provider: CustomProviderDetails,
    private readonly runtime: ModelRuntime,
    readonly enabled: AudioProviderAdapter["enabled"],
    private readonly request: typeof fetch = fetch,
  ) {
    this.id = provider.id;
    this.name = provider.name;
    if (this.models().some((model) => model.capabilities.supportsSpeaker)) {
      this.defaultVoiceId = () => DASHSCOPE_AUDIO_VOICES[0]!.id;
      this.voices = async ({ search }) => {
        const term = search?.trim().toLocaleLowerCase() ?? "";
        return { voices: DASHSCOPE_AUDIO_VOICES.filter((voice) => `${voice.name} ${voice.id}`.toLocaleLowerCase().includes(term)) };
      };
    }
  }

  configured(): boolean {
    return this.provider.authentication === "api_key" && this.runtime.hasConfiguredAuth(this.id);
  }

  models(): AudioModel[] {
    const hidden = new Set(this.provider.hiddenModelIds);
    return this.provider.models.flatMap((model) => {
      const audio = model.usages?.audio;
      const preset = audio && dashscopeAudioModel(model.id, audio.protocol);
      return !preset || hidden.has(model.id) ? [] : [{ ...preset, name: model.name, provider: this.id, providerName: this.name }];
    });
  }

  async generate(input: AudioGenerationRequest, signal?: AbortSignal, journal?: MediaTaskJournal): Promise<GeneratedAudio> {
    const model = this.models().find((item) => item.id === input.model?.id);
    const config = this.provider.models.find((item) => item.id === model?.id)?.usages?.audio;
    if (!model || !config || !this.enabled()) throw new AudioGenerationError("The selected Alibaba Model Studio audio model is unavailable", 400);
    if (!this.configured()) throw new AudioGenerationError("Configure the API key for the Alibaba Model Studio workspace", 503);
    if (input.kind && !model.capabilities.produces.includes(input.kind)) throw new AudioGenerationError("The selected Alibaba audio model does not make that audio kind", 400);
    const format = input.output?.format ?? model.capabilities.formats[0]!;
    validateAudioOutputFormat(model, format);
    const parameters = audioParameters(model, input, format);
    const deadline = AbortSignal.timeout(300_000);
    const workSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;

    try {
      workSignal.throwIfAborted();
      const source = await customMediaSource(this.runtime, this.provider, config.baseUrl, workSignal);
      const baseUrl = dashscopeAudioWorkspaceUrl(source.baseUrl);
      const request = { model: model.id, input: parameters };
      const started = await journal?.begin({ provider: this.id, baseUrl, request });
      if (started && started.state !== "new" && started.state !== "resume") {
        throw new AudioGenerationError("The earlier Alibaba audio submission could not be confirmed. Check Model Studio before starting another generation.", 409);
      }
      let receipt: AudioReceipt;
      if (started?.state === "resume") {
        receipt = audioReceipt(started.task);
      } else {
        await journal?.unsafeStart();
        const response = await this.request(`${baseUrl}${endpointPath}`, {
          method: "POST", signal: workSignal, redirect: "error",
          headers: { authorization: `Bearer ${source.apiKey}`, "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify(request),
        });
        receipt = await parseResponse(response);
        await journal?.save(receipt);
      }

      const response = await this.request(resultUrl(receipt.url), { redirect: "error", signal: workSignal });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new AudioGenerationError(`Alibaba audio download failed (HTTP ${response.status}). The generated file link may have expired.`, 502);
      }
      const bytes = await readLimited(response, MAX_AUDIO_BYTES);
      const { mime: _, ...metadata } = await inspectAudio(bytes, format, 502);
      return {
        bytes, mediaType: format === "wav" ? "audio/wav" : "audio/mpeg", model: { provider: this.id, id: model.id },
        metadata: {
          ...metadata, ...(receipt.requestId ? { providerRequestId: receipt.requestId } : {}),
          ...(receipt.usageCharacters !== undefined ? { usageCharacters: receipt.usageCharacters } : {}),
        },
      };
    } catch (cause) {
      signal?.throwIfAborted();
      if (deadline.aborted) throw new AudioGenerationError("Alibaba audio timed out. Check the workspace before starting another generation.", 504);
      if (cause instanceof AudioGenerationError) throw cause;
      if (cause instanceof MediaTaskBusyError) throw new AudioGenerationError(cause.message, 409);
      throw new AudioGenerationError("Could not reach Alibaba Model Studio or its audio storage. Check the workspace, API key and network.", 502);
    } finally {
      journal?.release();
    }
  }
}

function audioParameters(model: AudioModel, input: AudioGenerationRequest, format: string): Record<string, unknown> {
  const caps = model.capabilities;
  const text = (caps.readsText && input.ssml?.trim() || input.prompt).trim();
  const maximum = caps.maxTextCharacters ?? AUDIO_PROMPT_MAX_LENGTH;
  if (!text || [...text].length > maximum) throw new AudioGenerationError(`Enter 1–${maximum} characters for this Alibaba audio model`, 400);
  const rate = input.output?.sampleRate;
  if (rate !== undefined && !caps.sampleRates?.includes(rate)) throw new AudioGenerationError("Choose a sample rate supported by the Alibaba audio model", 400);
  const output = { format, ...(rate !== undefined ? { sample_rate: rate } : {}) };
  if (!caps.readsText) return {
    ...output, text_prompt: text, ...(input.output?.channels !== undefined ? { channels: input.output.channels } : {}),
  };

  const voice = input.voiceId?.trim() || DASHSCOPE_AUDIO_VOICES[0]!.id;
  if (voice.length > AUDIO_VOICE_ID_MAX_LENGTH || !voiceId.test(voice)) throw new AudioGenerationError("Choose a valid Alibaba audio voice ID", 400);
  const language = input.language?.split("-")[0]?.toLowerCase();
  return {
    ...output, text, voice,
    ...(input.ssml?.trim() ? { enable_ssml: true } : {}),
    ...(input.style?.trim() ? { instruction: input.style.trim() } : {}),
    ...(language && language !== "auto" && caps.languages?.includes(language) ? { language_hints: [language] } : {}),
    ...(input.speed !== undefined ? { rate: 1 + input.speed / 100 } : {}),
    ...(input.pitch !== undefined ? { pitch: 2 ** (input.pitch / 12) } : {}),
    ...(input.volume !== undefined ? { volume: Math.round(50 + (input.volume < 0 ? input.volume : input.volume / 2)) } : {}),
  };
}

async function parseResponse(response: Response): Promise<AudioReceipt> {
  const raw = await readLimited(response, 1_048_576);
  let decoded: unknown;
  try { decoded = JSON.parse(raw.toString("utf8")); } catch { /* The fallback below handles invalid JSON and HTML errors. */ }
  const body = record(decoded);
  const code = safeIdentifier(body?.code);
  if (!response.ok || code) {
    if (response.status === 402 || /Arrearage|InsufficientBalance/i.test(code ?? "")) {
      throw new AudioGenerationError("Alibaba Model Studio reported insufficient credit. Check the workspace billing account.", 402);
    }
    if (response.status === 429 || /Throttling|Quota|LimitExceeded/i.test(code ?? "")) {
      throw new AudioGenerationError("Alibaba Model Studio audio is rate limited or its quota is exhausted.", 429);
    }
    if (response.status === 401 || response.status === 403 || /InvalidApiKey|AccessDenied|Forbidden/i.test(code ?? "")) {
      throw new AudioGenerationError("Alibaba Model Studio rejected the workspace API key or model permissions.", 503);
    }
    const status = response.status === 400 || response.status === 404 || /InvalidParameter/i.test(code ?? "") ? 400 : 502;
    throw new AudioGenerationError(`Alibaba audio request failed (HTTP ${response.status}${code ? `, ${code}` : ""}). Check model access and input.`, status);
  }
  const output = record(body?.output);
  const audio = record(output?.audio);
  return audioReceipt({ url: audio?.url, requestId: body?.request_id, usageCharacters: record(body?.usage)?.characters });
}

function audioReceipt(value: unknown): AudioReceipt {
  const receipt = record(value);
  if (typeof receipt?.url !== "string") throw new AudioGenerationError("Alibaba Model Studio did not return an audio file", 502);
  const url = resultUrl(receipt.url).href;
  const requestId = safeIdentifier(receipt.requestId);
  const usage = receipt.usageCharacters;
  return { url, requestId, ...(typeof usage === "number" && Number.isSafeInteger(usage) && usage >= 0 ? { usageCharacters: usage } : {}) };
}

function resultUrl(value: string): URL {
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password || url.hash ||
    !/^(?:[a-z0-9-]+\.)?oss-[a-z0-9-]+\.aliyuncs\.com$/.test(url.hostname) || /(?:^|-)internal\./.test(url.hostname)) {
    throw new AudioGenerationError("Alibaba Model Studio returned an invalid audio storage address", 502);
  }
  return url;
}

async function readLimited(response: Response, limit: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get("content-length")) > limit) throw new AudioGenerationError("Alibaba audio response exceeds the download limit", 413);
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return Buffer.concat(chunks, size);
      size += chunk.value.length;
      if (size > limit) throw new AudioGenerationError("Alibaba audio response exceeds the download limit", 413);
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function safeIdentifier(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z0-9_.-]{1,128}$/i.test(value) ? value : undefined;
}
