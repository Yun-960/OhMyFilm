import { assertWorkspaceVersion, workspaceVersion } from "./workspace-version.js";
import type { AssetCanvasDocument, ToolJob } from "../shared/contracts.js";
import { isAssetCanvasDocument, withoutContentNodeSizes } from "../shared/asset-canvas.js";
import { normalizeLegacyCharacterModes } from "../shared/canvas-character-tools.js";
import { migrateLegacyAudioNodes } from "../shared/audio-legacy.js";
import { mergeCanvasDocument, type CanvasBoardDetail } from "../shared/canvas-workspace.js";
import { sameJson } from "../shared/same-json.js";
import { cancelCanvasJob, generateCanvasMedia, regenerateCanvasFrom, getCanvasBoard, listCanvasJobs, resumeCanvasVideo, saveCanvasBoard } from "./canvas-api.js";
import { t } from "./i18n.js";

export interface CanvasBoardStorage {
  key: string;
  boardId: string;
  load(force?: boolean): Promise<AssetCanvasDocument>;
  discardDraft?(): void;
  hasUnsavedDraft?(): boolean;
  hasConflict?(): boolean;
  save(canvas: AssetCanvasDocument): Promise<AssetCanvasDocument>;
  refresh(canvas: AssetCanvasDocument): Promise<AssetCanvasDocument | undefined>;
  reconcile(submitted: AssetCanvasDocument, current: AssetCanvasDocument, saved: AssetCanvasDocument): AssetCanvasDocument;
  resolveConflict(version: "local" | "remote", canvas: AssetCanvasDocument): Promise<AssetCanvasDocument>;
  jobs(): Promise<ToolJob[]>;
  generate(nodeId: string): Promise<ToolJob>;
  /** Runs a node and the nodes after it; storage without it can't. */
  regenerate?(nodeId: string): Promise<{ nodes: string[]; job: ToolJob }>;
  resume?(jobId: string): Promise<ToolJob>;
  cancel(jobId: string): Promise<ToolJob>;
}
export interface CanvasBoardConflict { local: AssetCanvasDocument; remote: CanvasBoardDetail }

const canvasOnly = ({ id: _id, ...canvas }: CanvasBoardDetail["board"]): AssetCanvasDocument => normalizeLegacyCharacterModes(canvas);
/** A draft kept in this browser may predate the current node types. */
const storedDraft = (canvas: AssetCanvasDocument): AssetCanvasDocument => withoutContentNodeSizes(normalizeLegacyCharacterModes(migrateLegacyAudioNodes(canvas).value));
const conflictMessage = t("canvas.boardEditedElsewhere");

export function createCanvasBoardStorage({ projectId, boardId, onConflict, flushDocuments }: {
  projectId: string;
  boardId: string;
  onConflict(conflict: CanvasBoardConflict): void;
  flushDocuments(): Promise<void>;
}): CanvasBoardStorage {
  let base: CanvasBoardDetail | undefined;
  let loading: Promise<AssetCanvasDocument> | undefined;
  let operations = Promise.resolve<unknown>(undefined);
  let conflicting: (CanvasBoardConflict & { base: AssetCanvasDocument }) | undefined;
  let recoveredDraft = false;
  let sessionEpoch = 0;
  const version = workspaceVersion(projectId);
  const recoveryKey = `canvas-board:${projectId}:${boardId}${version === "0" ? "" : `:${version}`}`;
  const assertWritable = (local?: AssetCanvasDocument) => {
    assertWorkspaceVersion(projectId, version);
    if (!conflicting) return;
    if (local && !sameJson(local, canvasOnly(conflicting.remote.board)) && !sameJson(local, conflicting.local)) {
      remember(local, conflicting.base);
      conflicting = { ...conflicting, local };
      onConflict({ local, remote: conflicting.remote });
    }
    throw new Error(conflictMessage);
  };
  const remember = (local: AssetCanvasDocument, recoveryBase = canvasOnly(base!.board)) => {
    try { localStorage.setItem(recoveryKey, JSON.stringify({ base: recoveryBase, local })); } catch { /* Disk autosave remains available. */ }
  };
  const conflict = (local: AssetCanvasDocument, remote: CanvasBoardDetail, recoveryBase?: AssetCanvasDocument) => {
    conflicting = { local, remote, base: recoveryBase ?? canvasOnly(base!.board) };
    remember(local, conflicting.base);
    onConflict({ local, remote });
  };
  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    // Revision updates stay serialized even when callers request different operations together.
    const result = operations.catch(() => {}).then(operation);
    operations = result;
    return result;
  };
  const ready = async () => {
    if (loading) await loading;
    if (!base) throw new Error(t("canvas.reloadBeforeSaving"));
  };
  return {
    key: `${projectId}:${boardId}`,
    boardId,
    load: (force = false) => {
      if (force) {
        sessionEpoch += 1;
        loading = undefined;
      }
      // Strict Mode and repeated renders must share one initialized storage session.
      loading ??= (async () => {
        const loadEpoch = sessionEpoch;
        const fetched = await getCanvasBoard(projectId, boardId);
        if (sessionEpoch !== loadEpoch) return canvasOnly(fetched.board);
        base = fetched;
        const activeBase = fetched;
        let canvas = canvasOnly(activeBase.board);
        recoveredDraft = false;
        try {
          const stored = JSON.parse(localStorage.getItem(recoveryKey) ?? "null") as { base: AssetCanvasDocument; local: AssetCanvasDocument } | null;
          const draft = stored && { base: storedDraft(stored.base), local: storedDraft(stored.local) };
          if (draft && isAssetCanvasDocument(draft.base) && isAssetCanvasDocument(draft.local)) {
            const merged = mergeCanvasDocument(draft.base, draft.local, canvas);
            if (merged) {
              canvas = merged;
              recoveredDraft = !sameJson(merged, canvasOnly(activeBase.board));
            } else {
              conflict(draft.local, activeBase, draft.base);
              canvas = draft.local;
              recoveredDraft = !sameJson(draft.local, canvasOnly(activeBase.board));
            }
          }
        } catch { /* Malformed recovery data does not replace the saved board. */ }
        return canvas;
      })();
      const request = loading;
      void request.catch(() => { if (loading === request) loading = undefined; });
      return request;
    },
    discardDraft: () => {
      sessionEpoch += 1;
      conflicting = undefined;
      recoveredDraft = false;
      try { localStorage.removeItem(recoveryKey); } catch { /* Ignore storage errors when discarding draft. */ }
    },
    hasUnsavedDraft: () => recoveredDraft,
    hasConflict: () => Boolean(conflicting),
    save: (local) => {
      // Capture sessionEpoch BEFORE queuing so a discard/reload invalidates already-queued saves too.
      const queuedEpoch = sessionEpoch;
      return enqueue(async () => {
        if (sessionEpoch !== queuedEpoch) return base ? canvasOnly(base.board) : local;
        await ready();
        if (sessionEpoch !== queuedEpoch) return canvasOnly(base!.board);
        assertWritable(local);
        // Pin the three-way merge base at save start so a concurrent reload/discard
        // can never swap `base` underneath an in-flight 409 retry and overwrite external edits.
        let mergeBase = canvasOnly(base!.board);
        let revision = base!.revision;
        // The board as loaded, its keys perhaps in another order, is not an edit.
        if (sameJson(local, mergeBase)) {
          recoveredDraft = false;
          try { localStorage.removeItem(recoveryKey); } catch { /* The disk version is already saved. */ }
          return local;
        }
        let outgoing = local;
        for (let attempt = 0; attempt < 3; attempt++) {
          if (sessionEpoch !== queuedEpoch) return canvasOnly(base!.board);
          remember(outgoing, mergeBase);
          try {
            const saved = await saveCanvasBoard(projectId, { board: { ...outgoing, id: boardId }, revision }, version);
            if (sessionEpoch !== queuedEpoch) return canvasOnly(base!.board);
            base = saved;
            recoveredDraft = false;
            loading = Promise.resolve(canvasOnly(saved.board));
            try { localStorage.removeItem(recoveryKey); } catch { /* A saved board remains usable without storage. */ }
            return canvasOnly(base.board);
          } catch (cause) {
            if (sessionEpoch !== queuedEpoch) return canvasOnly(base!.board);
            if ((cause as { status?: number }).status !== 409 || (cause as { code?: string }).code === "workspace_stale") throw cause;
            const remote = await getCanvasBoard(projectId, boardId);
            if (sessionEpoch !== queuedEpoch) return canvasOnly(base!.board);
            const merged = mergeCanvasDocument(mergeBase, outgoing, canvasOnly(remote.board));
            if (!merged) { conflict(outgoing, remote, mergeBase); throw new Error(conflictMessage); }
            // Keep shared `base` pinned to the last server-confirmed version until the retry actually succeeds;
            // advancing `base` early would cause a subsequent retry after network failure to overwrite remote edits.
            mergeBase = canvasOnly(remote.board);
            revision = remote.revision;
            outgoing = merged;
          }
        }
        throw new Error("The board keeps changing. Try saving again.");
      });
    },
    refresh: (local) => {
      // Capture sessionEpoch BEFORE queuing so an in-flight or queued refresh can never resurrect a discarded draft.
      const queuedEpoch = sessionEpoch;
      return enqueue(async () => {
        if (sessionEpoch !== queuedEpoch) return;
        await ready();
        if (sessionEpoch !== queuedEpoch) return;
        assertWritable(local);
        const remote = await getCanvasBoard(projectId, boardId, base!.revision);
        if (sessionEpoch !== queuedEpoch) return;
        if (!remote || remote.revision === base!.revision) return;
        const merged = mergeCanvasDocument(canvasOnly(base!.board), local, canvasOnly(remote.board));
        if (!merged) { conflict(local, remote); throw new Error(conflictMessage); }
        base = remote;
        if (!sameJson(merged, canvasOnly(remote.board))) remember(merged);
        loading = Promise.resolve(merged);
        return merged;
      });
    },
    reconcile: (submitted, current, saved) => {
      const merged = mergeCanvasDocument(submitted, current, saved);
      if (merged) return merged;
      conflict(current, base!, submitted);
      throw new Error(conflictMessage);
    },
    resolveConflict: (choice, local) => {
      const queuedEpoch = sessionEpoch;
      return enqueue(async () => {
        if (sessionEpoch !== queuedEpoch) return base ? canvasOnly(base.board) : local;
        await ready();
        if (sessionEpoch !== queuedEpoch) return canvasOnly(base!.board);
        assertWorkspaceVersion(projectId, version);
        const remote = await getCanvasBoard(projectId, boardId);
        if (sessionEpoch !== queuedEpoch) return canvasOnly(base!.board);
        if (choice === "local") {
          const outgoing = conflicting ? mergeCanvasDocument(canvasOnly(conflicting.remote.board), local, canvasOnly(remote.board)) : local;
          if (!outgoing) {
            conflict(local, remote);
            throw new Error("The board changed again. Review the latest version before choosing.");
          }
          remember(outgoing);
          const saved = await saveCanvasBoard(projectId, { board: { ...outgoing, id: boardId }, revision: remote.revision }, version);
          if (sessionEpoch !== queuedEpoch) return canvasOnly(base!.board);
          base = saved;
        } else base = remote;
        conflicting = undefined;
        recoveredDraft = false;
        loading = Promise.resolve(canvasOnly(base!.board));
        try { localStorage.removeItem(recoveryKey); } catch { /* The selected version is saved on disk. */ }
        return canvasOnly(base!.board);
      });
    },
    jobs: async () => (await listCanvasJobs(projectId)).filter((job) => job.context?.boardId === boardId),
    generate: async (nodeId) => {
      assertWritable();
      await flushDocuments();
      assertWritable();
      return generateCanvasMedia(projectId, boardId, nodeId, version);
    },
    regenerate: async (nodeId) => {
      assertWritable();
      await flushDocuments();
      assertWritable();
      return regenerateCanvasFrom(projectId, boardId, nodeId, version);
    },
    resume: (jobId) => resumeCanvasVideo(projectId, jobId, version),
    cancel: (jobId) => cancelCanvasJob(projectId, jobId),
  };
}
