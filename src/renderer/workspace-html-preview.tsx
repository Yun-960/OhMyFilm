import { parse, parseFragment, serialize, type DefaultTreeAdapterMap } from "parse5";
import { useEffect, useState } from "react";
import type { WorkspaceFileContent } from "../shared/contracts.js";
import { getWorkspaceAsset, getWorkspaceFile } from "./api.js";
import { HighlightedCode } from "./highlighted-code.js";
import { t } from "./i18n.js";
import { Button } from "./ui/index.js";
import "./workspace-html-preview.css";

type Child = DefaultTreeAdapterMap["childNode"];
type Element = DefaultTreeAdapterMap["element"];
const policy = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'";
const removedTags = new Set(["script", "iframe", "frame", "object", "embed", "applet", "base", "form", "template", "portal", "svg", "math"]);
const imageType = /^image\/(?:png|gif|jpeg|webp|avif|bmp)$/i;
type HtmlResource = (path: string, type: "image" | "style") => Promise<string | undefined>;

export const isWorkspaceHtml = (path: string) => /\.html?$/i.test(path);

export function WorkspaceHtmlPreview({ projectId, file, revision }: { projectId?: string; file: WorkspaceFileContent; revision: number }) {
  const [showSource, setShowSource] = useState(false);
  const [rendered, setRendered] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (showSource) return;
    const controller = new AbortController();
    setRendered(undefined);
    setFailed(false);
    const read: HtmlResource | undefined = projectId ? async (path, type) => {
      controller.signal.throwIfAborted();
      try {
        if (type === "style") {
          const resource = await getWorkspaceFile(projectId, path);
          return !resource.binary && resource.size <= 128_000 ? resource.content : undefined;
        }
        const resource = await getWorkspaceAsset(projectId, path, controller.signal);
        return imageType.test(resource.type) && resource.size <= 1_500_000 ? dataUrl(resource) : undefined;
      } catch { return undefined; }
    } : undefined;
    void previewHtml(file.path, file.content ?? "", read).then((html) => {
      if (!controller.signal.aborted) setRendered(html);
    }, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [file.path, file.content, projectId, revision, showSource]);
  return <div className="workspace-html-preview">
    <div className="workspace-html-actions" role="group" aria-label={t("workspace.htmlDisplay")}>
      <Button size="sm" aria-pressed={!showSource} onClick={() => setShowSource(false)}>{t("workspace.htmlPreview")}</Button>
      <Button size="sm" aria-pressed={showSource} onClick={() => setShowSource(true)}>{t("workspace.htmlSource")}</Button>
    </div>
    {showSource ? <HighlightedCode path={file.path} content={file.content ?? ""} />
      : rendered !== undefined ? <iframe title={t("workspace.htmlPreview")} sandbox="" referrerPolicy="no-referrer" srcDoc={rendered} />
        : <p role={failed ? "alert" : "status"}>{t(failed ? "workspace.htmlPreviewFailed" : "workspace.loadingPreview")}</p>}
  </div>;
}

export async function previewHtml(path: string, text: string, read?: HtmlResource): Promise<string> {
  const parsed = parse(text, { scriptingEnabled: false });
  let pending = 0;
  let resourceBytes = 0;
  const resources = new Map<string, Promise<string | undefined>>();
  const load = async (value: string, type: "image" | "style") => {
    const local = resourcePath(path, value, type);
    if (!local || !read) return undefined;
    const key = `${type}:${local}`;
    const existing = resources.get(key);
    if (existing) return existing;
    if (pending >= 24) return undefined;
    pending += 1;
    const promise = read(local, type).then((value) => {
      if (!value || resourceBytes + value.length > 7_000_000) return undefined;
      resourceBytes += value.length;
      return value;
    });
    resources.set(key, promise);
    return promise;
  };
  for (const node of elements(parsed.childNodes)) {
    const parent = node.parentNode;
    if (!parent) continue;
    if (removedTags.has(node.tagName) || (node.tagName === "meta" && node.attrs.some((attribute) => attribute.name === "http-equiv"))) {
      parent.childNodes = parent.childNodes.filter((child) => child !== node);
      continue;
    }
    const src = node.attrs.find((attribute) => attribute.name === "src")?.value;
    const href = node.attrs.find((attribute) => attribute.name === "href")?.value;
    if (node.tagName === "link") {
      const isStyle = node.attrs.some((attribute) => attribute.name === "rel" && attribute.value.toLowerCase() === "stylesheet");
      const css = isStyle && href ? await load(href, "style") : undefined;
      // The parser keeps element contents as a text node. Escape a raw closing style tag on serialization.
      if (css) {
        node.tagName = node.nodeName = "style";
        node.attrs = [];
        node.childNodes = [{ nodeName: "#text", value: css.replace(/<\/style/gi, "<\\/style"), parentNode: node }];
      } else parent.childNodes = parent.childNodes.filter((child) => child !== node);
      continue;
    }
    node.attrs = node.attrs.filter(({ name, value }) => !/^on/i.test(name) && !["src", "srcset", "srcdoc", "action", "formaction", "ping", "background", "poster", "target", "download"].includes(name)
      && (name !== "href" || /^#[a-zA-Z0-9_-]+$/.test(value)));
    if (node.tagName !== "img" || !src) continue;
    const data = /^data:image\/(?:png|gif|jpeg|webp|avif|bmp);base64,[a-zA-Z0-9+/=]+$/i.test(src) ? src : await load(src, "image");
    if (data) node.attrs.push({ name: "src", value: data });
  }
  const head = elements(parsed.childNodes).find((node) => node.tagName === "head");
  if (head) head.childNodes.unshift(...parseFragment(`<meta http-equiv="Content-Security-Policy" content="${policy}">`).childNodes);
  return serialize(parsed);
}

function elements(nodes: readonly Child[]): Element[] {
  const result: Element[] = [], queue = [...nodes];
  while (queue.length) {
    const node = queue.pop()!;
    if (!("tagName" in node)) continue;
    result.push(node);
    if (!removedTags.has(node.tagName)) for (const child of node.childNodes) queue.push(child);
  }
  return result;
}

function resourcePath(document: string, address: string, type: "image" | "style"): string | undefined {
  let value: string;
  try { value = decodeURIComponent(address.split(/[?#]/, 1)[0] ?? "").trim(); } catch { return undefined; }
  if (!value || /^(?:\/|\\)|[\u0000-\u001f:\\]/.test(value)) return undefined;
  const parts = document.split("/").slice(0, -1);
  for (const part of value.split("/")) {
    if (!part || part === ".") continue;
    if (part !== "..") { parts.push(part); continue; }
    if (!parts.length) return undefined;
    parts.pop();
  }
  const path = parts.join("/");
  return (type === "style" ? /\.css$/i : /\.(png|gif|jpe?g|webp|avif|bmp)$/i).test(path) ? path : undefined;
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Cannot read image"));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
