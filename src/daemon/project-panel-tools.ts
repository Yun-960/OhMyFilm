import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import sharp from "sharp";
import { Type } from "typebox";
import type { ProjectState } from "../shared/contracts.js";
import { LIBRARY_UPLOAD_MAX_BYTES } from "../shared/media-files.js";
import { ASSET_PREVIEWS_DIRECTORY, CONVERSATION_REFERENCES_DIRECTORY, PROJECT_MEDIA_DIRECTORY, PROJECT_PLUGINS_DIRECTORY } from "../shared/project-layout.js";
import { readAssetMetadata } from "./asset-metadata.js";
import { readCanvasAssets } from "./canvas-assets.js";
import { FILM_MAX_SOURCE_BYTES, readFilmVideoInfo } from "./film-video.js";
import { mapConcurrent } from "./map-concurrent.js";
import { readMediaDimensions } from "./media-dimensions.js";
import { assertMediaUnused, assertNoRecoveryReference, collectMediaReferences, hashFileSha256, matchesMediaPath, replaceMediaReferences } from "./media-references.js";
import type { ProjectWrites } from "./project-writes.js";
import { ProjectAssetError, workspaceEntryName, type ProjectManager } from "./projects.js";
import { getWorkspaceMedia, listWorkspaceFiles, MAX_LARGE_TEXT_FILE_BYTES, MAX_WORKSPACE_FILE_BYTES, readWorkspaceTextFile, searchWorkspaceFiles } from "./workspace.js";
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

export function scopedPath(value: string, panel: "media" | "code"): boolean {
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
  "list_project_media", "inspect_project_media", "query_media_references", "list_unused_media",
  "find_duplicate_media", "list_project_files", "read_project_file",
  "search_project_files", "get_project_git_changes", "get_project_git_file",
] as const;

export function createProjectPanelTools(
  project: ProjectState, projects: ProjectManager,
  options: { onChanged?: (paths: string[]) => void; writes?: Pick<ProjectWrites, "write"> } = {},
): ToolDefinition[] {
  const { onChanged, writes } = options;
  const workspace = project.workspacePath;
  const unused = ({ relativePath }: { relativePath: string }) => assertMediaUnused(workspace, relativePath);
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
    name: "query_media_references", label: "Query media references",
    description: "Find every Film shot candidate, 3D stage model, timeline audio track, Canvas board node, Canvas document link, or recovery job referencing a project media asset (by path or assetId). Set includeProjectTextReferences=true to also scan project JSON/HTML/Markdown/text files for path references. Omit both path and assetId to list all referenced media paths in the project.",
    parameters: Type.Object({
      ...mediaSelector,
      includeProjectTextReferences: Type.Optional(Type.Boolean({ description: "Also scan visible project text files (JSON, HTML, Markdown, scripts, etc.) for references to media paths." })),
      ...pages,
    }, { additionalProperties: false }),
    execute: async (_callId, { path: requestedPath, assetId, includeProjectTextReferences, offset, limit }, signal) => {
      if (requestedPath !== undefined && assetId !== undefined) {
        throw new ProjectAssetError("Specify at most one of path or assetId", 400);
      }
      if (requestedPath === undefined && assetId === undefined) {
        const scan = await collectMediaReferences(workspace, { includeProjectTextReferences, signal });
        const grouped = new Map<string, typeof scan.references>();
        for (const ref of scan.references) {
          const list = grouped.get(ref.path) ?? [];
          list.push(ref);
          grouped.set(ref.path, list);
        }
        const summary = [...grouped.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([mediaPath, refs]) => ({ path: mediaPath, referenceCount: refs.length, references: refs }));
        const { items, ...pagination } = page(summary, offset, limit);
        return result<unknown>({ ...pagination, unreadableBoards: scan.unreadableBoards, items });
      }
      const media = await selectedMedia(workspace, { path: requestedPath, assetId });
      const scan = await collectMediaReferences(workspace, {
        includeProjectTextReferences,
        mediaPaths: [media.relativePath],
        signal,
      });
      const matching = scan.references.filter((ref) => matchesMediaPath(media.relativePath, ref.path));
      const { items, ...pagination } = page(matching, offset, limit);
      return result<unknown>({
        path: media.relativePath,
        assetIds: media.assetIds,
        referenced: matching.length > 0,
        referenceCount: matching.length,
        unreadableBoards: scan.unreadableBoards,
        ...pagination,
        items,
      });
    },
  }), defineTool({
    name: "list_unused_media", label: "List unused project media",
    description: "List Assets panel media files that have zero active references in Film, 3D stages, Canvas boards, Canvas documents, or recovery jobs. Pass includeProjectTextReferences=true to also protect media referenced in project JSON/HTML/Markdown/text files (recommended before bulk cleanup).",
    parameters: Type.Object({
      mediaType: Type.Optional(Type.Union([Type.Literal("image"), Type.Literal("video"), Type.Literal("audio"), Type.Literal("model")])),
      query: Type.Optional(Type.String({ maxLength: 200 })),
      includeProjectTextReferences: Type.Optional(Type.Boolean({ description: "Exclude media files referenced inside visible project text files (JSON, HTML, Markdown, etc.)." })),
      ...pages,
    }, { additionalProperties: false }),
    execute: async (_callId, { mediaType, query, includeProjectTextReferences, offset, limit }, signal) => {
      const [files, manifest] = await Promise.all([
        listWorkspaceFiles(workspace),
        readCanvasAssets(workspace),
      ]);
      const candidateMedia = files.filter((entry) =>
        entry.mediaType &&
        (!mediaType || entry.mediaType === mediaType) &&
        (!query || entry.path.toLowerCase().includes(query.toLowerCase())) &&
        scopedPath(entry.path, "media"),
      );
      const scan = await collectMediaReferences(workspace, {
        includeProjectTextReferences,
        ...(includeProjectTextReferences ? { mediaPaths: candidateMedia.map((entry) => entry.path) } : {}),
        signal,
      });
      const idsByPath = new Map<string, string[]>();
      for (const [id, asset] of Object.entries(manifest.assets)) {
        const ids = idsByPath.get(asset.path) ?? [];
        ids.push(id);
        idsByPath.set(asset.path, ids);
      }
      const unusedFiles = candidateMedia.filter((entry) =>
        !scan.references.some((ref) => matchesMediaPath(entry.path, ref.path)),
      );
      const totalUnusedBytes = unusedFiles.reduce((sum, entry) => sum + entry.size, 0);
      const { items, ...pagination } = page(unusedFiles, offset, limit);
      return result({
        ...pagination,
        totalUnusedBytes,
        unreadableBoards: scan.unreadableBoards,
        items: items.map(({ path: entry, size, mediaType: type, modifiedAt, origin, purpose }) => ({
          path: entry,
          size,
          mediaType: type,
          modifiedAt,
          origin: !origin || origin === "unknown" ? "workspace" : origin,
          purpose: purpose ?? "asset",
          assetIds: idsByPath.get(entry) ?? [],
        })),
      });
    },
  }), defineTool({
    name: "find_duplicate_media", label: "Find duplicate project media",
    description: "Find exact byte-identical duplicate media files in the Assets panel by grouping on file size and streaming SHA-256 hashes. Annotates each copy with its active reference count so unused duplicates can be cleaned up safely.",
    parameters: Type.Object({
      mediaType: Type.Optional(Type.Union([Type.Literal("image"), Type.Literal("video"), Type.Literal("audio"), Type.Literal("model")])),
      includeProjectTextReferences: Type.Optional(Type.Boolean({ description: "Include references from visible project text files when computing referenceCount." })),
      ...pages,
    }, { additionalProperties: false }),
    execute: async (_callId, { mediaType, includeProjectTextReferences, offset, limit }, signal) => {
      const files = await listWorkspaceFiles(workspace);
      const mediaFiles = files.filter((entry) =>
        entry.mediaType &&
        entry.size > 0 &&
        (!mediaType || entry.mediaType === mediaType) &&
        scopedPath(entry.path, "media"),
      );
      const scan = await collectMediaReferences(workspace, {
        includeProjectTextReferences,
        ...(includeProjectTextReferences ? { mediaPaths: mediaFiles.map((entry) => entry.path) } : {}),
        signal,
      });
      const bySize = new Map<number, typeof mediaFiles>();
      for (const entry of mediaFiles) {
        const bucket = bySize.get(entry.size) ?? [];
        bucket.push(entry);
        bySize.set(entry.size, bucket);
      }
      const candidates = [...bySize.values()].filter((bucket) => bucket.length > 1).flat();
      const hashed = await mapConcurrent(candidates, 4, async (entry) => {
        signal?.throwIfAborted();
        const resolved = await getWorkspaceMedia(workspace, entry.path).catch(() => undefined);
        if (!resolved) return undefined;
        const sha256 = await hashFileSha256(resolved.absolutePath, signal);
        const refCount = scan.references.filter((ref) => matchesMediaPath(entry.path, ref.path)).length;
        return { path: entry.path, size: entry.size, mediaType: entry.mediaType!, sha256, referenced: refCount > 0, referenceCount: refCount };
      });
      const byHash = new Map<string, Array<NonNullable<(typeof hashed)[number]>>>();
      for (const item of hashed) {
        if (!item) continue;
        const list = byHash.get(item.sha256) ?? [];
        list.push(item);
        byHash.set(item.sha256, list);
      }
      const groups = [...byHash.entries()]
        .filter(([, group]) => group.length > 1)
        .map(([sha256, group]) => {
          const size = group[0]!.size;
          const potentialReclaimableBytes = size * (group.length - 1);
          const unreferencedCount = group.filter((item) => !item.referenced).length;
          // At least one copy is always kept; only unreferenced extra copies can be safely deleted without replacing references.
          const safeDeletableCount = Math.min(group.length - 1, unreferencedCount);
          const safeReclaimableBytes = size * safeDeletableCount;
          return {
            sha256,
            size,
            mediaType: group[0]!.mediaType,
            reclaimableBytes: potentialReclaimableBytes,
            potentialReclaimableBytes,
            safeReclaimableBytes,
            files: group
              .sort((left, right) => right.referenceCount - left.referenceCount || left.path.localeCompare(right.path))
              .map(({ path: filePath, referenced, referenceCount }) => ({ path: filePath, referenced, referenceCount })),
          };
        })
        .sort((left, right) => right.potentialReclaimableBytes - left.potentialReclaimableBytes);
      const potentialReclaimableBytes = groups.reduce((sum, group) => sum + group.potentialReclaimableBytes, 0);
      const safeReclaimableBytes = groups.reduce((sum, group) => sum + group.safeReclaimableBytes, 0);
      const { items, ...pagination } = page(groups, offset, limit);
      return result({
        ...pagination,
        totalReclaimableBytes: potentialReclaimableBytes,
        potentialReclaimableBytes,
        safeReclaimableBytes,
        items,
      });
    },
  }), defineTool({
    name: "batch_manage_media", label: "Batch move or delete media",
    description: "Move or permanently delete multiple Assets panel media files in one call. Deletion always protects referenced media (pass includeProjectTextReferences=true to also protect media referenced in project JSON/HTML/Markdown/text files). Moving creates targetDirectory if needed and updates Film and Canvas references automatically when updateReferences is true (default).",
    parameters: Type.Object({
      operation: Type.Union([Type.Literal("move"), Type.Literal("delete")]),
      paths: Type.Array(projectPath, { minItems: 1, maxItems: 100 }),
      targetDirectory: Type.Optional(Type.String({ maxLength: 1024, description: "Destination project-relative folder for operation: \"move\". Empty string moves to project root." })),
      updateReferences: Type.Optional(Type.Boolean({ description: "When moving, also update Film and Canvas references to the new path. Defaults to true." })),
      includeProjectTextReferences: Type.Optional(Type.Boolean({ description: "When deleting, also protect media referenced inside visible project text files (JSON, HTML, Markdown, etc.)." })),
    }, { additionalProperties: false }),
    execute: async (_callId, { operation, paths, targetDirectory, updateReferences = true, includeProjectTextReferences }, signal) => {
      if (operation === "move" && targetDirectory === undefined) {
        throw new ProjectAssetError("targetDirectory is required for operation: \"move\"", 400);
      }
      const normalizedTarget = targetDirectory?.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
      if (operation === "move" && normalizedTarget) checkedPath(normalizedTarget, "media");
      const uniquePaths = [...new Set(paths)];
      const succeeded: Array<{ path: string; newPath?: string; updatedReferences?: number }> = [];
      const failed: Array<{ path: string; error: string }> = [];
      const changed: string[] = [];

      const deleteGuard = includeProjectTextReferences
        ? async ({ relativePath, absolutePath }: { relativePath: string; absolutePath: string }) => {
            await assertMediaUnused(workspace, relativePath, { includeProjectTextReferences: true, signal });
            if (!(await lstat(absolutePath)).isFile()) throw new ProjectAssetError("The media path is no longer a regular file", 409);
          }
        : unusedMedia;

      for (const requestedPath of uniquePaths) {
        signal?.throwIfAborted();
        try {
          const media = await selectedMedia(workspace, { path: requestedPath });
          if (operation === "delete") {
            await projects.deleteWorkspaceEntry(project.id, media.relativePath, deleteGuard);
            changed.push(media.relativePath);
            succeeded.push({ path: media.relativePath });
          } else {
            const precondition = updateReferences
              ? async ({ relativePath, absolutePath }: { relativePath: string; absolutePath: string }) => {
                  await assertNoRecoveryReference(workspace, relativePath);
                  if (!(await lstat(absolutePath)).isFile()) throw new ProjectAssetError("The media path is no longer a regular file", 409);
                }
              : unusedMedia;
            const movedPath = await projects.moveWorkspaceEntry(project.id, media.relativePath, normalizedTarget ?? "", precondition);
            let updatedReferences = 0;
            if (updateReferences && movedPath !== media.relativePath) {
              const replaced = await replaceMediaReferences(workspace, media.relativePath, movedPath);
              updatedReferences = replaced.total;
            }
            if (movedPath !== media.relativePath) changed.push(media.relativePath, movedPath);
            succeeded.push({ path: media.relativePath, newPath: movedPath, ...(updateReferences ? { updatedReferences } : {}) });
          }
        } catch (cause) {
          failed.push({ path: requestedPath, error: cause instanceof Error ? cause.message : String(cause) });
        }
      }
      if (changed.length) onChanged?.(changed);
      return result({ operation, succeeded, failed, succeededCount: succeeded.length, failedCount: failed.length });
    },
  }), defineTool({
    name: "replace_media_references", label: "Replace media references",
    description: "Replace all Film (shot candidates, 3D stage models, audio tracks) and Canvas (asset manifest, file nodes, document links) references from one media asset to another existing media asset of the same media type.",
    parameters: Type.Object({
      sourcePath: Type.Optional(projectPath),
      sourceAssetId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
      targetPath: Type.Optional(projectPath),
      targetAssetId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    }, { additionalProperties: false }),
    execute: async (_callId, { sourcePath, sourceAssetId, targetPath, targetAssetId }, signal) => {
      signal?.throwIfAborted();
      const source = await selectedMedia(workspace, { path: sourcePath, assetId: sourceAssetId });
      const target = await selectedMedia(workspace, { path: targetPath, assetId: targetAssetId });
      if (source.mediaType !== target.mediaType) {
        throw new ProjectAssetError(`Cannot replace ${source.mediaType} references with a ${target.mediaType} file`, 400);
      }
      const replaced = await replaceMediaReferences(workspace, source.relativePath, target.relativePath);
      if (replaced.total > 0) onChanged?.([source.relativePath, target.relativePath]);
      return result(replaced);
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
    description: "Read a project file as UTF-8, optionally by 1-based line range (startLine/endLine) or charOffset for large files. Provides a full-file SHA-256 revision for valid UTF-8 text files up to 8 MiB so large files can be inspected in chunks and edited with patch_project_file.",
    parameters: Type.Object({
      path: projectPath,
      startLine: Type.Optional(Type.Integer({ minimum: 1, description: "1-based first line to return." })),
      endLine: Type.Optional(Type.Integer({ minimum: 1, description: "1-based inclusive last line to return." })),
      charOffset: Type.Optional(Type.Integer({ minimum: 0, description: "0-based character offset for reading very long or minified single-line files in chunks." })),
    }, { additionalProperties: false }),
    execute: async (_callId, { path: filePath, startLine, endLine, charOffset }) => {
      const file = await readWorkspaceTextFile(workspace, checkedPath(filePath, "code"), { startLine, endLine, charOffset });
      return result(file);
    },
  }), defineTool({
    name: "write_project_file", label: "Save project text file",
    description: "Replace one existing project text file (up to 256 KiB). Supply the revision from read_project_file to prevent overwriting intervening changes. For larger files or targeted edits, use patch_project_file. Use create_project_entry for a new file.",
    parameters: Type.Object({ path: projectPath, content: Type.String({ maxLength: MAX_WORKSPACE_FILE_BYTES }), revision: Type.String({ pattern: "^[a-f0-9]{64}$" }) }, { additionalProperties: false }),
    execute: async (_callId, { path, content, revision }, signal) => {
      signal?.throwIfAborted();
      const saved = await projects.writeWorkspaceText(project.id, checkedPath(path, "code"), content, revision);
      if (saved.revision !== revision) onChanged?.([saved.path]);
      return result(saved);
    },
  }), defineTool({
    name: "patch_project_file", label: "Patch project text file",
    description: `Apply targeted edits to an existing project UTF-8 text file up to ${Math.round(MAX_LARGE_TEXT_FILE_BYTES / (1024 * 1024))} MiB without rewriting the whole file. Supply the full-file revision from read_project_file and either exact text replacements (edits) or a 1-based inclusive lineRange replacement.`,
    parameters: Type.Object({
      path: projectPath,
      revision: Type.String({ pattern: "^[a-f0-9]{64}$" }),
      edits: Type.Optional(Type.Array(Type.Object({
        oldText: Type.String({ minLength: 1, maxLength: MAX_WORKSPACE_FILE_BYTES }),
        newText: Type.String({ maxLength: MAX_WORKSPACE_FILE_BYTES }),
        replaceAll: Type.Optional(Type.Boolean()),
      }, { additionalProperties: false }), { minItems: 1, maxItems: 50 })),
      lineRange: Type.Optional(Type.Object({
        startLine: Type.Integer({ minimum: 1 }),
        endLine: Type.Integer({ minimum: 1 }),
        newText: Type.String({ maxLength: MAX_WORKSPACE_FILE_BYTES }),
      }, { additionalProperties: false })),
    }, { additionalProperties: false }),
    execute: async (_callId, { path: filePath, revision, edits, lineRange }, signal) => {
      if (Boolean(edits) === Boolean(lineRange)) {
        throw new ProjectAssetError("Specify exactly one of edits or lineRange", 400);
      }
      signal?.throwIfAborted();
      const saved = await projects.patchWorkspaceText(project.id, checkedPath(filePath, "code"), revision, (current) => {
        if (edits) {
          let next = current;
          for (let index = 0; index < edits.length; index++) {
            const { oldText, newText, replaceAll } = edits[index]!;
            const parts = next.split(oldText);
            const count = parts.length - 1;
            if (count === 0) throw new ProjectAssetError(`Edit ${index + 1}: oldText was not found in the file`, 400);
            if (!replaceAll && count > 1) {
              throw new ProjectAssetError(`Edit ${index + 1}: oldText matched ${count} times; provide more surrounding context or set replaceAll: true`, 400);
            }
            next = parts.join(newText);
          }
          return next;
        }
        const { startLine, endLine, newText } = lineRange!;
        if (endLine < startLine) throw new ProjectAssetError("lineRange.endLine must be greater than or equal to startLine", 400);
        const eol = current.includes("\r\n") ? "\r\n" : "\n";
        const lines = current === "" ? [] : current.split(/\r?\n/);
        if (lines.length === 0) {
          if (startLine !== 1 || endLine !== 1) throw new ProjectAssetError("lineRange is out of bounds for an empty file", 400);
          return newText.replace(/\r?\n/g, eol);
        }
        if (startLine > lines.length || endLine > lines.length) {
          throw new ProjectAssetError(`lineRange ${startLine}-${endLine} exceeds file line count (${lines.length})`, 400);
        }
        const replacement = newText === "" ? [] : newText.replace(/\r?\n/g, "\n").split("\n");
        lines.splice(startLine - 1, endLine - startLine + 1, ...replacement);
        return lines.join(eol);
      });
      if (saved.revision !== revision) onChanged?.([saved.path]);
      return result({ ...saved, changed: saved.revision !== revision });
    },
  }), defineTool({
    name: "search_project_files", label: "Search project text files",
    description: "Search visible text files in the Code panel by substring or regular expression. Returns matching file paths, 1-based line and column numbers, and line excerpts.",
    parameters: Type.Object({
      query: Type.String({ minLength: 1, maxLength: 500 }),
      regex: Type.Optional(Type.Boolean()),
      caseSensitive: Type.Optional(Type.Boolean()),
      directory: Type.Optional(Type.String({ maxLength: 1024 })),
      fileQuery: Type.Optional(Type.String({ maxLength: 200, description: "Optional case-insensitive path substring filter." })),
      ...pages,
    }, { additionalProperties: false }),
    execute: async (_callId, { query, regex, caseSensitive, directory, fileQuery, offset, limit }, signal) => {
      const searched = await searchWorkspaceFiles(workspace, {
        query,
        regex,
        caseSensitive,
        directory: directory ? checkedPath(directory, "code") : undefined,
        fileQuery,
        maxMatches: 500,
        filterPath: (entryPath) => scopedPath(entryPath, "code"),
        signal,
      });
      const { items, ...pagination } = page(searched.matches, offset, limit);
      return result({ ...pagination, truncated: searched.truncated, filesSearched: searched.filesSearched, items });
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
