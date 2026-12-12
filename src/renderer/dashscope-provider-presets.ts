import type { CustomProviderPreset, SaveCustomProviderRequest } from "../shared/contracts.js";
import { t } from "./i18n.js";

export const DASHSCOPE_PROVIDER_PRESETS = {
  dashscope: {
    kind: "video",
    name: "providers.dashscopeName",
    description: "providers.dashscopeDescription",
    hint: "customProvider.dashscopeHint",
    keywords: ["万相", "Wan", "HappyWan"],
  },
  "dashscope-audio": {
    kind: "audio",
    name: "providers.dashscopeAudioName",
    description: "providers.dashscopeAudioDescription",
    hint: "customProvider.dashscopeAudioHint",
    keywords: ["千问", "Qwen", "配音", "音效", "TTS"],
  },
} as const;

export type DashScopeProviderPreset = keyof typeof DASHSCOPE_PROVIDER_PRESETS;

export function isDashScopeProviderPreset(preset: CustomProviderPreset | undefined): preset is DashScopeProviderPreset {
  return preset === "dashscope" || preset === "dashscope-audio";
}

export function dashScopeProviderSetup(preset: DashScopeProviderPreset): SaveCustomProviderRequest {
  return { name: t(DASHSCOPE_PROVIDER_PRESETS[preset].name), baseUrl: "", api: "openai-completions", authentication: "api_key", preset };
}
