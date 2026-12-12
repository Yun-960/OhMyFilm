import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import path from "node:path";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { DOMParser, type Document } from "@xmldom/xmldom";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { Type } from "typebox";
import { fromBufferPromise, type Entry } from "yauzl";
import type { ProjectState } from "../shared/contracts.js";
import { findEpisodeRanges, isFilmScript } from "../shared/film-script.js";
import type { ProjectManager } from "./projects.js";
import { resolveWorkspaceEntry } from "./workspace.js";

const maxText = 2 * 1024 * 1024;
const maxArchive = 24 * 1024 * 1024;
const projectPath = Type.String({ minLength: 1, maxLength: 1024 });
const textExtensions = new Set([".txt", ".md", ".markdown", ".fountain", ".screenplay", ".html", ".htm", ".xhtml", ".fb2"]);
const archiveExtensions = new Set([".epub", ".kepub", ".docx"]);
const blockTags = new Set(["address", "article", "aside", "blockquote", "br", "dd", "div", "dl", "dt", "figcaption", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "li", "p", "pre", "section", "tr", "subtitle", "title"]);
const omittedTags = new Set(["script", "style", "head", "form", "iframe", "svg", "nav", "template"]);

export function createFilmScriptTools(project: ProjectState, projects: Pick<ProjectManager, "addGeneratedAsset">): ToolDefinition[] {
  return [defineTool({
    name: "split_film_episodes", label: "Split a screenplay into episodes",
    description: "Identify numbered English or Chinese episode headings in project TXT, Markdown or Fountain. Returns episode titles and their exact source line ranges. Optionally save those sections as separate project text assets, preserving the original file.",
    parameters: Type.Object({ path: projectPath, saveSections: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
    execute: async (_callId, request, signal) => {
      const { absolutePath, relativePath } = await resolveWorkspaceEntry(project.workspacePath, request.path);
      if (!isFilmScript(relativePath)) throw new Error("Choose a TXT, Markdown or Fountain screenplay.");
      const text = utf8(await readFile(absolutePath, maxText, signal));
      const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
      const episodes = findEpisodeRanges(lines);
      if (!episodes.length) throw new Error("Add numbered episode headings such as ‘EPISODE 1’ or ‘第1集：开场’.");
      if (episodes.length > 100) throw new Error("Split a screenplay with at most 100 episodes per call.");
      if (!request.saveSections) return result({ path: relativePath, episodes });
      const prefix = `screenplay-${randomUUID()}`;
      const extension = path.extname(relativePath).toLowerCase() === ".fountain" ? ".fountain" : ".txt";
      const outputs = [];
      for (const [index, episode] of episodes.entries()) {
        signal?.throwIfAborted();
        const output = await projects.addGeneratedAsset(project.id, `${prefix}-${index + 1}${extension}`, Buffer.from(lines.slice(episode.startLine - 1, episode.endLine).join("\n")));
        outputs.push({ ...episode, path: output });
      }
      return result({ path: relativePath, episodes: outputs });
    },
  }), defineTool({
    name: "convert_film_source_text", label: "Extract text for screenplay adaptation",
    description: "Extract readable text from a project DOCX, EPUB, KEPUB, HTML, FB2, Markdown or UTF-8 TXT file into a newly saved UTF-8 TXT or Markdown asset. EPUB follows the book's spine. Original formatting, illustrations, PDF and encrypted ebooks are outside the supported formats.",
    parameters: Type.Object({ path: projectPath, format: Type.Optional(Type.Union([Type.Literal("txt"), Type.Literal("md")])) }, { additionalProperties: false }),
    execute: async (_callId, { path: input, format = "txt" }, signal) => {
      const { absolutePath, relativePath } = await resolveWorkspaceEntry(project.workspacePath, input);
      const extension = path.extname(relativePath).toLowerCase();
      if (!textExtensions.has(extension) && !archiveExtensions.has(extension)) throw new Error("Choose a DOCX, EPUB, KEPUB, HTML, FB2, Markdown or TXT file.");
      const archive = archiveExtensions.has(extension);
      const data = await readFile(absolutePath, archive ? maxArchive : maxText, signal);
      const markdown = format === "md";
      const text = archive
        ? await archiveText(data, extension, markdown, signal)
        : [".html", ".htm", ".xhtml", ".fb2"].includes(extension) ? htmlText(utf8(data), markdown) : utf8(data).replace(/^\uFEFF/, "").trim();
      if (!text.trim()) throw new Error("The source contains no readable text.");
      if (Buffer.byteLength(text) > maxText) throw new Error("Extract up to 2 MiB of text at a time.");
      signal?.throwIfAborted();
      const output = await projects.addGeneratedAsset(project.id, `adaptation-source-${randomUUID()}.${format}`, Buffer.from(`${text}\n`));
      return result({ path: output, source: relativePath, characters: text.length });
    },
  })];
}

async function readFile(file: string, limit: number, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  const handle = await open(file, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !stat.size || stat.size > limit) throw new Error(`Choose a nonempty project file up to ${limit / 1024 / 1024} MiB.`);
    const data = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < data.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw new Error("The source file changed while it was being read.");
      offset += bytesRead;
    }
    return data;
  } finally { await handle.close(); }
}

async function archiveText(data: Buffer, extension: string, markdown: boolean, signal?: AbortSignal): Promise<string> {
  const zip = await fromBufferPromise(data, { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true });
  let total = 0;
  const entries = new Map<string, Entry>();
  try {
    if (zip.entryCount > 8000) throw new Error("The document has too many ZIP members.");
    for await (const entry of zip.eachEntry()) {
      signal?.throwIfAborted();
      if (entries.has(entry.fileName)) throw new Error("The document contains duplicate members.");
      entries.set(entry.fileName, entry);
    }
    const read = async (name: string) => {
      signal?.throwIfAborted();
      const entry = entries.get(name);
      if (!entry || entry.uncompressedSize > 4 * maxText || (total += entry.uncompressedSize) > 12 * maxText) throw new Error("The document has a missing or oversized text section.");
      const stream = await zip.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        signal?.throwIfAborted();
        chunks.push(chunk);
      }
      return utf8(Buffer.concat(chunks));
    };
    if (extension === ".docx") {
      const document = xml(await read("word/document.xml"));
      return tags(document, "p").map((paragraph) => {
        const text = [...paragraph.getElementsByTagNameNS("*", "t")].map((run) => run.textContent ?? "").join("");
        const style = [...paragraph.getElementsByTagNameNS("*", "pStyle")][0]?.getAttributeNS(paragraph.namespaceURI ?? "", "val");
        const level = /^Heading([1-6])$/i.exec(style ?? "")?.[1];
        return markdown && level && text ? `${"#".repeat(Number(level))} ${text}` : text;
      }).join("\n\n").trim();
    }
    const root = tags(xml(await read("META-INF/container.xml")), "rootfile")[0]?.getAttribute("full-path");
    if (!root) throw new Error("The EPUB has no package document.");
    const packageDoc = xml(await read(root));
    const manifest = new Map(tags(packageDoc, "item").map((item) => [item.getAttribute("id"), item]));
    const text: string[] = [];
    let resultLength = 0;
    for (const part of tags(packageDoc, "itemref")) {
      if (part.getAttribute("linear") === "no") continue;
      const item = manifest.get(part.getAttribute("idref"));
      if (item?.getAttribute("properties")?.split(/\s+/).includes("nav")) continue;
      const href = item?.getAttribute("href");
      if (!href) throw new Error("An EPUB spine item has no chapter file.");
      const chapter = htmlText(await read(bookEntry(root, href)), markdown);
      resultLength += chapter.length;
      if (resultLength > maxText) throw new Error("Extract up to 2 MiB of text at a time.");
      if (chapter) text.push(chapter);
    }
    return text.join("\n\n");
  } finally { zip.close(); }
}

function bookEntry(base: string, href: string): string {
  const local = decodeURIComponent(href.split(/[?#]/, 1)[0] ?? "");
  if (!local || /^\/|[:\\\u0000]/.test(local)) throw new Error("An EPUB chapter refers outside the book.");
  const entry = path.posix.normalize(path.posix.join(path.posix.dirname(base), local));
  if (entry === ".." || entry.startsWith("../")) throw new Error("An EPUB chapter refers outside the book.");
  return entry;
}

function xml(text: string): Document {
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(text)) throw new Error("Document type and entity declarations are unsupported.");
  return new DOMParser().parseFromString(text, "application/xml");
}

const tags = (document: Document, name: string) => [...document.getElementsByTagNameNS("*", name)];
const utf8 = (data: Buffer) => new TextDecoder("utf-8", { fatal: true }).decode(data);

function htmlText(source: string, markdown: boolean): string {
  type Node = DefaultTreeAdapterMap["childNode"];
  const pieces: string[] = [];
  const queued: Array<Node | string> = parse(source, { scriptingEnabled: false }).childNodes.slice().reverse();
  while (queued.length) {
    const node = queued.pop()!;
    if (typeof node === "string") pieces.push(node);
    else if ("tagName" in node && !omittedTags.has(node.tagName)) {
      if (blockTags.has(node.tagName)) {
        const level = /^h([1-6])$/.exec(node.tagName)?.[1];
        pieces.push("\n\n", markdown && level ? `${"#".repeat(Number(level))} ` : "");
        queued.push("\n\n");
      }
      for (const child of node.childNodes.slice().reverse()) queued.push(child);
    } else if ("value" in node && node.nodeName === "#text") pieces.push(node.value.replace(/\s+/g, " "));
  }
  return pieces.join("").replace(/ +/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

const result = (details: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text: JSON.stringify(details) }],
  details,
});
