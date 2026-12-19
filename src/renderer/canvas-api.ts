import type { CanvasTableDetail, CanvasTableGenerationRequest, CanvasTableGenerationResponse } from "../shared/canvas-table.js";
import type { AgentModelRef, AssetCanvasTextGenerationResponse, AssetCanvasTextGenerationSource, TextEffort, ToolJob } from "../shared/contracts.js";
import type { CanvasDocumentDetail, CanvasDocumentGenerationRequest, CanvasDocumentGenerationResponse } from "../shared/canvas-document.js";
import type { CanvasBoardDetail, CanvasWorkspaceDetail, CanvasWorkspaceIndex } from "../shared/canvas-workspace.js";
import type { CanvasAssetCatalogEntry } from "../shared/canvas-assets.js";
import type { CanvasMediaOperation, ImageGrade } from "../shared/media-tools.js";
import type { PixelArtCheckBatch } from "../shared/pixel-art-check.js";
import { request } from "./api.js";
import type { WorkspaceRequestInit } from "./workspace-version.js";
import { t } from "./i18n.js";

const base = (projectId: string) => `/projects/${encodeURIComponent(projectId)}/canvas`;
const query = (documentId?: string) => documentId ? `?documentId=${encodeURIComponent(documentId)}` : "";
export function getCanvasWorkspace(id: string): Promise<CanvasWorkspaceDetail>;
export function getCanvasWorkspace(id: string, knownRevision: string): Promise<CanvasWorkspaceDetail | undefined>;
export function getCanvasWorkspace(id: string, knownRevision?: string): Promise<CanvasWorkspaceDetail | undefined> {
  return canvasRequest(`${base(id)}/workspace` + (knownRevision ? `?knownRevision=${encodeURIComponent(knownRevision)}` : ""));
}
export const setMainCanvasDocument = (id: string, documentId: string, version?: string): Promise<void> => canvasRequest(`${base(id)}/main-document`, { method: "PUT", body: JSON.stringify({ documentId }), workspaceVersion: version });
export function getCanvasBoard(id: string, boardId: string): Promise<CanvasBoardDetail>;
export function getCanvasBoard(id: string, boardId: string, knownRevision: string): Promise<CanvasBoardDetail | undefined>;
export function getCanvasBoard(id: string, boardId: string, knownRevision?: string): Promise<CanvasBoardDetail | undefined> {
  return canvasRequest(`${base(id)}/boards/${encodeURIComponent(boardId)}` + (knownRevision ? `?knownRevision=${encodeURIComponent(knownRevision)}` : ""));
}
export const saveCanvasBoard = (id: string, detail: CanvasBoardDetail, version?: string): Promise<CanvasBoardDetail> => canvasRequest(`${base(id)}/boards/${encodeURIComponent(detail.board.id)}`, { method: "PUT", body: JSON.stringify(detail), workspaceVersion: version });
export const createCanvasBoard = (id: string, name: string, version?: string): Promise<CanvasWorkspaceIndex> => canvasRequest(`${base(id)}/boards`, { method: "POST", body: JSON.stringify({ name }), workspaceVersion: version });
export const changeCanvasBoard = (id: string, boardId: string, patch: { name?: string; direction?: number }, version?: string): Promise<CanvasWorkspaceIndex> => canvasRequest(`${base(id)}/boards/${encodeURIComponent(boardId)}`, { method: "PATCH", body: JSON.stringify(patch), workspaceVersion: version });
export const deleteCanvasBoard = (id: string, boardId: string, version?: string): Promise<CanvasWorkspaceIndex> => canvasRequest(`${base(id)}/boards/${encodeURIComponent(boardId)}`, { method: "DELETE", workspaceVersion: version });
export const createCanvasDocument = (id: string, title: string, version?: string): Promise<CanvasDocumentDetail> => canvasRequest(`${base(id)}/documents`, { method: "POST", body: JSON.stringify({ title }), workspaceVersion: version });
export const getCanvasDocument = (id: string, documentId?: string): Promise<CanvasDocumentDetail | null> => canvasRequest(`${base(id)}${query(documentId)}`);
export const saveCanvasDocument = (id: string, detail: CanvasDocumentDetail, documentId?: string, version?: string): Promise<CanvasDocumentDetail> => canvasRequest(`${base(id)}${query(documentId)}`, { method: "PUT", body: JSON.stringify(detail), workspaceVersion: version });
export const insertCanvasImage = (id: string, documentId: string, assetId: string, version?: string): Promise<CanvasDocumentDetail> => canvasRequest(`${base(id)}/documents/${encodeURIComponent(documentId)}/images`, { method: "POST", body: JSON.stringify({ assetId }), workspaceVersion: version });
export const listCanvasJobs = (id: string): Promise<ToolJob[]> => canvasRequest(`${base(id)}/jobs`);
/** Runs a node and the nodes after it, in order; `nodes` is the plan, `job` the first run. */
export const regenerateCanvasFrom = (id: string, boardId: string, nodeId: string, version?: string): Promise<{ nodes: string[]; job: ToolJob }> => request(`${base(id)}/boards/${encodeURIComponent(boardId)}/nodes/${encodeURIComponent(nodeId)}/regenerate`, { method: "POST", workspaceVersion: version });
export const generateCanvasMedia = (id: string, boardId: string, nodeId: string, version?: string): Promise<ToolJob> => request(`${base(id)}/boards/${encodeURIComponent(boardId)}/nodes/${encodeURIComponent(nodeId)}/generate`, { method: "POST", workspaceVersion: version });
export const cancelCanvasJob = (id: string, jobId: string): Promise<ToolJob> => canvasRequest(`${base(id)}/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" });
export const resumeCanvasVideo = (id: string, jobId: string, version?: string): Promise<ToolJob> => canvasRequest(`${base(id)}/jobs/${encodeURIComponent(jobId)}/resume`, { method: "POST", workspaceVersion: version });
export const generateCanvasText = (id: string, instruction: string, model: AgentModelRef, effort: TextEffort, referenceSource?: AssetCanvasTextGenerationSource, version?: string): Promise<AssetCanvasTextGenerationResponse> => request(`${base(id)}/text/generate`, { method: "POST", body: JSON.stringify({ instruction, model, ...effort, referenceSource }), workspaceVersion: version });
export const generateCanvasDocument = (id: string, documentId: string, input: CanvasDocumentGenerationRequest, version?: string): Promise<CanvasDocumentGenerationResponse> => request(`${base(id)}/documents/${encodeURIComponent(documentId)}/generate`, { method: "POST", body: JSON.stringify(input), workspaceVersion: version });
export type { CanvasMediaOperation } from "../shared/media-tools.js";
export interface CanvasMediaRequest {
  boardId?: string;
  operation: CanvasMediaOperation;
  assetIds: string[];
  options?: Record<string, unknown>;
}
export type CanvasMediaResult =
  | { kind: "asset"; asset: CanvasAssetCatalogEntry }
  | { kind: "assets"; assets: CanvasAssetCatalogEntry[] }
  | { kind: "download"; path: string; name: string; mediaType: string; frameCount?: number }
  | { kind: "text"; text: string }
  | { kind: "pixel-check"; checks: PixelArtCheckBatch };
export const runCanvasMedia = (id: string, input: CanvasMediaRequest): Promise<CanvasMediaResult> => request(`${base(id)}/media`, { method: "POST", body: JSON.stringify(input) });
export const previewCanvasImageGrade = (id: string, assetId: string, grade: ImageGrade, signal: AbortSignal): Promise<{ imageBase64: string }> => request(`${base(id)}/media/grade-preview`, { method: "POST", body: JSON.stringify({ assetId, grade }), signal });

export const createCanvasTable = (id: string, title: string, version?: string): Promise<CanvasTableDetail> => canvasRequest(`${base(id)}/tables`, { method: "POST", body: JSON.stringify({ title }), workspaceVersion: version });
export const getCanvasTable = (id: string, tableId: string): Promise<CanvasTableDetail> => canvasRequest(`${base(id)}/tables/${encodeURIComponent(tableId)}`);
export const saveCanvasTable = (id: string, detail: CanvasTableDetail, version?: string): Promise<CanvasTableDetail> => canvasRequest(`${base(id)}/tables/${encodeURIComponent(detail.table.id)}`, { method: "PUT", body: JSON.stringify(detail), workspaceVersion: version });
export const generateCanvasTable = (id: string, tableId: string, input: CanvasTableGenerationRequest, version?: string): Promise<CanvasTableGenerationResponse> => request(`${base(id)}/tables/${encodeURIComponent(tableId)}/generate`, { method: "POST", body: JSON.stringify(input), workspaceVersion: version });

const CANVAS_REQUEST_TIMEOUT_MS = 10_000;
const CANVAS_SLOW_REQUEST_LOG_MS = 3_000;

function isRetriableCanvasError(cause: unknown, timedOut: boolean): boolean {
  if (timedOut) return true;
  if (cause && typeof cause === "object" && "status" in cause && typeof (cause as { status?: unknown }).status === "number") {
    const status = (cause as { status: number }).status;
    return status >= 500 || status === 408;
  }
  return true;
}

// Local canvas I/O should settle before the desktop close handshake expires.
// Idempotent GET reads retry once after a transient timeout so temporary daemon congestion recovers automatically.
async function canvasRequest<T>(path: string, init: WorkspaceRequestInit = {}): Promise<T> {
  const isRead = !init.method || init.method.toUpperCase() === "GET";
  const maxAttempts = isRead ? 2 : 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    const signal = AbortSignal.timeout(CANVAS_REQUEST_TIMEOUT_MS);
    try {
      const result = await request<T>(path, { ...init, signal });
      const elapsed = (typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt;
      if (elapsed >= CANVAS_SLOW_REQUEST_LOG_MS) {
        console.warn(`[canvas] slow request (${Math.round(elapsed)}ms, attempt ${attempt}): ${path}`);
      }
      return result;
    } catch (cause) {
      const timedOut = signal.aborted;
      const elapsed = (typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt;
      if (isRead && attempt < maxAttempts && isRetriableCanvasError(cause, timedOut)) {
        console.warn(`[canvas] retrying read after ${Math.round(elapsed)}ms (${timedOut ? "timeout" : "error"}): ${path}`);
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      if (timedOut) throw new Error(t("canvas.timeout"));
      throw cause;
    }
  }
  throw new Error(t("canvas.timeout"));
}
