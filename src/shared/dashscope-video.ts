export const DASHSCOPE_WORKSPACE_EXAMPLE = "https://<workspace-id>.cn-beijing.maas.aliyuncs.com/api/v1";

export const DASHSCOPE_VIDEO_MODELS = [
  { id: "wan3.0-video", name: "Wan 3.0 Video" },
  { id: "wan3.0-video-prime", name: "Wan 3.0 Video Prime" },
  { id: "happywan", name: "HappyWan" },
  { id: "happywan-prime", name: "HappyWan Prime" },
] as const;

const happyWanUs = { id: "happywan-prime-us", name: "HappyWan Prime US" } as const;

export function isHappyWanVideoModel(id: string): boolean {
  return id === "happywan" || id === "happywan-prime" || id === happyWanUs.id;
}

export function isDashScopeVideoModel(id: string): boolean {
  return DASHSCOPE_VIDEO_MODELS.some((model) => model.id === id) || id === happyWanUs.id;
}

export function dashscopeVideoModels(baseUrl: string) {
  if (new URL(dashscopeWorkspaceUrl(baseUrl)).hostname.split(".")[1] !== "us-east-1") return DASHSCOPE_VIDEO_MODELS;
  return [...DASHSCOPE_VIDEO_MODELS.filter(({ id }) => !isHappyWanVideoModel(id)), happyWanUs];
}

export function dashscopeVideoWorkspaceUrl(value: string, modelId: string): string {
  const url = dashscopeWorkspaceUrl(value);
  if (modelId === happyWanUs.id && new URL(url).hostname.split(".")[1] !== "us-east-1") {
    throw new Error("Use a Virginia (us-east-1) workspace URL for HappyWan Prime US.");
  }
  return url;
}

export function dashscopeWorkspaceUrl(value: string): string {
  let url: URL | undefined;
  try { url = new URL(value); } catch { /* Report the same input error below. */ }
  const pathname = url?.pathname.replace(/\/+$/, "");
  if (!url || url.protocol !== "https:" || !/^[a-z0-9-]+\.[a-z0-9-]+\.maas\.aliyuncs\.com$/.test(url.hostname)
    || url.port || url.username || url.password || url.search || url.hash || !["", "/api/v1"].includes(pathname ?? "")) {
    throw new Error("Use the HTTPS Alibaba Model Studio workspace URL (ending in .maas.aliyuncs.com/api/v1).");
  }
  return `${url.origin}/api/v1`;
}
