import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { canvasNodeAssetIds } from "../shared/canvas-assets.js";
import { FILM_FILE } from "../shared/film.js";
import { readCanvasAssets } from "./canvas-assets.js";
import { readCanvasFile, writeCanvasFile, writeCanvasJson } from "./canvas-files.js";
import { readCanvasBoard, readCanvasDocuments, readCanvasIndex, readCanvasJobHistory, withCanvasLock } from "./canvas-workspace.js";
import { readFilm } from "./film-store.js";
import { ProjectAssetError } from "./projects.js";
import { replaceFile } from "./replace-file.js";
import { listWorkspaceFiles, MAX_LARGE_TEXT_FILE_BYTES, readWorkspaceFullText } from "./workspace.js";

export type MediaReference =
  | { panel: "film"; kind: "shot-candidate"; path: string; shotId: string; shotTitle: string; candidateId: string; mediaKind: string }
  | { panel: "film"; kind: "stage-model"; path: string; sceneId: string; sceneTitle: string; objectId: string; objectName: string }
  | { panel: "film"; kind: "audio-track"; path: string; trackId: string; trackName: string }
  | { panel: "film"; kind: "recovery-job"; path: string; jobId: string; shotId: string }
  | { panel: "canvas"; kind: "board-node"; path: string; boardId: string; boardName: string; nodeId: string; nodeType: string; assetId?: string }
  | { panel: "canvas"; kind: "document-link"; path: string; documentId: string; documentTitle: string }
  | { panel: "canvas"; kind: "recovery-job"; path: string; jobId: string; boardId: string; nodeId: string }
  | { panel: "code"; kind: "text-file"; path: string; sourcePath: string; matchCount: number };

export interface CollectMediaReferencesOptions {
  /** Also scan visible project text files (JSON, HTML, Markdown, scripts, etc.) for path references. */
  includeProjectTextReferences?: boolean;
  /** Optional explicit media paths to match in text files; defaults to all media files in the workspace. */
  mediaPaths?: readonly string[];
  signal?: AbortSignal;
}

export interface MediaReferenceScan {
  references: MediaReference[];
  unreadableBoards: string[];
}

export interface ReplaceMediaReferencesResult {
  sourcePath: string;
  targetPath: string;
  filmCandidates: number;
  filmStageModels: number;
  filmAudioTracks: number;
  canvasAssets: number;
  canvasFileNodes: number;
  canvasDocumentLinks: number;
  total: number;
}

export function normalizeMediaPath(value: string): string {
  const forward = value.replaceAll("\\", "/");
  return process.platform === "win32" ? forward.toLowerCase() : forward;
}

export function matchesMediaPath(base: string, candidate: string): boolean {
  const normalizedBase = normalizeMediaPath(base);
  const normalizedCandidate = normalizeMediaPath(candidate);
  return normalizedCandidate === normalizedBase || normalizedCandidate.startsWith(`${normalizedBase}/`);
}

function exactMediaPath(left: string, right: string): boolean {
  return normalizeMediaPath(left) === normalizeMediaPath(right);
}

function canvasLinkPath(link: string): string | undefined {
  try {
    const decoded = decodeURIComponent(link);
    return decoded.startsWith("../../") ? path.posix.normalize(decoded.slice(6)) : undefined;
  } catch {
    return undefined;
  }
}

function encodeCanvasLink(relativePath: string): string {
  return `../../${relativePath.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * Scans Film (shots, 3D stages, global audio tracks, recovery jobs) and Canvas
 * (boards, registered asset nodes, file nodes, documents, recovery jobs) for all
 * active media references in a project workspace.
 */
export async function collectMediaReferences(
  workspace: string,
  options: CollectMediaReferencesOptions = {},
): Promise<MediaReferenceScan> {
  const references: MediaReference[] = [];
  const unreadableBoards: string[] = [];
  const [film, manifest, index, jobs] = await Promise.all([
    readFilm(workspace),
    readCanvasAssets(workspace),
    readCanvasIndex(workspace),
    readCanvasJobHistory(workspace),
  ]);

  for (const shot of film.shots) {
    for (const candidate of shot.candidates) {
      references.push({
        panel: "film",
        kind: "shot-candidate",
        path: candidate.path,
        shotId: shot.id,
        shotTitle: shot.title,
        candidateId: candidate.id,
        mediaKind: candidate.kind,
      });
    }
  }
  for (const scene of film.scenes) {
    for (const object of scene.stage?.objects ?? []) {
      if (object.kind === "model" && object.path) {
        references.push({
          panel: "film",
          kind: "stage-model",
          path: object.path,
          sceneId: scene.id,
          sceneTitle: scene.title,
          objectId: object.id,
          objectName: object.name,
        });
      }
    }
  }
  for (const track of film.audioTracks ?? []) {
    references.push({
      panel: "film",
      kind: "audio-track",
      path: track.path,
      trackId: track.id,
      trackName: track.name,
    });
  }
  for (const job of film.jobs ?? []) {
    if (job.status === "succeeded") continue;
    for (const reference of job.videoRecoveryInput?.request.references ?? []) {
      references.push({
        panel: "film",
        kind: "recovery-job",
        path: reference.path,
        jobId: job.id,
        shotId: job.shotId,
      });
    }
  }

  for (const job of jobs) {
    if (job.status === "succeeded" || job.status === "cancelled") continue;
    for (const reference of job.videoRecovery?.request.references ?? []) {
      references.push({
        panel: "canvas",
        kind: "recovery-job",
        path: reference.path,
        jobId: job.id,
        boardId: job.context?.boardId ?? "",
        nodeId: job.context?.nodeId ?? "",
      });
    }
  }

  if (index) {
    for (const entry of index.boards) {
      const detail = await readCanvasBoard(workspace, entry.id);
      if (!detail) {
        unreadableBoards.push(entry.id);
        continue;
      }
      for (const node of detail.board.nodes) {
        if (node.type === "file") {
          references.push({
            panel: "canvas",
            kind: "board-node",
            path: node.data.path,
            boardId: entry.id,
            boardName: entry.name,
            nodeId: node.id,
            nodeType: node.type,
          });
        }
        for (const assetId of new Set(canvasNodeAssetIds([node]))) {
          const asset = manifest.assets[assetId];
          if (!asset) continue;
          references.push({
            panel: "canvas",
            kind: "board-node",
            path: asset.path,
            boardId: entry.id,
            boardName: entry.name,
            nodeId: node.id,
            nodeType: node.type,
            assetId,
          });
        }
      }
    }

    for (const { document } of await readCanvasDocuments(workspace, index)) {
      for (const [, link] of document.markdown.matchAll(/\]\(<?(\.\.\/\.\.\/[^)\n>]+)>?\)/g)) {
        const candidate = canvasLinkPath(link!);
        if (!candidate) continue;
        references.push({
          panel: "canvas",
          kind: "document-link",
          path: candidate,
          documentId: document.id,
          documentTitle: document.title,
        });
      }
    }
  }

  if (options.includeProjectTextReferences) {
    const textRefs = await collectProjectTextMediaReferences(workspace, options.mediaPaths, options.signal);
    references.push(...textRefs);
  }

  return { references, unreadableBoards };
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let offset = 0;
  while (true) {
    const found = haystack.indexOf(needle, offset);
    if (found < 0) break;
    count += 1;
    offset = found + needle.length;
  }
  return count;
}

async function collectProjectTextMediaReferences(
  workspace: string,
  explicitMediaPaths?: readonly string[],
  signal?: AbortSignal,
): Promise<Array<Extract<MediaReference, { panel: "code"; kind: "text-file" }>>> {
  const files = await listWorkspaceFiles(workspace);
  const mediaPaths = explicitMediaPaths
    ? [...new Set(explicitMediaPaths)]
    : files.filter((entry) => !entry.directory && Boolean(entry.mediaType)).map((entry) => entry.path);
  if (!mediaPaths.length) return [];

  // Precompute normalized path variants (forward slashes and URL-encoded) for fast matching.
  const targets = mediaPaths.map((mediaPath) => {
    const normalized = normalizeMediaPath(mediaPath);
    const encoded = normalizeMediaPath(mediaPath.split("/").map(encodeURIComponent).join("/"));
    const variants = encoded !== normalized ? [normalized, encoded] : [normalized];
    return { mediaPath, variants };
  });

  const textFiles = files.filter((entry) => {
    if (entry.directory || entry.mediaType) return false;
    if (entry.size <= 0 || entry.size > MAX_LARGE_TEXT_FILE_BYTES) return false;
    const lower = entry.path.toLowerCase();
    if (lower.startsWith(".ohmygame/") || lower.startsWith("canvas/")) return false;
    return true;
  });

  const found: Array<Extract<MediaReference, { panel: "code"; kind: "text-file" }>> = [];
  for (const entry of textFiles) {
    signal?.throwIfAborted();
    const loaded = await readWorkspaceFullText(workspace, entry.path).catch(() => undefined);
    if (!loaded || loaded.binary || loaded.tooLarge || !loaded.content) continue;
    const normalizedContent = normalizeMediaPath(loaded.content);
    for (const target of targets) {
      let matchCount = 0;
      for (const variant of target.variants) {
        matchCount += countOccurrences(normalizedContent, variant);
      }
      if (matchCount > 0) {
        found.push({
          panel: "code",
          kind: "text-file",
          path: target.mediaPath,
          sourcePath: entry.path,
          matchCount,
        });
      }
    }
  }
  return found;
}

/** Rejects deleting or renaming a path still referenced by Film, 3D stage, Canvas, recovery jobs, or (optionally) project text files. */
export async function assertMediaUnused(
  workspace: string,
  entry: string,
  options: { includeProjectTextReferences?: boolean; signal?: AbortSignal } = {},
): Promise<void> {
  const { references, unreadableBoards } = await collectMediaReferences(workspace, {
    includeProjectTextReferences: options.includeProjectTextReferences,
    ...(options.includeProjectTextReferences ? { mediaPaths: [entry] } : {}),
    signal: options.signal,
  });
  const matching = references.filter((ref) => matchesMediaPath(entry, ref.path));
  if (matching.some((ref) => ref.panel === "film")) {
    throw new ProjectAssetError("The Film panel references this path. Remove the candidate, stage model, audio track or recovery reference first", 409);
  }
  if (matching.some((ref) => ref.panel === "canvas" && ref.kind === "recovery-job")) {
    throw new ProjectAssetError("A recoverable Canvas generation references this path", 409);
  }
  if (unreadableBoards.length) {
    throw new ProjectAssetError("A Canvas board could not be checked for references", 409);
  }
  if (matching.some((ref) => ref.panel === "canvas" && ref.kind === "board-node")) {
    throw new ProjectAssetError("A Canvas board references this path. Remove its references first", 409);
  }
  if (matching.some((ref) => ref.panel === "canvas" && ref.kind === "document-link")) {
    throw new ProjectAssetError("A Canvas document links to this path. Remove its link first", 409);
  }
  const textRef = matching.find((ref): ref is Extract<MediaReference, { panel: "code" }> => ref.panel === "code");
  if (textRef) {
    throw new ProjectAssetError(`Project text file “${textRef.sourcePath}” references this path. Update or remove that reference first`, 409);
  }
}

/** Rejects moving or replacing a path referenced by an in-flight recoverable generation job. */
export async function assertNoRecoveryReference(workspace: string, entry: string): Promise<void> {
  const { references } = await collectMediaReferences(workspace);
  if (references.some((ref) => ref.kind === "recovery-job" && matchesMediaPath(entry, ref.path))) {
    throw new ProjectAssetError("An active generation recovery job references this path. Finish or cancel the job first", 409);
  }
}

/**
 * Rewrites all Film and Canvas references from `sourcePath` to `targetPath`.
 * Active recovery jobs are protected and cause a 409 error.
 */
export async function replaceMediaReferences(
  workspace: string,
  sourcePath: string,
  targetPath: string,
): Promise<ReplaceMediaReferencesResult> {
  if (exactMediaPath(sourcePath, targetPath)) {
    return {
      sourcePath,
      targetPath,
      filmCandidates: 0,
      filmStageModels: 0,
      filmAudioTracks: 0,
      canvasAssets: 0,
      canvasFileNodes: 0,
      canvasDocumentLinks: 0,
      total: 0,
    };
  }
  await assertNoRecoveryReference(workspace, sourcePath);

  let filmCandidates = 0;
  let filmStageModels = 0;
  let filmAudioTracks = 0;
  let canvasAssets = 0;
  let canvasFileNodes = 0;
  let canvasDocumentLinks = 0;

  // 1. Update Film document (candidates, 3D stage models, global audio tracks).
  const film = await readFilm(workspace);
  let filmChanged = false;
  const nextShots = film.shots.map((shot) => {
    let shotChanged = false;
    const candidates = shot.candidates.map((candidate) => {
      if (!exactMediaPath(candidate.path, sourcePath)) return candidate;
      shotChanged = true;
      filmChanged = true;
      filmCandidates += 1;
      return { ...candidate, path: targetPath };
    });
    return shotChanged ? { ...shot, candidates } : shot;
  });
  const nextScenes = film.scenes.map((scene) => {
    if (!scene.stage?.objects.length) return scene;
    let sceneChanged = false;
    const objects = scene.stage.objects.map((object) => {
      if (object.kind !== "model" || !object.path || !exactMediaPath(object.path, sourcePath)) return object;
      sceneChanged = true;
      filmChanged = true;
      filmStageModels += 1;
      return { ...object, path: targetPath };
    });
    return sceneChanged ? { ...scene, stage: { ...scene.stage, objects } } : scene;
  });
  const nextAudioTracks = film.audioTracks?.map((track) => {
    if (!exactMediaPath(track.path, sourcePath)) return track;
    filmChanged = true;
    filmAudioTracks += 1;
    return { ...track, path: targetPath };
  });
  if (filmChanged) {
    const filmDestination = path.join(workspace, ...FILM_FILE.split("/"));
    await mkdir(path.dirname(filmDestination), { recursive: true });
    const temporary = `${filmDestination}.${randomUUID()}.tmp`;
    const nextFilm = {
      ...film,
      revision: film.revision + 1,
      scenes: nextScenes,
      shots: nextShots,
      ...(nextAudioTracks ? { audioTracks: nextAudioTracks } : {}),
    };
    try {
      await writeFile(temporary, `${JSON.stringify(nextFilm, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
      await replaceFile(temporary, filmDestination);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  // 2. Update Canvas manifest, board file nodes, and document Markdown links.
  await withCanvasLock(workspace, async () => {
    const manifest = await readCanvasAssets(workspace);
    let manifestChanged = false;
    for (const asset of Object.values(manifest.assets)) {
      if (!exactMediaPath(asset.path, sourcePath)) continue;
      const oldBase = path.posix.basename(sourcePath);
      asset.path = targetPath;
      if (asset.name === oldBase) asset.name = path.posix.basename(targetPath);
      manifestChanged = true;
      canvasAssets += 1;
    }
    if (manifestChanged) await writeCanvasJson(workspace, "assets.json", manifest);

    const index = await readCanvasIndex(workspace);
    if (!index) return;
    for (const entry of index.boards) {
      const raw = await readCanvasFile(workspace, `boards/${entry.id}.json`);
      if (!raw) continue;
      let parsed: { nodes?: Array<{ type?: string; data?: { path?: string } }> };
      try {
        parsed = JSON.parse(raw) as { nodes?: Array<{ type?: string; data?: { path?: string } }> };
      } catch {
        continue;
      }
      let boardChanged = false;
      for (const node of parsed.nodes ?? []) {
        if (node.type === "file" && typeof node.data?.path === "string" && exactMediaPath(node.data.path, sourcePath)) {
          node.data.path = targetPath;
          boardChanged = true;
          canvasFileNodes += 1;
        }
      }
      if (boardChanged) await writeCanvasJson(workspace, `boards/${entry.id}.json`, parsed);
    }

    for (const docEntry of index.documents) {
      const docPath = `documents/${docEntry.id}.md`;
      const markdown = await readCanvasFile(workspace, docPath);
      if (markdown === undefined) continue;
      let docChanged = false;
      const updated = markdown.replace(/\]\((<?)(\.\.\/\.\.\/[^)\n>]+)(>?)\)/g, (full, open: string, link: string, close: string) => {
        const candidate = canvasLinkPath(link);
        if (!candidate || !exactMediaPath(candidate, sourcePath)) return full;
        docChanged = true;
        canvasDocumentLinks += 1;
        return `](${open}${encodeCanvasLink(targetPath)}${close})`;
      });
      if (docChanged) await writeCanvasFile(workspace, docPath, updated);
    }
  });

  const total = filmCandidates + filmStageModels + filmAudioTracks + canvasAssets + canvasFileNodes + canvasDocumentLinks;
  return {
    sourcePath,
    targetPath,
    filmCandidates,
    filmStageModels,
    filmAudioTracks,
    canvasAssets,
    canvasFileNodes,
    canvasDocumentLinks,
    total,
  };
}

/** Streams a file to compute its SHA-256 hex digest without loading large media into RAM. */
export function hashFileSha256(filePath: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    const onAbort = () => {
      stream.destroy(signal?.reason instanceof Error ? signal.reason : new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", (error) => {
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    stream.once("end", () => {
      signal?.removeEventListener("abort", onAbort);
      resolve(hash.digest("hex"));
    });
  });
}
