import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ProviderAudio } from "../src/daemon/audio-generation.js";
import { DashScopeAudioProvider } from "../src/daemon/dashscope-audio-provider.js";
import { mediaTaskJournal } from "../src/daemon/media-task-journal.js";
import { discoverProviderModels } from "../src/daemon/provider-model-discovery.js";
import { normalizeCustomProvider } from "../src/daemon/provider-model-settings.js";
import { modelUsageList } from "../src/shared/custom-models.js";
import type { CustomProviderDetails } from "../src/shared/contracts.js";
import { wavFixture } from "./audio-fixtures.js";

const providerId = "custom-alibaba-audio";
const key = "sk-local-test";
const baseUrl = "https://studio.cn-beijing.maas.aliyuncs.com/api/v1";
const singapore = "https://studio.ap-southeast-1.maas.aliyuncs.com/api/v1";
const fileUrl = "https://dashscope-result.oss-cn-beijing.aliyuncs.com/audio.wav?signature=signed";
const connection = {
  name: "Alibaba Model Studio Audio", baseUrl, api: "openai-completions", authentication: "api_key", apiKey: key, preset: "dashscope-audio",
} as const;
const speech = { provider: providerId, id: "qwen-audio-3.1-tts-plus" };
const effect = { provider: providerId, id: "qwen-audio-3.1-tts-next" };

async function setup(request: typeof fetch, options: { endpoint?: string; enabled?: boolean; hidden?: string[] } = {}) {
  const settings = { ...connection, baseUrl: options.endpoint ?? baseUrl };
  const presets = await discoverProviderModels(settings, request);
  const saved = normalizeCustomProvider({ ...settings, models: presets.models });
  const provider: CustomProviderDetails = { ...saved, id: providerId, models: saved.models!, hiddenModelIds: options.hidden ?? [] };
  const runtime = { hasConfiguredAuth: (id: string) => id === providerId, getAuth: () => Promise.resolve({ auth: { apiKey: key } }) } as unknown as ModelRuntime;
  const adapter = new DashScopeAudioProvider(provider, runtime, () => options.enabled ?? true, request);
  return { adapter, audio: new ProviderAudio([adapter]), presets, provider };
}

function receipt(url = fileUrl) {
  return Response.json({ request_id: "request-audio1", output: { audio: { url, data: "" } }, usage: { characters: 14 } });
}

describe("Alibaba Model Studio Audio", () => {
  it("discovers and stores only the documented audio presets without calling the API", async () => {
    const request = vi.fn<typeof fetch>();
    const { audio, presets, provider } = await setup(request, { endpoint: singapore, hidden: ["qwen-audio-3.1-tts-flash"] });
    expect(presets.source).toBe("presets");
    expect(provider.preset).toBe("dashscope-audio");
    expect(provider.models.map(modelUsageList)).toEqual([["audio"], ["audio"], ["audio"]]);
    const catalog = await audio.catalog();
    expect(catalog.models.map(({ id, capabilities }) => [id, capabilities.produces])).toEqual([[speech.id, ["speech"]], [effect.id, ["sound-effect"]]]);
    expect(catalog.providers[0]).toMatchObject({ defaultVoiceId: "longanlingxin_v3.1", listsVoices: true, state: "ready" });
    expect(await audio.voices(providerId, { search: "许南川" })).toMatchObject({ voices: [{ id: "xunanchuan_v3.1" }] });
    await expect(discoverProviderModels({ ...connection, baseUrl: "https://studio.us-east-1.maas.aliyuncs.com" }, request)).rejects.toThrow("Beijing or Singapore");
    await expect(discoverProviderModels({ ...connection, authentication: "none" }, request)).rejects.toThrow("requires an API key");
    const incorrect = { ...provider.models[0], usages: { audio: { protocol: "dashscope-audio-generation" } } };
    expect(() => normalizeCustomProvider({ ...connection, models: [incorrect] })).toThrow("supported Qwen Audio 3.1 model");
    expect(request).not.toHaveBeenCalled();
  });

  it("sends dubbed speech with a dotted voice ID and writes verified WAV metadata", async () => {
    const wav = wavFixture(1, 24000);
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(receipt()).mockResolvedValueOnce(new Response(Uint8Array.from(wav)));
    const { audio } = await setup(request);
    await expect(audio.generate({
      model: speech, kind: "speech", prompt: "你好。", voiceId: "longanhuan_v3.1", language: "zh-CN",
      style: "低声说话", speed: -20, pitch: -12, volume: 40, output: { format: "wav", sampleRate: 24000 },
    })).resolves.toMatchObject({ model: speech, mediaType: "audio/wav", metadata: { sampleRate: 24000, durationMs: 1000, providerRequestId: "request-audio1", usageCharacters: 14 } });
    const [url, init] = request.mock.calls[0]!;
    expect(url).toBe(`${baseUrl}/services/audio/tts/SpeechSynthesizer`);
    expect(init?.headers).toMatchObject({ authorization: `Bearer ${key}` });
    expect(JSON.parse(String(init?.body))).toEqual({ model: speech.id, input: { text: "你好。", voice: "longanhuan_v3.1", instruction: "低声说话", language_hints: ["zh"], rate: 0.8, pitch: 0.5, volume: 70, format: "wav", sample_rate: 24000 } });
    expect(String(request.mock.calls[1]![0])).toBe(fileUrl);
    expect(request.mock.calls[1]![1]).toMatchObject({ redirect: "error" });
    expect(request.mock.calls[1]![1]?.headers).toBeUndefined();
  });

  it("uses Next for prompt-based ambience, without sending any voice, speed or music option", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(receipt()).mockResolvedValueOnce(new Response(Uint8Array.from(wavFixture())));
    const { audio } = await setup(request, { endpoint: singapore });
    const prompt = "连续的雨落在老剧院屋顶，远处偶尔传来列车的轰鸣。";
    await expect(audio.generate({ model: effect, kind: "sound-effect", prompt, voiceId: "custom", speed: 45, loop: true, output: { format: "wav", sampleRate: 48000, channels: 2 } }))
      .resolves.toMatchObject({ model: effect, mediaType: "audio/wav" });
    expect(await audio.resolveModel(undefined, "music")).toBeUndefined();
    expect(String(request.mock.calls[0]![0])).toBe(`${singapore}/services/audio/tts/SpeechSynthesizer`);
    expect(JSON.parse(String(request.mock.calls[0]![1]?.body))).toEqual({ model: effect.id, input: { text_prompt: prompt, format: "wav", sample_rate: 48000, channels: 2 } });
    await expect(audio.generate({ model: effect, prompt: "雨".repeat(3001) })).rejects.toMatchObject({ statusCode: 400 });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("resumes a returned download without repeating the paid speech submission", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "ohmyfilm-dashscope-audio-"));
    try {
      const wave = wavFixture(1, 24000);
      const request = vi.fn<typeof fetch>().mockResolvedValueOnce(receipt()).mockRejectedValueOnce(new Error("Network interruption")).mockResolvedValueOnce(new Response(Uint8Array.from(wave)));
      const { audio } = await setup(request);
      const input = { model: speech, prompt: "A private line", output: { format: "wav", sampleRate: 24000 } } as const;
      await expect(audio.generate(input, undefined, await mediaTaskJournal(directory, "audio-shot"))).rejects.toMatchObject({ statusCode: 502 });
      await expect(audio.generate(input, undefined, await mediaTaskJournal(directory, "audio-shot"))).resolves.toMatchObject({ mediaType: "audio/wav" });
      expect(request.mock.calls.map(([url]) => String(url))).toEqual([`${baseUrl}/services/audio/tts/SpeechSynthesizer`, fileUrl, fileUrl]);
      expect(await readFile(path.join(directory, "audio-shot.json"), "utf8")).not.toMatch(/A private line|sk-local-test/);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("rejects unrelated download hosts, invalid audio and readable billing errors", async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(receipt("https://evil.example/audio.wav"))
      .mockResolvedValueOnce(receipt()).mockResolvedValueOnce(new Response("not a wave"))
      .mockResolvedValueOnce(Response.json({ code: "UserArrearage", message: `untrusted ${key}` }, { status: 403 }));
    const { audio } = await setup(request);
    const input = { model: speech, prompt: "Test", output: { format: "wav" } } as const;
    await expect(audio.generate(input)).rejects.toThrow("invalid audio storage address");
    await expect(audio.generate(input)).rejects.toThrow("Invalid wav audio");
    await expect(audio.generate(input)).rejects.toMatchObject({ statusCode: 402, message: expect.stringContaining("insufficient credit") });
    expect(request).toHaveBeenCalledTimes(4);
  });
});
