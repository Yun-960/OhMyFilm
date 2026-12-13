import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import sharp from "sharp";
import { Type } from "typebox";
import { canvasNodeAssetIds } from "../shared/canvas-assets.js";
import type { ProjectState } from "../shared/contracts.js";
import { LIBRARY_UPLOAD_MAX_BYTES } from "../shared/media-files.js";
import { ASSET_PREVIEWS_DIRECTORY, CONVERSATION_REFERENCES_DIRECTORY, PROJECT_MEDIA_DIRECTORY, PROJECT_PLUGINS_DIRECTORY } from "../shared/project-layout.js";
import { readAssetMetadata } from "./asset-metadata.js";
import { readCanvasAssets } from "./canvas-assets.js";
import { readCanvasBoard, readCanvasDocuments, readCanvasIndex, readCanvasJobHistory } from "./canvas-workspace.js";
import { readFilm } from "./film-store.js";
import { FILM_MAX_SOURCE_BYTES, readFilmVideoInfo } from "./film-video.js";
import { readMediaDimensions } from "./media-dimensions.js";
import type { ProjectWrites } from "./project-writes.js";
import { ProjectAssetError, workspaceEntryName, type ProjectManager } from "./projects.js";
import { getWorkspaceMedia, listWorkspaceFiles, MAX_WORKSPACE_FILE_BYTES, readWorkspaceFile, workspaceTextRevision } from "./workspace.js";
import { listWorkspaceGitChanges, readWorkspaceGitFile } from "./workspace-git.js";

const projectPath = Type.String({ minLength: 1, maxLength: 1024, description: "Path relative to the selected project, using forward slashes." });
const fileName = Type.String({ minLength: 1, maxLength: 255 });
const pages = {
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
};
const mediaSelector = {
  path: Type.Optional(projectPath),
  assetId: Type.Optional(Type.String({ minLength: 1, maxLength: 128, description: "Canvas asset ID from list_project_media." })),
};

function result<T>(details: T, preview?: Buffer) {
  return {
    content: [
      { type: "text" as const, text: JSON.stringify(details) },
      ...(preview ? [{ type: "image" as const, data: preview.toString("base64"), mimeType: "image/jpeg" }] : []),
    ],
    details,
  };
}

function page<T>(items: T[], offset = 0, limit = 50) {
  const shown = items.slice(offset, offset + limit);
  return { items: shown, total: items.length, nextOffset: offset + shown.length < items.length ? offset + shown.length : null };
}

function scopedPath(value: string, panel: "media" | "code"): boolean {
  const parts = value.toLowerCase().split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || /[\\<>:"|?*\x00-\x1F]|[. ]$/.test(part))) return false;
  if (parts.some((part) => /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/.test(part))) return false;
  if (parts.some((part) => [".git", ".data", ".agents", ".codex", ".aws", ".ssh", "node_modules", ".npmrc", ".netrc", ".git-credentials"].includes(part)
    || (/^\.env(?:\.|$)/.test(part) && ![".env.example", ".env.sample", ".env.template"].includes(part))
    || /\.(?:pem|key|pfx|p12)$/.test(part))) return false;
  if (parts[0] === "canvas") return false;
  if (!parts.includes(".ohmygame")) return true;
  const roots = panel === "code" ? [PROJECT_PLUGINS_DIRECTORY] : [PROJECT_MEDIA_DIRECTORY, CONVERSATION_REFERENCES_DIRECTORY];
  return roots.some((root) => value === root || value.startsWith(`${root}/`)) && !parts.slice(1).includes(".ohmygame");
}

function checkedPath(value: string, panel: "media" | "code"): string {
  if (!scopedPath(value, panel)) throw new ProjectAssetError("Use a visible, project-relative path in this panel", 400);
  return value;
}

function matchesPath(value: string, candidate: string): boolean {
  const normalize = (entry: string) => process.platform === "win32" ? entry.replaceAll("\\", "/").toLowerCase() : entry;
  const base = normalize(value);
  const target = normalize(candidate);
  return target === base || target.startsWith(`${base}/`);
}

function canvasLinkPath(link: string): string | undefined {
  try {
    const decoded = decodeURIComponent(link);
    return decoded.startsWith("../../") ? path.posix.normalize(decoded.slice(6)) : undefined;
  } catch { return undefined; }
}

async function assertUnused(project: ProjectState, entry: string): Promise<void> {
  const use = (candidate: string) => matchesPath(entry, candidate);
  const workspace = project.workspacePath;
  const [film, manifest, index, jobs] = await Promise.all([
    readFilm(workspace), readCanvasAssets(workspace), readCanvasIndex(workspace), readCanvasJobHistory(workspace),
  ]);
  if (film.shots.some((shot) => shot.candidates.some((candidate) => use(candidate.path)))
    || film.scenes.some((scene) => scene.stage?.objects.some((object) => object.kind === "model" && object.path && use(object.path)))
    || film.jobs?.some((job) => job.status !== "succeeded" && job.videoRecoveryInput?.request.references?.some((reference) => use(reference.path)))) {
    throw new ProjectAssetError("The Film panel references this path. Remove the candidate, stage model or recovery reference first", 409);
  }
  const ids = new Set(Object.entries(manifest.assets).filter(([, asset]) => use(asset.path)).map(([id]) => id));
  if (jobs.some((job) => job.status !== "succeeded" && job.status !== "cancelled" && job.videoRecovery?.request.references?.some((reference) => use(reference.path)))) {
    throw new ProjectAssetError("A recoverable Canvas generation references this path", 409);
  }
  if (!index) return;
  for (const entry of index.boards) {
    const detail = await readCanvasBoard(workspace, entry.id);
    if (!detail) throw new ProjectAssetError("A Canvas board could not be checked for references", 409);
    if (detail.board.nodes.some((node) => node.type === "file" && use(node.data.path))
      || canvasNodeAssetIds(detail.board.nodes).some((id) => ids.has(id))) {
      throw new ProjectAssetError("A Canvas board references this path. Remove its references first", 409);
    }
  }
  for (const { document } of await readCanvasDocuments(workspace, index)) {
    for (const [, link] of document.markdown.matchAll(/\]\(<?(\.\.\/\.\.\/[^)\n>]+)>?\)/g)) {
      const candidate = canvasLinkPath(link!);
      if (candidate && use(candidate)) throw new ProjectAssetError("A Canvas document links to this path. Remove its link first", 409);
    }
  }
}

async function selectedMedia(workspace: string, selector: { path?: string; assetId?: string }) {
  if (Boolean(selector.path) === Boolean(selector.assetId)) throw new ProjectAssetError("Specify exactly one of path and assetId", 400);
  const manifest = await readCanvasAssets(workspace);
  const selected = selector.assetId ? manifest.assets[selector.assetId]?.path : selector.path;
  if (!selected) throw new ProjectAssetError("Canvas asset not found", 404);
  const file = await getWorkspaceMedia(workspace, checkedPath(selected, "media"));
  return { ...file, assetIds: Object.entries(manifest.assets).filter(([, asset]) => asset.path === file.relativePath).map(([id]) => id) };
}

async function mediaThumbnail(file: string): Promise<Buffer | undefined> {
  return sharp(file, { limitInputPixels: 36_000_000, failOn: "error" }).rotate()
    .resize({ width: 512, height: 512, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer()
    .catch(() => undefined);
}

export const PROJECT_PANEL_READ_TOOLS = [
  "list_project_media", "inspect_project_media", "list_project_files", "read_project_file",
  "get_project_git_changes", "get_project_git_file",
] as const;

export function createProjectPanelTools(
  project: ProjectState, projects: ProjectManager,
  options: { onChanged?: (paths: string[]) => void; writes?: Pick<ProjectWrites, "write"> } = {},
): ToolDefinition[] {
  const { onChanged, writes } = options;
  const workspace = project.workspacePath;
  const unused = ({ relativePath }: { relativePath: string }) => assertUnused(project, relativePath);
  const unusedMedia = async (entry: { absolutePath: string; relativePath: string }) => {
    await unused(entry);
    if (!(await lstat(entry.absolutePath)).isFile()) throw new ProjectAssetError("The media path is no longer a regular file", 409);
  };
  const tools: ToolDefinition[] = [defineTool({
    name: "list_project_media", label: "List project media",
    description: "Search the Assets panel for image, video, audio or 3D model files. Returns project paths, Canvas asset IDs when registered, media types, metadata and page information.",
    parameters: Type.Object({
      mediaType: Type.Optional(Type.Union([Type.Literal("image"), Type.Literal("video"), Type.Literal("audio"), Type.Literal("model")])),
      query: Type.Optional(Type.String({ maxLength: 200 })), ...pages,
    }, { additionalProperties: false }),
    execute: async (_callId, { mediaType, query, offset, limit }) => {
      const [files, manifest] = await Promise.all([listWorkspaceFiles(workspace), readCanvasAssets(workspace)]);
      const idsByPath = new Map<string, string[]>();
      for (const [id, asset] of Object.entries(manifest.assets)) {
        const ids = idsByPath.get(asset.path) ?? [];
        ids.push(id);
        idsByPath.set(asset.path, ids);
      }
      const matching = files.filter((entry) => entry.mediaType && (!mediaType || entry.mediaType === mediaType)
        && (!query || entry.path.toLowerCase().includes(query.toLowerCase())) && scopedPath(entry.path, "media"));
      const { items, ...pagination } = page(matching, offset, limit);
      return result({ ...pagination, items: items.map(({ path: entry, size, mediaType, modifiedAt, origin, purpose }) => ({
        path: entry, size, mediaType, modifiedAt, origin: !origin || origin === "unknown" ? "workspace" : origin,
        purpose: purpose ?? "asset", assetIds: idsByPath.get(entry) ?? [],
      })) });
    },
  }), defineTool({
    name: "inspect_project_media", label: "Inspect project media",
    description: "Read the metadata of a current project asset by path or Canvas asset ID. Can return a thumbnail for raster images and saved model previews; use film review tools for video contact sheets.",
    parameters: Type.Object({ ...mediaSelector, includeImage: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
    execute: async (_callId, { includeImage, ...selector }, signal) => {
      const { absolutePath, relativePath, ...media } = await selectedMedia(workspace, selector);
      const metadata = await readAssetMetadata(workspace);
      const videoSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000);
      const video = media.mediaType === "video" && media.size <= FILM_MAX_SOURCE_BYTES
        ? await readFilmVideoInfo(absolutePath, videoSignal).catch(() => undefined) : undefined;
      const dimensions = video ?? await readMediaDimensions(absolutePath);
      const previewPath = metadata.previews[relativePath];
      let preview: Buffer | undefined;
      if (includeImage && media.mediaType === "image" && media.contentType !== "image/svg+xml" && media.size <= LIBRARY_UPLOAD_MAX_BYTES) {
        preview = await mediaThumbnail(absolutePath);
      } else if (includeImage && media.mediaType === "model" && previewPath?.startsWith(`${ASSET_PREVIEWS_DIRECTORY}/`)) {
        const previewFile = await getWorkspaceMedia(workspace, previewPath).catch(() => undefined);
        if (previewFile?.mediaType === "image" && previewFile.contentType !== "image/svg+xml" && previewFile.size <= LIBRARY_UPLOAD_MAX_BYTES) preview = await mediaThumbnail(previewFile.absolutePath);
      }
      signal?.throwIfAborted();
      return result({ path: relativePath, ...media, ...dimensions, origin: metadata.origins[relativePath],
        purpose: metadata.purposes[relativePath], prompt: metadata.prompts[relativePath], source: metadata.sources[relativePath], hasPreview: Boolean(preview) }, preview);
    },
  }), defineTool({
    name: "import_project_media", label: "Import project media",
    description: "Copy an existing media file from this project's workspace into the managed Assets library. Keeps the original file and its media extension. To add it to a Canvas asset registry use register_canvas_asset.",
    parameters: Type.Object({ path: projectPath, name: Type.Optional(Type.String({ minLength: 1, maxLength: 195, description: "New file name without the media extension. Omit to keep the original name." })) }, { additionalProperties: false }),
    execute: async (_callId, { path: sourcePath, name }, signal) => {
      const source = await getWorkspaceMedia(workspace, checkedPath(sourcePath, "media"));
      if (source.size === 0 || source.size > LIBRARY_UPLOAD_MAX_BYTES) throw new ProjectAssetError("Choose a media file up to 200 MiB", 400);
      const ext = path.extname(source.relativePath);
      const importName = name ? `${workspaceEntryName(name)}${ext}` : path.basename(source.relativePath);
      checkedPath(importName, "media");
      signal?.throwIfAborted();
      const imported = await projects.addMedia(project.id, importName, { file: source.absolutePath });
      return result({ path: imported, sourcePath: source.relativePath, mediaType: source.mediaType });
    },
  }), defineTool({
    name: "rename_project_media", label: "Rename project media",
    description: "Rename an Assets panel file in place, preserving its extension. Film, 3D stage and Canvas references must be removed first.",
    parameters: Type.Object({ ...mediaSelector, name: Type.String({ minLength: 1, maxLength: 240, description: "New file name without the media extension." }) }, { additionalProperties: false }),
    execute: async (_callId, { name, ...selector }, signal) => {
      const media = await selectedMedia(workspace, selector);
      const nextName = checkedPath(`${workspaceEntryName(name)}${path.extname(media.relativePath)}`, "media");
      signal?.throwIfAborted();
      const renamed = await projects.renameWorkspaceEntry(project.id, media.relativePath, nextName, unusedMedia);
      if (renamed !== media.relativePath) onChanged?.([media.relativePath, renamed]);
      return result({ path: renamed, previousPath: media.relativePath });
    },
  }), defineTool({
    name: "delete_project_media", label: "Delete project media",
    description: "Permanently remove one media file from the Assets panel when the user requests it. Media in use by Film, the 3D stage or Canvas is protected.",
    parameters: Type.Object(mediaSelector, { additionalProperties: false }),
    execute: async (_callId, selector, signal) => {
      const media = await selectedMedia(workspace, selector);
      signal?.throwIfAborted();
      await projects.deleteWorkspaceEntry(project.id, media.relativePath, unusedMedia);
      onChanged?.([media.relativePath]);
      return result({ path: media.relativePath, deleted: true });
    },
  }), defineTool({
    name: "list_project_files", label: "List project files",
    description: "List visible files and folders in the Code panel. An explicit directory (empty for the project root) lists its immediate children. Omit directory to search recursively.",
    parameters: Type.Object({ directory: Type.Optional(Type.String({ maxLength: 1024 })), query: Type.Optional(Type.String({ maxLength: 200 })), ...pages }, { additionalProperties: false }),
    execute: async (_callId, { directory, query, offset, limit }) => {
      const files = await listWorkspaceFiles(workspace, directory ? checkedPath(directory, "code") : directory);
      const matching = files.filter((file) => scopedPath(file.path, "code") && (!query || file.path.toLowerCase().includes(query.toLowerCase())));
      const { items, ...pagination } = page(matching, offset, limit);
      return result({ ...pagination, items: items.map(({ path, size, directory, mediaType }) => ({ path, size, directory, mediaType })) });
    },
  }), defineTool({
    name: "read_project_file", label: "Read project file",
    description: "Read a project file as UTF-8. Provides a SHA-256 revision for full text files. Binary and truncated files can be inspected but are not eligible for text overwrite.",
    parameters: Type.Object({ path: projectPath }, { additionalProperties: false }),
    execute: async (_callId, request) => {
      const file = await readWorkspaceFile(workspace, checkedPath(request.path, "code"));
      return result({ ...file, revision: file.content !== undefined && !file.truncated ? workspaceTextRevision(file.content) : undefined });
    },
  }), defineTool({
    name: "write_project_file", label: "Save project text file",
    description: "Replace one existing project text file. Supply the revision from read_project_file to prevent overwriting intervening changes. Limit 256 KiB. Use create_project_entry for a new file.",
    parameters: Type.Object({ path: projectPath, content: Type.String({ maxLength: MAX_WORKSPACE_FILE_BYTES }), revision: Type.String({ pattern: "^[a-f0-9]{64}$" }) }, { additionalProperties: false }),
    execute: async (_callId, { path, content, revision }, signal) => {
      signal?.throwIfAborted();
      const saved = await projects.writeWorkspaceText(project.id, checkedPath(path, "code"), content, revision);
      if (saved.revision !== revision) onChanged?.([saved.path]);
      return result(saved);
    },
  }), defineTool({
    name: "create_project_entry", label: "Create project file or folder",
    description: "Create an empty code file or directory under an existing project folder. Supply an empty parent for the project root. To fill a new text file, read its revision and call write_project_file.",
    parameters: Type.Object({ parent: Type.Optional(Type.String({ maxLength: 1024 })), name: fileName, kind: Type.Union([Type.Literal("file"), Type.Literal("folder")]) }, { additionalProperties: false }),
    execute: async (_callId, { parent = "", name, kind }, signal) => {
      if (parent) checkedPath(parent, "code");
      const entryName = workspaceEntryName(name);
      checkedPath(path.posix.join(parent, entryName), "code");
      signal?.throwIfAborted();
      const created = await projects.createWorkspaceEntry(project.id, parent, entryName, kind);
      onChanged?.([created]);
      return result({ path: created, kind });
    },
  }), defineTool({
    name: "rename_project_entry", label: "Rename project file or folder",
    description: "Rename a Code panel file or folder in the same directory without overwriting an existing entry. Paths used by Film, the 3D stage or Canvas are protected.",
    parameters: Type.Object({ path: projectPath, name: fileName }, { additionalProperties: false }),
    execute: async (_callId, request, signal) => {
      const source = checkedPath(request.path, "code");
      const name = workspaceEntryName(request.name);
      checkedPath(path.posix.join(path.posix.dirname(source), name), "code");
      signal?.throwIfAborted();
      const renamed = await projects.renameWorkspaceEntry(project.id, source, name, unused);
      if (renamed !== source) onChanged?.([source, renamed]);
      return result({ path: renamed, previousPath: source });
    },
  }), defineTool({
    name: "delete_project_entry", label: "Delete project file or empty folder",
    description: "Permanently remove a Code panel file or an empty directory when requested by the user. Paths used by Film, the 3D stage or Canvas are protected.",
    parameters: Type.Object({ path: projectPath }, { additionalProperties: false }),
    execute: async (_callId, request, signal) => {
      const source = checkedPath(request.path, "code");
      signal?.throwIfAborted();
      await projects.deleteWorkspaceEntry(project.id, source, async (entry) => {
        await unused(entry);
        if ((await lstat(entry.absolutePath)).isDirectory() && (await readdir(entry.absolutePath)).length) throw new ProjectAssetError("Only empty folders can be deleted in this tool", 409);
      });
      onChanged?.([source]);
      return result({ path: source, deleted: true });
    },
  }), defineTool({
    name: "get_project_git_changes", label: "List project Git changes",
    description: "List Code panel workspace changes against the current Git HEAD, including untracked files. Does not stage, commit or change files.",
    parameters: Type.Object(pages, { additionalProperties: false }),
    execute: async (_callId, { offset, limit }) => {
      const { available, head, changes } = await listWorkspaceGitChanges(workspace);
      const { items, ...pagination } = page(changes.filter((change) => scopedPath(change.path, "code")), offset, limit);
      return result({ available, head, ...pagination, changes: items });
    },
  }), defineTool({
    name: "get_project_git_file", label: "Inspect project Git diff",
    description: "Read the before and after versions and line changes of one changed project file from the Code panel's Git view.",
    parameters: Type.Object({ path: projectPath }, { additionalProperties: false }),
    execute: async (_callId, request) => result(await readWorkspaceGitFile(workspace, checkedPath(request.path, "code"))),
  })];
  if (!writes) return tools;
  return tools.map((tool) => PROJECT_PANEL_READ_TOOLS.some((name) => name === tool.name) ? tool : {
    ...tool,
    execute: (...args) => writes.write(project.id, () => tool.execute(...args), args[2]),
  });
}
