import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ProjectState } from "../shared/contracts.js";
import { FILM_FILE } from "../shared/film.js";
import { withCanvasLock } from "./canvas-workspace.js";
import { writeAtomically } from "./checkpoint-objects.js";
import type { CheckpointStore } from "./checkpoints.js";
import type { ProjectWrites } from "./project-writes.js";
import { writeWorkspaceNotice } from "./workspace-notice.js";

const NAMED_CHECKPOINTS_FILE = "named-checkpoints.json";
const MAX_NAMED_CHECKPOINTS = 200;

export class CheckpointIndexCorruptError extends Error {
  readonly indexPath: string;
  constructor(indexPath: string, detail: string) {
    super(`Named checkpoint index is corrupted and was preserved untouched (${indexPath}): ${detail}`);
    this.name = "CheckpointIndexCorruptError";
    this.indexPath = indexPath;
  }
}

export interface NamedProjectCheckpoint {
  id: string;
  name: string;
  note?: string;
  commit: string;
  filmRevision?: number;
  createdAt: string;
}

interface StoredNamedCheckpoints {
  version: 1;
  items: NamedProjectCheckpoint[];
}

const checkpointLocks = new Map<string, Promise<unknown>>();
function withCheckpointIndexLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const result = (checkpointLocks.get(key) ?? Promise.resolve()).catch(() => {}).then(operation);
  checkpointLocks.set(key, result);
  void result.finally(() => {
    if (checkpointLocks.get(key) === result) checkpointLocks.delete(key);
  }).catch(() => {});
  return result;
}

function projectStorageDir(project: Pick<ProjectState, "storagePath" | "workspacePath">): string {
  return project.storagePath ?? path.dirname(project.workspacePath);
}

function namedCheckpointsPath(project: Pick<ProjectState, "storagePath" | "workspacePath">): string {
  return path.join(projectStorageDir(project), NAMED_CHECKPOINTS_FILE);
}

function isValidCheckpointEntry(item: unknown): item is NamedProjectCheckpoint {
  if (!item || typeof item !== "object") return false;
  const candidate = item as Record<string, unknown>;
  return (
    typeof candidate.id === "string" && candidate.id.length > 0
    && typeof candidate.name === "string" && candidate.name.length > 0
    && typeof candidate.commit === "string" && candidate.commit.length > 0
    && typeof candidate.createdAt === "string" && candidate.createdAt.length > 0
    && (candidate.note === undefined || typeof candidate.note === "string")
    && (candidate.filmRevision === undefined || (typeof candidate.filmRevision === "number" && Number.isSafeInteger(candidate.filmRevision)))
  );
}

export async function readNamedProjectCheckpoints(
  project: Pick<ProjectState, "storagePath" | "workspacePath">,
): Promise<NamedProjectCheckpoint[]> {
  const indexPath = namedCheckpointsPath(project);
  let raw: string;
  try {
    raw = await readFile(indexPath, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw cause;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new CheckpointIndexCorruptError(indexPath, cause instanceof Error ? cause.message : "invalid JSON");
  }
  if (!parsed || typeof parsed !== "object" || (parsed as { version?: unknown }).version !== 1 || !Array.isArray((parsed as { items?: unknown }).items)) {
    throw new CheckpointIndexCorruptError(indexPath, "invalid index header or unsupported version");
  }
  const items = (parsed as { items: unknown[] }).items;
  if (!items.every(isValidCheckpointEntry)) {
    throw new CheckpointIndexCorruptError(indexPath, "one or more checkpoint entries are malformed");
  }
  return items;
}

export async function listNamedProjectCheckpointCommits(
  project: Pick<ProjectState, "storagePath" | "workspacePath">,
): Promise<string[]> {
  const items = await readNamedProjectCheckpoints(project);
  return items.map((item) => item.commit);
}

async function writeNamedProjectCheckpoints(
  project: Pick<ProjectState, "storagePath" | "workspacePath">,
  items: NamedProjectCheckpoint[],
  options?: { preserveAll?: boolean },
): Promise<void> {
  const dir = projectStorageDir(project);
  await mkdir(dir, { recursive: true });
  const bounded = options?.preserveAll ? items : items.slice(-MAX_NAMED_CHECKPOINTS);
  await writeAtomically(
    dir,
    namedCheckpointsPath(project),
    `${JSON.stringify({ version: 1, items: bounded } satisfies StoredNamedCheckpoints, null, 2)}\n`,
  );
}

async function readFilmRevisionFromCommit(
  checkpoints: CheckpointStore,
  project: Pick<ProjectState, "storagePath" | "workspacePath">,
  commit: string,
): Promise<number | undefined> {
  try {
    const bytes = await checkpoints.read(project, commit, FILM_FILE);
    if (!bytes) return undefined;
    const parsed = JSON.parse(Buffer.from(bytes).toString("utf8")) as { revision?: unknown };
    return typeof parsed.revision === "number" && Number.isSafeInteger(parsed.revision) ? parsed.revision : undefined;
  } catch {
    return undefined;
  }
}

function jsonResult(details: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(details) }],
    details,
  };
}

export interface ProjectCheckpointToolDeps {
  checkpoints: CheckpointStore;
  writes?: Pick<ProjectWrites, "exclusive" | "changed" | "initialize">;
  snapshot?: (project: ProjectState) => Promise<string>;
  onRestored?: (changed: string[], checkpointId: string, version: string) => void;
}

const exact = { additionalProperties: false };

export function createProjectCheckpointTools(
  project: ProjectState,
  deps: ProjectCheckpointToolDeps,
): ToolDefinition[] {
  const { checkpoints, writes, onRestored } = deps;
  const lockKey = path.resolve(projectStorageDir(project));
  const takeSnapshot = () =>
    deps.snapshot
      ? deps.snapshot(project)
      : withCanvasLock(project.workspacePath, () => checkpoints.snapshot(project));
  const runExclusive = <T>(operation: () => Promise<T>): Promise<T> =>
    withCheckpointIndexLock(lockKey, () =>
      writes ? writes.exclusive(project.id, operation) : operation(),
    );

  return [
    defineTool({
      name: "create_project_checkpoint",
      label: "Create project checkpoint",
      description:
        "Save a named, content-addressed snapshot of the entire project workspace (Film script/shots, Canvas boards/documents/tables, Code files, and media references without duplicating large media bytes). Use before risky multi-step edits so you can preview or roll back cleanly.",
      parameters: Type.Object({
        name: Type.String({ minLength: 1, maxLength: 120, description: "Human-readable label for this checkpoint (e.g. \"Before Scene 3 edits\")." }),
        note: Type.Optional(Type.String({ maxLength: 500, description: "Optional notes describing the milestone." })),
      }, exact),
      executionMode: "sequential",
      execute: async (_id, { name, note }) => {
        const trimmedName = name.trim();
        if (!trimmedName) throw new Error("Checkpoint name cannot be empty.");
        return withCheckpointIndexLock(lockKey, async () => {
          if (await checkpoints.unfinished(project)) {
            throw new Error("Recover the interrupted file restore before creating a new checkpoint.");
          }
          // Validate existing index BEFORE taking a snapshot or writing so a corrupt index is never overwritten.
          const existing = await readNamedProjectCheckpoints(project);
          const commit = await takeSnapshot();
          const filmRevision = await readFilmRevisionFromCommit(checkpoints, project, commit);
          const entry: NamedProjectCheckpoint = {
            id: `cp-${randomUUID().slice(0, 8)}`,
            name: trimmedName,
            ...(note?.trim() ? { note: note.trim() } : {}),
            commit,
            ...(filmRevision !== undefined ? { filmRevision } : {}),
            createdAt: new Date().toISOString(),
          };
          await writeNamedProjectCheckpoints(project, [...existing, entry]);
          return jsonResult({ checkpoint: entry });
        });
      },
    }),
    defineTool({
      name: "list_project_checkpoints",
      label: "List project checkpoints",
      description:
        "List saved named project checkpoints (newest first) with their checkpointId, name, commit hash, filmRevision, and availability.",
      parameters: Type.Object({
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
      }, exact),
      executionMode: "parallel",
      execute: async (_id, { limit = 30 }) => {
        const stored = await readNamedProjectCheckpoints(project);
        const recent = [...stored].reverse().slice(0, limit);
        const items = await Promise.all(recent.map(async (item) => ({
          ...item,
          available: await checkpoints.held(project, item.commit),
        })));
        return jsonResult({ count: items.length, totalCount: stored.length, items });
      },
    }),
    defineTool({
      name: "preview_restore_checkpoint",
      label: "Preview checkpoint restore",
      description:
        "Inspect what files would be added, modified, or removed if the workspace were restored to a saved project checkpoint, without modifying any files. Returns currentCommit and currentFilmRevision that can be passed to restore_project_checkpoint for safe concurrency checking.",
      parameters: Type.Object({
        checkpointId: Type.String({ minLength: 1, maxLength: 120 }),
      }, exact),
      executionMode: "sequential",
      execute: async (_id, { checkpointId }) => {
        const stored = await readNamedProjectCheckpoints(project);
        const target = stored.find((item) => item.id === checkpointId);
        if (!target) throw new Error(`Project checkpoint not found: ${checkpointId}`);
        if (!(await checkpoints.held(project, target.commit))) {
          throw new Error(`Checkpoint "${checkpointId}" snapshot data is no longer available.`);
        }
        const currentCommit = await takeSnapshot();
        const [currentFilmRevision, changes, summary] = await Promise.all([
          readFilmRevisionFromCommit(checkpoints, project, currentCommit),
          checkpoints.diff(project, currentCommit, target.commit),
          checkpoints.summarize(project, currentCommit, target.commit),
        ]);
        return jsonResult({
          checkpoint: target,
          currentCommit,
          ...(currentFilmRevision !== undefined ? { currentFilmRevision } : {}),
          hasChanges: changes.length > 0,
          willChangeCount: changes.length,
          files: changes,
          ...(summary.items ? { items: summary.items } : {}),
        });
      },
    }),
    defineTool({
      name: "restore_project_checkpoint",
      label: "Restore project checkpoint",
      description:
        "Restore the project workspace to a saved named checkpoint inside an exclusive, rollback-safe transaction. Automatically saves a safety backup checkpoint of the pre-restore state inside the same transaction so any failure rolls disk back cleanly. Optionally pass expectedCommit or expectedFilmRevision (from preview_restore_checkpoint) to abort if the workspace changed since previewing.",
      parameters: Type.Object({
        checkpointId: Type.String({ minLength: 1, maxLength: 120 }),
        expectedCommit: Type.Optional(Type.String({ minLength: 7, maxLength: 64 })),
        expectedFilmRevision: Type.Optional(Type.Integer({ minimum: 0 })),
      }, exact),
      executionMode: "sequential",
      execute: async (_id, { checkpointId, expectedCommit, expectedFilmRevision }) => {
        return runExclusive(async () => {
          const stored = await readNamedProjectCheckpoints(project);
          const target = stored.find((item) => item.id === checkpointId);
          if (!target) throw new Error(`Project checkpoint not found: ${checkpointId}`);
          if (!(await checkpoints.held(project, target.commit))) {
            throw new Error(`Checkpoint "${checkpointId}" snapshot data is no longer available.`);
          }
          if (await checkpoints.unfinished(project)) {
            throw new Error("Recover the interrupted file restore before restoring another checkpoint.");
          }

          let beforeFilmRevision: number | undefined;
          let safetyEntry: NamedProjectCheckpoint | undefined;
          const nextVersion = randomUUID();
          const outcome = await withCanvasLock(project.workspacePath, () =>
            checkpoints.restore(
              project,
              target.commit,
              // Transactional commit hook: persist BOTH the safety backup index AND the durable workspace version notice
              // BEFORE finalizing restore. If either write fails (e.g. EPERM on read-only file), roll back the index
              // and let CheckpointStore roll every workspace file back atomically without updating in-memory version or firing events.
              async (previous) => {
                const entry: NamedProjectCheckpoint = {
                  id: `cp-${randomUUID().slice(0, 8)}`,
                  name: `Before restore: ${target.name}`.slice(0, 120),
                  note: `Automatic safety backup before restoring checkpoint ${target.id}`,
                  commit: previous,
                  ...(beforeFilmRevision !== undefined ? { filmRevision: beforeFilmRevision } : {}),
                  createdAt: new Date().toISOString(),
                };
                const latestStored = await readNamedProjectCheckpoints(project);
                // Stage the safety entry WITHOUT evicting the oldest entry until the workspace notice commits,
                // so a double fault (notice failure + index rollback failure) at the 200-item cap never drops entry #0.
                const staged = [...latestStored, entry];
                await writeNamedProjectCheckpoints(project, staged, { preserveAll: true });
                try {
                  const changedPaths = (await checkpoints.diff(project, previous, target.commit)).map((item) => item.path);
                  const notice = `The workspace was restored to named checkpoint "${target.name}" (${target.id}). Inspect the current files before continuing. Changed workspace paths: ${JSON.stringify(changedPaths)}.`;
                  await writeWorkspaceNotice(project, notice, nextVersion);
                } catch (cause) {
                  await writeNamedProjectCheckpoints(project, latestStored, { preserveAll: true }).catch(() => {});
                  throw cause;
                }
                if (staged.length > MAX_NAMED_CHECKPOINTS) {
                  await writeNamedProjectCheckpoints(project, staged).catch(() => {});
                }
                safetyEntry = entry;
              },
              // Pre-apply verification hook: runs against the exact snapshot `checkpoints.restore` captured
              // immediately before applying changes, closing the TOCTOU window completely.
              async (previous) => {
                beforeFilmRevision = await readFilmRevisionFromCommit(checkpoints, project, previous);
                if (expectedFilmRevision !== undefined && beforeFilmRevision !== expectedFilmRevision) {
                  throw new Error(
                    `Film revision changed since preview (expected ${expectedFilmRevision}, found ${beforeFilmRevision ?? "none"}). Run preview_restore_checkpoint again before restoring.`,
                  );
                }
                if (expectedCommit !== undefined) {
                  const drift = await checkpoints.diff(project, expectedCommit, previous);
                  if (drift.length > 0) {
                    const previewPaths = drift.slice(0, 10).map((item) => item.path).join(", ");
                    throw new Error(
                      `Workspace changed since preview (${drift.length} file(s): ${previewPaths}). Run preview_restore_checkpoint again before restoring.`,
                    );
                  }
                }
              },
            ),
          );

          writes?.initialize(project.id, nextVersion);
          onRestored?.(outcome.changed, target.id, nextVersion);

          return jsonResult({
            restored: true,
            checkpointId: target.id,
            name: target.name,
            targetCommit: target.commit,
            previousCommit: outcome.previous,
            safetyCheckpointId: safetyEntry!.id,
            workspaceVersion: nextVersion,
            changedCount: outcome.changed.length,
            changed: outcome.changed,
          });
        });
      },
    }),
  ];
}
