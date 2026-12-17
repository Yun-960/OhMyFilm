import { createHash } from "node:crypto";
import { mapConcurrent } from "./map-concurrent.js";
import type { Dirent } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { WorkspaceFile, WorkspaceFileContent } from "../shared/contracts.js";
import { mediaFileInfo as workspaceMediaInfo } from "../shared/media-files.js";
import { CONVERSATION_REFERENCES_DIRECTORY, PROJECT_DATA_DIRECTORY, PROJECT_MEDIA_DIRECTORY, PROJECT_PLUGINS_DIRECTORY } from "../shared/project-layout.js";
import { readAssetMetadata } from "./asset-metadata.js";

const IGNORED_DIRECTORIES = new Set([".git", PROJECT_DATA_DIRECTORY, "build", "dist", "node_modules", "out"]);
export const MAX_WORKSPACE_FILE_BYTES = 256 * 1024;
export const MAX_LARGE_TEXT_FILE_BYTES = 8 * 1024 * 1024;

export interface WorkspaceTextSlice extends WorkspaceFileContent {
  revision?: string;
  totalLines?: number;
  startLine?: number;
  endLine?: number;
  hasMore?: boolean;
  charOffset?: number;
  totalChars?: number;
}

export interface WorkspaceTextMatch {
  path: string;
  line: number;
  column: number;
  text: string;
}

export interface SearchWorkspaceFilesOptions {
  query: string;
  regex?: boolean;
  caseSensitive?: boolean;
  directory?: string;
  fileQuery?: string;
  maxMatches?: number;
  filterPath?: (relativePath: string) => boolean;
  signal?: AbortSignal;
}

export function workspaceTextRevision(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export class WorkspaceError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

/** With a directory, list only its immediate children; omission retains the complete asset/search index. */
export async function listWorkspaceFiles(workspacePath: string, directory?: string): Promise<WorkspaceFile[]> {
  const files: WorkspaceFile[] = [];
  if (directory === undefined) await visit(workspacePath, "", files);
  else {
    const normalized = directory.replaceAll("\\", "/");
    if (excludedDirectory(normalized)) throw new WorkspaceError("Directory is excluded from the file browser");
    const absolute = await resolveWorkspaceDirectory(workspacePath, normalized);
    files.push(...await directoryEntries(absolute, normalized));
  }
  const metadata = await readAssetMetadata(workspacePath);
  for (const file of files) {
    if (file.directory) continue;
    const prompt = metadata.prompts[file.path];
    if (prompt) file.prompt = prompt;
    const previewPath = metadata.previews[file.path];
    if (previewPath) file.previewPath = previewPath;
    if (metadata.origins[file.path]) file.origin = metadata.origins[file.path];
    if (metadata.purposes[file.path]) file.purpose = metadata.purposes[file.path];
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

export async function readWorkspaceFile(workspacePath: string, requestedPath: string): Promise<WorkspaceFileContent> {
  const { absolutePath, relativePath } = await resolveWorkspaceEntry(workspacePath, requestedPath);
  const fileStat = await stat(absolutePath);
  if (!fileStat.isFile()) throw new WorkspaceError("Path is not a file");

  const handle = await open(absolutePath, "r");
  try {
    const length = Math.min(fileStat.size, MAX_WORKSPACE_FILE_BYTES);
    const bytes = Buffer.alloc(length);
    const { bytesRead } = await handle.read(bytes, 0, length, 0);
    const content = bytes.subarray(0, bytesRead);
    const truncated = fileStat.size > MAX_WORKSPACE_FILE_BYTES;
    let text: string | undefined;
    if (!content.includes(0)) {
      try {
        // Streaming leaves an incomplete final character pending; fatal decoding still rejects invalid bytes.
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content, { stream: truncated });
      } catch {
        // Invalid UTF-8 is presented as binary.
      }
    }
    const binary = text === undefined;
    return {
      path: relativePath,
      size: fileStat.size,
      binary,
      ...(!binary ? { content: text } : {}),
      ...(truncated ? { truncated: true } : {}),
    };
  } finally {
    await handle.close();
  }
}

/**
 * Reads a full UTF-8 workspace file up to `MAX_LARGE_TEXT_FILE_BYTES` (8 MiB).
 * Returns `binary: true` if invalid UTF-8 or NUL-containing, or `tooLarge: true` above the limit.
 */
export async function readWorkspaceFullText(
  workspacePath: string,
  requestedPath: string,
): Promise<{ path: string; absolutePath: string; size: number; binary: boolean; tooLarge?: boolean; content?: string; revision?: string }> {
  const { absolutePath, relativePath } = await resolveWorkspaceEntry(workspacePath, requestedPath);
  const fileStat = await stat(absolutePath);
  if (!fileStat.isFile()) throw new WorkspaceError("Path is not a file");
  if (fileStat.size > MAX_LARGE_TEXT_FILE_BYTES) {
    return { path: relativePath, absolutePath, size: fileStat.size, binary: false, tooLarge: true };
  }
  const handle = await open(absolutePath, "r");
  try {
    const bytes = Buffer.alloc(fileStat.size);
    let offset = 0;
    while (offset < fileStat.size) {
      const { bytesRead } = await handle.read(bytes, offset, fileStat.size - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    const slice = bytes.subarray(0, offset);
    let text: string | undefined;
    if (!slice.includes(0)) {
      try {
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(slice);
      } catch {
        // Invalid UTF-8 is treated as binary.
      }
    }
    if (text === undefined) return { path: relativePath, absolutePath, size: fileStat.size, binary: true };
    return { path: relativePath, absolutePath, size: fileStat.size, binary: false, content: text, revision: workspaceTextRevision(text) };
  } finally {
    await handle.close();
  }
}

/**
 * Reads a UTF-8 workspace file with optional 1-based line paging (or character offset for minified
 * single-line files), always supplying the full-file SHA-256 `revision` up to 8 MiB so large
 * text files can be safely inspected and patched via `patch_project_file`.
 */
export async function readWorkspaceTextFile(
  workspacePath: string,
  requestedPath: string,
  options: { startLine?: number; endLine?: number; charOffset?: number; maxChunkBytes?: number } = {},
): Promise<WorkspaceTextSlice> {
  const maxChunkBytes = options.maxChunkBytes ?? MAX_WORKSPACE_FILE_BYTES;
  const full = await readWorkspaceFullText(workspacePath, requestedPath);
  if (full.tooLarge) return readWorkspaceFile(workspacePath, requestedPath);
  if (full.binary || full.content === undefined) {
    return { path: full.path, size: full.size, binary: true };
  }
  const text = full.content;
  const revision = full.revision!;
  const lines = text === "" ? [] : text.split(/\r?\n/);
  const totalLines = lines.length;
  const ranged = options.startLine !== undefined || options.endLine !== undefined;

  if (options.charOffset !== undefined) {
    if (!Number.isSafeInteger(options.charOffset) || options.charOffset < 0) {
      throw new WorkspaceError("charOffset must be a non-negative integer");
    }
    const chunk = sliceUtf8Prefix(text.slice(options.charOffset), maxChunkBytes);
    const nextOffset = options.charOffset + chunk.length;
    const hasMore = nextOffset < text.length;
    return {
      path: full.path,
      size: full.size,
      binary: false,
      content: chunk,
      revision,
      totalLines,
      charOffset: options.charOffset,
      totalChars: text.length,
      ...(hasMore ? { truncated: true, hasMore: true } : { hasMore: false }),
    };
  }

  if (!ranged && Buffer.byteLength(text, "utf8") <= maxChunkBytes) {
    return {
      path: full.path,
      size: full.size,
      binary: false,
      content: text,
      revision,
      totalLines,
      startLine: totalLines ? 1 : 0,
      endLine: totalLines,
      hasMore: false,
    };
  }

  const startLine = options.startLine ?? 1;
  const requestedEnd = options.endLine ?? totalLines;
  if (!Number.isSafeInteger(startLine) || startLine < 1) {
    throw new WorkspaceError("startLine must be a positive integer");
  }
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < startLine) {
    throw new WorkspaceError("endLine must be greater than or equal to startLine");
  }
  if (totalLines === 0 || startLine > totalLines) {
    return {
      path: full.path,
      size: full.size,
      binary: false,
      content: "",
      revision,
      totalLines,
      startLine,
      endLine: Math.min(requestedEnd, totalLines),
      hasMore: false,
    };
  }

  const limitEnd = Math.min(requestedEnd, totalLines);
  const picked: string[] = [];
  let usedBytes = 0;
  let actualEnd = startLine - 1;
  let hitChunkLimit = false;
  for (let lineNumber = startLine; lineNumber <= limitEnd; lineNumber++) {
    const lineText = lines[lineNumber - 1]!;
    const lineBytes = Buffer.byteLength(lineText, "utf8") + (picked.length ? 1 : 0);
    if (picked.length > 0 && usedBytes + lineBytes > maxChunkBytes) {
      hitChunkLimit = true;
      break;
    }
    if (picked.length === 0 && lineBytes > maxChunkBytes) {
      picked.push(sliceUtf8Prefix(lineText, maxChunkBytes));
      actualEnd = lineNumber;
      hitChunkLimit = true;
      break;
    }
    picked.push(lineText);
    usedBytes += lineBytes;
    actualEnd = lineNumber;
  }
  const hasMore = hitChunkLimit || actualEnd < totalLines;
  return {
    path: full.path,
    size: full.size,
    binary: false,
    content: picked.join("\n"),
    revision,
    totalLines,
    startLine,
    endLine: actualEnd,
    ...(hitChunkLimit || (!ranged && hasMore) ? { truncated: true } : {}),
    hasMore,
  };
}

function sliceUtf8Prefix(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(text.slice(0, mid), "utf8") <= maxBytes) low = mid;
    else high = mid - 1;
  }
  // Avoid splitting a UTF-16 surrogate pair.
  if (low > 0) {
    const code = text.charCodeAt(low - 1);
    if (code >= 0xd800 && code <= 0xdbff) low -= 1;
  }
  return text.slice(0, low);
}

/** Full-text search across visible text files in the workspace. */
export async function searchWorkspaceFiles(
  workspacePath: string,
  options: SearchWorkspaceFilesOptions,
): Promise<{ matches: WorkspaceTextMatch[]; truncated: boolean; filesSearched: number }> {
  const { query, regex = false, caseSensitive = false, directory, fileQuery, maxMatches = 200, filterPath, signal } = options;
  if (!query) throw new WorkspaceError("Search query must not be empty");
  let pattern: RegExp | undefined;
  if (regex) {
    try {
      pattern = new RegExp(query, caseSensitive ? "g" : "gi");
    } catch (cause) {
      throw new WorkspaceError(`Invalid regular expression: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  const needle = caseSensitive ? query : query.toLowerCase();
  const normalizedDirectory = directory?.replaceAll("\\", "/").replace(/\/+$/, "");
  if (normalizedDirectory) await resolveWorkspaceDirectory(workspacePath, normalizedDirectory);
  const allFiles = await listWorkspaceFiles(workspacePath);
  const fileFilter = fileQuery?.toLowerCase();
  const candidates = allFiles.filter((entry) =>
    !entry.directory &&
    !entry.mediaType &&
    entry.size > 0 &&
    entry.size <= MAX_LARGE_TEXT_FILE_BYTES &&
    (!normalizedDirectory || entry.path.startsWith(`${normalizedDirectory}/`)) &&
    (!fileFilter || entry.path.toLowerCase().includes(fileFilter)) &&
    (!filterPath || filterPath(entry.path)),
  );
  const matches: WorkspaceTextMatch[] = [];
  let truncated = false;
  let filesSearched = 0;
  const perFile = await mapConcurrent(candidates, 6, async (entry) => {
    signal?.throwIfAborted();
    const loaded = await readWorkspaceFullText(workspacePath, entry.path).catch(() => undefined);
    if (!loaded || loaded.binary || loaded.tooLarge || loaded.content === undefined) return { searched: false, found: [] as WorkspaceTextMatch[] };
    const found: WorkspaceTextMatch[] = [];
    const lines = loaded.content.split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!;
      let column = -1;
      if (pattern) {
        pattern.lastIndex = 0;
        const matched = pattern.exec(line);
        if (matched) column = matched.index + 1;
      } else {
        const idx = (caseSensitive ? line : line.toLowerCase()).indexOf(needle);
        if (idx >= 0) column = idx + 1;
      }
      if (column > 0) {
        found.push({
          path: loaded.path,
          line: index + 1,
          column,
          text: line.length > 300 ? `${line.slice(0, 300)}…` : line,
        });
        if (found.length >= maxMatches + 1) break;
      }
    }
    return { searched: true, found };
  });
  for (const item of perFile) {
    if (item.searched) filesSearched += 1;
    for (const match of item.found) {
      if (matches.length >= maxMatches) {
        truncated = true;
        break;
      }
      matches.push(match);
    }
    if (truncated) break;
  }
  return { matches, truncated, filesSearched };
}

export async function validateWorkspaceFile(workspacePath: string, requestedPath: string): Promise<string> {
  const { relativePath } = await resolveWorkspaceFile(workspacePath, requestedPath);
  return relativePath;
}

export async function locateWorkspaceEntry(workspacePath: string, requestedPath: string): Promise<string> {
  if (requestedPath === ".") return resolveWorkspaceDirectory(workspacePath);
  const { absolutePath } = await resolveWorkspaceEntry(workspacePath, requestedPath);
  const entryStat = await stat(absolutePath);
  if (!entryStat.isFile() && !entryStat.isDirectory()) throw new WorkspaceError("Path is not a file or directory");
  return absolutePath;
}

export async function getWorkspaceMedia(
  workspacePath: string,
  requestedPath: string,
): Promise<{ absolutePath: string; relativePath: string; contentType: string; mediaType: NonNullable<WorkspaceFile["mediaType"]>; size: number }> {
  const { absolutePath, relativePath } = await resolveWorkspaceEntry(workspacePath, requestedPath);
  const fileStat = await stat(absolutePath);
  if (!fileStat.isFile()) throw new WorkspaceError("Path is not a file");
  const media = workspaceMediaInfo(requestedPath);
  if (!media) throw new WorkspaceError("File is not a supported media asset");
  return { absolutePath, relativePath, contentType: media.contentType, mediaType: media.mediaType, size: fileStat.size };
}

/**
 * OhMyGame's own folder stays out of the file browser, all but the plugins
 * the project carries, which are changed there, its media, and the images
 * sent in conversations. Each shows, with the folders on its way, only once it is there.
 */
const SHOWN_DATA_FOLDERS = [PROJECT_PLUGINS_DIRECTORY, PROJECT_MEDIA_DIRECTORY, CONVERSATION_REFERENCES_DIRECTORY];

/** The shown folders at or below `relativeDirectory`. */
function shownFoldersFrom(relativeDirectory: string): string[] {
  return SHOWN_DATA_FOLDERS.filter((folder) => folder === relativeDirectory || folder.startsWith(`${relativeDirectory}/`));
}

function excludedDirectory(relativeDirectory: string): boolean {
  const inside = SHOWN_DATA_FOLDERS.find((folder) => relativeDirectory.startsWith(`${folder}/`));
  if (!inside && shownFoldersFrom(relativeDirectory).length) return false;
  const parts = (inside ? relativeDirectory.slice(inside.length + 1) : relativeDirectory).split("/");
  return parts.some((part) => IGNORED_DIRECTORIES.has(part));
}

/** The entries of `directory`, at `relativeDirectory` in the workspace, that the file browser shows. */
async function shownEntries(directory: string, relativeDirectory: string): Promise<Dirent[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  // On the way to a shown folder inside OhMyGame's, only the way shows.
  const onTheWay = relativeDirectory && !SHOWN_DATA_FOLDERS.includes(relativeDirectory) && shownFoldersFrom(relativeDirectory).length > 0;
  const shown = await Promise.all(entries.map(async (entry) => {
    if (entry.isFile()) return !onTheWay;
    if (!entry.isDirectory()) return false;
    const child = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
    const ahead = SHOWN_DATA_FOLDERS.includes(child) ? [] : shownFoldersFrom(child);
    if (ahead.length) return (await Promise.all(ahead.map((folder) => stat(path.join(directory, ...folder.slice(relativeDirectory ? relativeDirectory.length + 1 : 0).split("/")))
      .then((found) => found.isDirectory(), () => false)))).some(Boolean);
    return !onTheWay || SHOWN_DATA_FOLDERS.includes(child) ? !excludedDirectory(child) : false;
  }));
  return entries.filter((_, index) => shown[index]);
}

async function visit(root: string, relativeDirectory: string, files: WorkspaceFile[]): Promise<boolean> {
  const directory = path.join(root, ...relativeDirectory.split("/").filter(Boolean));
  const entries = await shownEntries(directory, relativeDirectory);
  const regular = entries.filter((entry) => entry.isFile());
  const details = await mapConcurrent(regular, 8, async (entry) => {
    const media = workspaceMediaInfo(entry.name);
    const entryStat = await stat(path.join(directory, entry.name));
    return {
      path: relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name,
      size: entryStat.size,
      ...(media ? { mediaType: media.mediaType, modifiedAt: entryStat.mtime.toISOString() } : {}),
    };
  });
  for (const detail of details) files.push(detail);
  const directories = entries.filter((entry) => entry.isDirectory());
  for (const entry of directories) {
    const child = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
    if (!(await visit(root, child, files))) files.push({ path: child, size: 0, directory: true });
  }
  return regular.length + directories.length > 0;
}

async function directoryEntries(directory: string, relativeDirectory: string): Promise<WorkspaceFile[]> {
  const visible = await shownEntries(directory, relativeDirectory);
  return mapConcurrent(visible, 8, async (entry): Promise<WorkspaceFile> => {
    const entryPath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return { path: entryPath, size: 0, directory: true };
    const media = workspaceMediaInfo(entry.name);
    return { path: entryPath, size: (await stat(path.join(directory, entry.name))).size, ...(media ? { mediaType: media.mediaType } : {}) };
  });
}

export { workspaceMediaInfo };

export async function resolveWorkspaceEntry(workspacePath: string, requestedPath: string): Promise<{ absolutePath: string; relativePath: string }> {
  const normalized = requestedPath.replaceAll("\\", "/");
  // A drive letter makes a Windows path absolute (C:/x) or relative to that drive's own folder (C:x).
  if (!normalized || path.posix.isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized) || normalized.split("/").some((part) => part === ".." || !part)) {
    throw new WorkspaceError("Invalid workspace path");
  }
  const root = await realpath(workspacePath);
  const candidate = path.resolve(root, ...normalized.split("/"));
  let target: string;
  try {
    target = await realpath(candidate);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new WorkspaceError("File not found", "ENOENT");
    throw error;
  }
  if (target !== candidate) throw new WorkspaceError("Symbolic links cannot be opened");
  const relativePath = path.relative(root, target);
  if (!relativePath || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath)) {
    throw new WorkspaceError("Path leaves the workspace");
  }
  return { absolutePath: target, relativePath: relativePath.split(path.sep).join("/") };
}

export async function resolveWorkspaceDirectory(workspacePath: string, requestedPath = ""): Promise<string> {
  const directory = requestedPath ? (await resolveWorkspaceEntry(workspacePath, requestedPath)).absolutePath : await realpath(workspacePath);
  if (!(await stat(directory)).isDirectory()) throw new WorkspaceError("Path is not a directory");
  return directory;
}

async function resolveWorkspaceFile(workspacePath: string, requestedPath: string): Promise<{ absolutePath: string; relativePath: string }> {
  const resolved = await resolveWorkspaceEntry(workspacePath, requestedPath);
  if (!(await stat(resolved.absolutePath)).isFile()) throw new WorkspaceError("Path is not a file");
  return resolved;
}
