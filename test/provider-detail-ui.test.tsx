// @vitest-environment happy-dom
import path from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useState } from "react";
import type {
  CustomProviderDetails,
  CustomProviderModel,
  ProviderModelSettings,
  ProviderSummary,
  SaveCustomProviderRequest,
} from "../src/shared/contracts.js";
import { defaultVideoSettings } from "../src/shared/custom-models.js";
import { DASHSCOPE_VIDEO_MODELS, DASHSCOPE_WORKSPACE_EXAMPLE } from "../src/shared/dashscope-video.js";
import { t } from "../src/renderer/i18n.js";

const model = (id: string, visible = true) => ({
  provider: "openai",
  providerName: "OpenAI",
  id,
  name: id.toUpperCase(),
  reasoningLevels: [],
  visible,
  custom: false,
});
const audioProviders: ProviderSummary[] = [
  {
    id: "volcengine-tts",
    name: "Doubao Speech",
    configured: true,
    enabled: true,
    status: "connected",
    capabilities: ["audio"],
    methods: [],
  },
];
const api = {
  listProviders: vi.fn(async () => audioProviders),
  readPluginMarket: vi.fn(async () => ({ status: "off", plugins: [], blocked: [] })),
  getVolcengineTtsSettings: vi.fn(async () => ({
    configured: true,
    distinctKeys: true,
    defaultVoiceId: "zh_female_vv_uranus_bigtts",
  })),
  listAudioModelCatalog: vi.fn(async () => ({ models: [], providers: [] })),
  setProviderEnabled: vi.fn(async (id: string, enabled: boolean) => ({
    ...audioProviders.find((provider) => provider.id === id)!,
    enabled,
  })),
  getOpenAIEndpointSettings: vi.fn(async () => ({
    baseUrl: "https://api.openai.com/v1",
  })),
  getOpenAIImageSettings: vi.fn(async () => ({
    mode: "connection",
    baseUrl: "https://api.openai.com/v1",
    configured: false,
    connectionAvailable: true,
    models: [],
  })),
  getResponsesTransport: vi.fn(async () => ({ mode: "auto" })),
  getProviderModels: vi.fn(async (): Promise<ProviderModelSettings> => ({
    models: [model("gpt-4"), model("gpt-5"), model("gpt-3.5", false)],
    defaultApi: "openai-responses",
    canAddCustomModel: false,
    canRefreshCatalog: true,
  })),
  refreshProviderModels: vi.fn(async () => ({})),
  setProviderModelVisibility: vi.fn<(...args: [string, string[], boolean]) => Promise<ProviderModelSettings>>(),
  listModels: vi.fn(async () => ({
    models: [],
    defaultModel: { provider: "openai", id: "gpt-5" },
    defaultReasoningLevel: "medium",
  })),
  removeProvider: vi.fn(async () => {}),
  discoverCustomProviderModels: vi.fn(),
  saveCustomProvider: vi.fn(async (request: SaveCustomProviderRequest, id?: string): Promise<CustomProviderDetails> => ({
    ...request, id: id!, models: request.models ?? [], hiddenModelIds: request.hiddenModelIds ?? [],
  })),
};
vi.doMock(path.resolve("src/renderer/api.ts"), async () => ({
  ...(await vi.importActual(path.resolve("src/renderer/api.ts"))),
  ...api,
}));
const { ModelsSettings } = await import("../src/renderer/models-settings.js");
const { CustomProviderModels } = await import("../src/renderer/custom-provider-model-list.js");

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const openai: ProviderSummary = {
  id: "openai",
  name: "OpenAI",
  configured: true,
  languageConfigured: true,
  credentialType: "oauth",
  status: "connected",
  capabilities: ["language"],
  methods: [
    { type: "oauth", label: "Sign in with ChatGPT" },
    { type: "api_key", label: "OpenAI API key" },
  ],
};

async function render(onViewChange = vi.fn(), provider = openai) {
  await act(async () =>
    root.render(
      <ModelsSettings
        view={{ page: "provider", provider }}
        onViewChange={onViewChange}
        onOpenAgents={() => {}}
      />,
    ),
  );
}

async function fillDashScopeDialog(dialog: Element, baseUrl: string) {
  const endpoint = dialog.querySelector<HTMLInputElement>('input[type="url"]')!;
  const key = dialog.querySelector<HTMLInputElement>('input[type="password"]')!;
  expect(endpoint.placeholder).toBe(DASHSCOPE_WORKSPACE_EXAMPLE);
  expect(dialog.textContent).not.toContain(t("customProvider.defaultProtocol"));
  await act(async () => {
    for (const [input, value] of [[endpoint, baseUrl], [key, "sk-test"]] as const) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  await act(async () => endpoint.form!.requestSubmit());
}

it("connects HappyWan from the video card while retaining the existing Wan presets", async () => {
  const name = t("providers.dashscopeName");
  const baseUrl = "https://llm-test.cn-beijing.maas.aliyuncs.com/api/v1";
  const saved: ProviderSummary = { id: "custom-dashscope", name, custom: true, preset: "dashscope", status: "connected", configured: true, capabilities: ["video"], methods: [] };
  api.listProviders.mockResolvedValueOnce([]).mockResolvedValueOnce([saved]);
  api.discoverCustomProviderModels.mockResolvedValueOnce({
    source: "presets",
    models: DASHSCOPE_VIDEO_MODELS.map((model) => ({
      id: model.id, name: model.name, api: "openai-completions", maxTokens: 1024, contextWindow: 4096,
      reasoning: false, supportsImages: false, usages: { video: defaultVideoSettings("dashscope-video", model.id) },
    })),
  });
  api.saveCustomProvider.mockImplementationOnce(async (request) => ({ ...request, id: saved.id, hiddenModelIds: request.hiddenModelIds ?? [], models: request.models ?? [] }));
  const onViewChange = vi.fn();
  await act(async () => root.render(<ModelsSettings view={{ page: "providers" }} kind="video" onViewChange={onViewChange} onOpenAgents={() => {}} />));
  const connectLabel = t("providers.rowAction", { action: t("providers.action.connect"), name });
  const connect = [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.getAttribute("aria-label") === connectLabel)!;
  expect(connect).toBeDefined();
  await act(async () => connect.click());

  const dialog = document.querySelector('[role="dialog"]')!;
  await fillDashScopeDialog(dialog, baseUrl);
  expect(api.discoverCustomProviderModels).toHaveBeenCalledWith(
    { baseUrl, api: "openai-completions", authentication: "api_key", apiKey: "sk-test", preset: "dashscope" },
    expect.anything(),
  );
  expect(dialog.textContent).toContain("Wan 3.0 Video Prime");
  expect(dialog.textContent).toContain("HappyWan Prime");
  const happywan = [...dialog.querySelectorAll(".custom-provider-pick-row")].find((row) => row.querySelector("strong")?.textContent === "HappyWan");
  await act(async () => happywan!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await act(async () => dialog.querySelector("form")!.requestSubmit());
  expect(api.saveCustomProvider).toHaveBeenCalledWith(expect.objectContaining({
    baseUrl, preset: "dashscope", models: expect.arrayContaining([
      expect.objectContaining({ id: "happywan", usages: { video: expect.objectContaining({ protocol: "dashscope-video" }) } }),
    ]),
    hiddenModelIds: expect.arrayContaining(["wan3.0-video", "wan3.0-video-prime", "happywan-prime"]),
  }), undefined);
  expect(onViewChange).toHaveBeenCalledWith({ page: "provider", provider: saved });
  expect(host.querySelector(`[aria-label="${connectLabel}"]`)).toBeNull();
});

it("offers a separate Alibaba audio connection and distinguishes voice and sound models", async () => {
  const name = t("providers.dashscopeAudioName");
  const videoName = t("providers.dashscopeName");
  const baseUrl = "https://llm-audio.cn-beijing.maas.aliyuncs.com/api/v1";
  const video: ProviderSummary = { id: "custom-video", name: videoName, custom: true, preset: "dashscope", status: "connected", configured: true, capabilities: ["video"], methods: [] };
  const audio: ProviderSummary = { id: "custom-audio", name, custom: true, preset: "dashscope-audio", status: "connected", configured: true, capabilities: ["audio"], methods: [] };
  api.listProviders.mockResolvedValueOnce([video]).mockResolvedValueOnce([video, audio]);
  api.discoverCustomProviderModels.mockResolvedValueOnce({
    source: "presets",
    models: [
      { id: "qwen-audio-3.1-tts-plus", name: "Qwen Audio TTS Plus", usages: { audio: { protocol: "dashscope-tts" } } },
      { id: "qwen-audio-3.1-tts-next", name: "Qwen Audio TTS Next", usages: { audio: { protocol: "dashscope-audio-generation" } } },
    ].map((model) => ({ ...model, api: "openai-completions", maxTokens: 1024, contextWindow: 4096, reasoning: false, supportsImages: false })),
  });
  api.saveCustomProvider.mockImplementationOnce(async (request) => ({ ...request, id: audio.id, hiddenModelIds: request.hiddenModelIds ?? [], models: request.models ?? [] }));
  const onViewChange = vi.fn();
  await act(async () => root.render(<ModelsSettings view={{ page: "providers" }} kind="audio" onViewChange={onViewChange} onOpenAgents={() => {}} />));
  const connectLabel = t("providers.rowAction", { action: t("providers.action.connect"), name });
  await act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${connectLabel}"]`)!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  await fillDashScopeDialog(dialog, baseUrl);
  expect(api.discoverCustomProviderModels).toHaveBeenCalledWith(expect.objectContaining({ baseUrl, preset: "dashscope-audio", apiKey: "sk-test" }), expect.anything());
  expect(dialog.textContent).toContain(t("modelUsage.dashscopeVoice"));
  expect(dialog.textContent).toContain(t("modelUsage.dashscopeSound"));
  const next = [...dialog.querySelectorAll(".custom-provider-pick-row")].find((row) => row.querySelector("strong")?.textContent === "Qwen Audio TTS Next");
  await act(async () => next!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await act(async () => dialog.querySelector("form")!.requestSubmit());
  expect(api.saveCustomProvider).toHaveBeenCalledWith(expect.objectContaining({
    preset: "dashscope-audio",
    hiddenModelIds: ["qwen-audio-3.1-tts-plus"],
  }), undefined);
  expect(onViewChange).toHaveBeenCalledWith({ page: "provider", provider: audio });
});

const button = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  );
const rows = () =>
  [...host.querySelectorAll(".provider-model-row strong")].map(
    (item) => item.textContent,
  );

it("keeps the provider header compact and exposes advanced connection settings", async () => {
  const onViewChange = vi.fn();
  await render(onViewChange);
  expect(
    host.querySelector(".settings-detail-title p")?.textContent,
  ).toBe("Browser sign-in or API key");
  expect(host.querySelector('.settings-detail-head button[aria-label="Back to Providers"]')).toBeDefined();
  expect(host.querySelector(".settings-provider-breadcrumb")).toBeNull();
  expect(host.querySelector(".settings-detail-head .settings-provider-delete")).toBeDefined();
  expect(host.querySelectorAll(".settings-provider-status-dot")).toHaveLength(0);
  const connection = host.querySelector('[aria-label="Connection"]')!;
  expect(connection.textContent).toContain("Signed in with ChatGPT");
  expect(connection.querySelectorAll(".settings-provider-status-dot")).toHaveLength(0);
  expect(host.querySelector(".settings-provider-remove")).toBeNull();
  expect(button("Use API key")).toBeDefined();
  const advanced = host.querySelector<HTMLDetailsElement>(
    ".settings-provider-advanced",
  )!;
  expect(advanced.open).toBe(true);
  expect(advanced.textContent).toContain("Responses connection");

  await act(async () => host.querySelector<HTMLButtonElement>('.settings-detail-head button[aria-label="Back to Providers"]')!.click());
  expect(onViewChange).toHaveBeenCalledWith({ page: "providers" });
});

it("confirms before removing the provider", async () => {
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>(".settings-detail-head .settings-provider-delete")!.click());
  await act(async () => button("Delete provider")!.click());
  expect(api.removeProvider).toHaveBeenCalledWith("openai");
});

it("sets up Doubao Speech with one key, a default voice and a preview for each service", async () => {
  const provider = audioProviders[0]!;
  await render(vi.fn(), provider);
  expect(host.querySelector("#doubao-speech-preview")).toBeTruthy();
  expect(host.querySelector("#doubao-seed-preview")).toBeTruthy();
  // Keys saved apart before are reported, since saving here replaces both.
  expect(host.textContent).toContain("still use the two keys saved earlier");
  const header = host.querySelector(".settings-detail-head")!;
  const toggle = header.querySelector<HTMLInputElement>('[role="switch"]')!;
  expect(toggle.getAttribute("aria-label")).toBe(`Enable ${provider.name}`);
  expect(host.querySelector(".settings-provider-filters")).toBeNull();
  expect(host.querySelector(`#${provider.id}-api-key`)).toBeTruthy();
  expect(host.querySelector<HTMLSelectElement>("#volcengine-tts-voice-select")!.value).toBe("zh_female_vv_uranus_bigtts");
  await act(async () => toggle.click());
  expect(api.setProviderEnabled).toHaveBeenCalledWith(provider.id, false);
  await act(async () => header.querySelector<HTMLButtonElement>(".settings-provider-delete")!.click());
  expect(api.removeProvider).not.toHaveBeenCalled();
  await act(async () => button("Delete provider")!.click());
  expect(api.removeProvider).toHaveBeenCalledWith(provider.id);
});

it("puts the default model first and keeps hidden models behind a toggle", async () => {
  await render();
  expect(rows()).toEqual(["GPT-5", "GPT-4"]);
  expect(
    host
      .querySelector(".provider-model-default")
      ?.closest(".provider-model-row")?.textContent,
  ).toContain("GPT-5");
  await act(async () => button("Other models (1)")!.click());
  expect(rows()).toEqual(["GPT-5", "GPT-4", "GPT-3.5"]);
});

it("refreshes in the background and preserves the current list when a manual refresh fails", async () => {
  vi.useFakeTimers();
  const catalog = await api.getProviderModels();
  api.getProviderModels.mockResolvedValueOnce({ ...catalog, refreshingCatalog: true });
  await render();
  expect(rows()).toEqual(["GPT-5", "GPT-4"]);
  expect(button("Refresh models")!.disabled).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(button("Refresh models")!.disabled).toBe(false);
  api.refreshProviderModels.mockRejectedValueOnce(new Error("offline"));
  await act(async () => button("Refresh models")!.click());
  expect(api.refreshProviderModels).toHaveBeenCalledWith("openai");
  expect(rows()).toEqual(["GPT-5", "GPT-4"]);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Your existing models are still available");
  await act(async () => button("Refresh models")!.click());
  expect(api.refreshProviderModels).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("pauses background polling while the user saves model visibility", async () => {
  vi.useFakeTimers();
  const catalog = await api.getProviderModels();
  api.getProviderModels.mockClear();
  api.getProviderModels.mockResolvedValueOnce({ ...catalog, refreshingCatalog: true });
  let save!: (settings: ProviderModelSettings) => void;
  api.setProviderModelVisibility.mockImplementationOnce(() => new Promise((resolve) => { save = resolve; }));
  await render();
  // Each row's checkbox shows or hides its model without entering Edit.
  const visibility = () => host.querySelector<HTMLInputElement>('.provider-model-row input[type="checkbox"][aria-label="Enable GPT-4"]')!;
  await act(async () => visibility().click());
  expect(api.setProviderModelVisibility).toHaveBeenCalledWith("openai", ["gpt-4"], false);
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(api.getProviderModels).toHaveBeenCalledOnce();
  const saved = { ...catalog, models: catalog.models.map((model) => model.id === "gpt-4" ? { ...model, visible: false } : model) };
  api.getProviderModels.mockResolvedValueOnce(saved);
  await act(async () => save(saved));
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  // A model hidden here stays in place, unchecked, until the page changes.
  expect(visibility().checked).toBe(false);
  expect(host.textContent).toContain("Other models (1)");
  expect(api.getProviderModels).toHaveBeenCalledTimes(2);
});

it("lists a custom provider's models like a built-in one's and saves each change", async () => {
  const customModel = (id: string, usages: CustomProviderModel["usages"] = { language: true }): CustomProviderModel => ({
    id, name: id, api: "openai-completions", contextWindow: 128_000, maxTokens: 16_384, reasoning: false, supportsImages: false, usages,
  });
  const relay: CustomProviderDetails = {
    id: "custom:relay", name: "Relay", baseUrl: "https://relay.example/v1", api: "openai-completions", authentication: "api_key",
    models: [customModel("chat-a"), customModel("chat-b"), customModel("embed-x", {})], hiddenModelIds: ["chat-b", "embed-x"],
  };
  api.discoverCustomProviderModels.mockResolvedValue({ models: [customModel("chat-a"), customModel("new-chat", {}), customModel("new-embedding", {})] });
  function Page() {
    const [settings, setSettings] = useState(relay);
    return <div className="settings-body"><CustomProviderModels settings={settings} onSaved={setSettings} /></div>;
  }
  await act(async () => root.render(<Page />));
  expect(rows()).toEqual(["chat-a"]);
  const saved = () => api.saveCustomProvider.mock.lastCall![0];

  // Refreshing lists new models hidden; a chat model gets its use from its name.
  await act(async () => button("Refresh models")!.click());
  expect(api.discoverCustomProviderModels).toHaveBeenCalledWith(expect.objectContaining({ providerId: "custom:relay", baseUrl: relay.baseUrl }));
  expect(api.saveCustomProvider.mock.lastCall![1]).toBe("custom:relay");
  expect(saved()).not.toHaveProperty("apiKey");
  expect(saved().models!.find((model) => model.id === "new-chat")?.usages).toEqual({ language: true });
  expect(saved().models!.find((model) => model.id === "new-embedding")?.usages).toEqual({});
  expect(saved().hiddenModelIds).toEqual(["chat-b", "embed-x", "new-chat", "new-embedding"]);
  expect(host.textContent).toContain("Found 2 new models.");
  expect(rows()).toEqual(["chat-a", "chat-b", "embed-x", "new-chat", "new-embedding"]);

  // A model without a use is set up from its row, which shows it.
  const embed = [...host.querySelectorAll(".provider-model-row")].find((row) => row.textContent?.includes("embed-x"))!;
  expect(embed.querySelector<HTMLInputElement>("input[type=checkbox]")!.disabled).toBe(true);
  await act(async () => [...embed.querySelectorAll("button")].find((item) => item.textContent === "Set use")!.click());
  const language = [...host.querySelectorAll(".custom-provider-model-settings label")].find((label) => label.textContent === "Language")!;
  await act(async () => language.querySelector("input")!.click());
  await act(async () => button("Save")!.click());
  expect(saved().models!.find((model) => model.id === "embed-x")?.usages).toEqual({ language: true });
  expect(saved().hiddenModelIds).not.toContain("embed-x");

  // A typed ID is added shown, as a language model.
  await act(async () => button("Add model")!.click());
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Model ID"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "typed-model");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => input.form!.requestSubmit());
  expect(saved().models![0]).toMatchObject({ id: "typed-model", usages: { language: true } });
  expect(saved().hiddenModelIds).not.toContain("typed-model");
  expect(host.querySelector('input[aria-label="Model ID"]')).toBeNull();
});
