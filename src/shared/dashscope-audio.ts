import type { AudioModelCapabilities, AudioVoice } from "./audio.js";
import type { CustomAudioModelSettings } from "./contracts.js";
import { dashscopeWorkspaceUrl } from "./dashscope-video.js";

export const DASHSCOPE_AUDIO_VOICES: readonly AudioVoice[] = [
  { id: "longanlingxin_v3.1", name: "龙安灵心 · Long An Lingxin" },
  { id: "xunanchuan_v3.1", name: "许南川 · Xu Nanchuan" },
  { id: "longanhuan_v3.1", name: "龙安欢 · Long An Huan" },
  { id: "longanfengyue_v3.1", name: "龙安风悦 · Long An Fengyue" },
];

const speech: AudioModelCapabilities = {
  produces: ["speech"], readsText: true, supportsSpeaker: true, supportsSSML: true,
  supportsStyle: true, supportsPitch: true, supportsVolume: true,
  languages: ["zh", "en", "fr", "de", "ja", "ko", "ru", "pt", "th", "id", "vi", "es", "it", "ms", "fil", "ar"],
  formats: ["mp3", "wav"], sampleRates: [8000, 16000, 22050, 24000, 44100, 48000],
};

export const DASHSCOPE_AUDIO_MODELS = [
  { id: "qwen-audio-3.1-tts-plus", name: "Qwen Audio 3.1 TTS Plus", protocol: "dashscope-tts", capabilities: speech },
  { id: "qwen-audio-3.1-tts-flash", name: "Qwen Audio 3.1 TTS Flash", protocol: "dashscope-tts", capabilities: speech },
  { id: "qwen-audio-3.1-tts-next", name: "Qwen Audio 3.1 Next", protocol: "dashscope-audio-generation", capabilities: {
    produces: ["sound-effect"], formats: ["wav", "mp3"], sampleRates: [8000, 16000, 24000, 44100, 48000], channels: [1, 2], maxTextCharacters: 3000,
  } },
] satisfies Array<{ id: string; name: string; protocol: CustomAudioModelSettings["protocol"]; capabilities: AudioModelCapabilities }>;

export function dashscopeAudioModel(id: string, protocol: CustomAudioModelSettings["protocol"]) {
  return DASHSCOPE_AUDIO_MODELS.find((model) => model.id === id && model.protocol === protocol);
}

export function dashscopeAudioWorkspaceUrl(value: string): string {
  const endpoint = dashscopeWorkspaceUrl(value);
  if (!/\.(?:cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com$/.test(new URL(endpoint).hostname)) {
    throw new Error("Use an Alibaba Model Studio Beijing or Singapore workspace endpoint for these audio presets.");
  }
  return endpoint;
}
