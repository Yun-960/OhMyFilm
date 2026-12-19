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

const NAMED_CHECKPOINTS_FILE = "named-checkpoints.json";
const MAX_NAMED_CHECKPOINTS = 200;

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

function projectStorageDir(project: Pick<ProjectState, "storagePath" | "workspacePath">): string {
  return project.storagePath ?? path.dirname(project.workspacePath);
}

function namedCheckpointsPath(project: Pick<ProjectState, "storagePath" | "workspacePath">): string {
  return path.join(projectStorageDir(project), NAMED_CHECKPOINTS_FILE);
}

export async function readNamedProjectCheckpoints(
  project: Pick<ProjectState, "storagePath" | "workspacePath">,
): Promise<NamedProjectCheckpoint[]> {
  try {
    const raw = await readFile(namedCheckpointsPath(project), "utf8");
    const parsed = JSON.parse(raw) as Partial<StoredNamedCheckpoints>;
    if (!Array.isArray(parsed.items)) return [];
    return parsed.items.filter(
      (item): item is NamedProjectCheckpoint =>
        Boolean(item)
        && typeof item.id === "string"
        && typeof item.name === "string"
        && typeof item.commit === "string"
        && typeof item.createdAt === "string",
    );
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
    return [];
  }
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
): Promise<void> {
  const dir = projectStorageDir(project);
  await mkdir(dir, { recursive: true });
  const bounded = items.slice(-MAX_NAMED_CHECKPOINTS);
  await writeAtomically(
    dir,
    namedCheckpointsPath(project),
    `${JSON.stringify({ version: 1, items: bounded } satisfies StoredNamedCheckpoints, null, 2)}\n`,
  );
}

async function readFilmRevision(workspacePath: string): Promise<number | undefined> {
  try {
    const raw = await readFile(path.join(workspacePath, FILM_FILE), "utf8");
    const parsed = JSON.parse(raw) as { revision?: unknown };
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
  snapshot?: (project: ProjectState) => Promise<string>;
  onRestored?: (changed: string[], checkpointId: string) => void;
}

const exact = { additionalProperties: false };

export function createProjectCheckpointTools(
  project: ProjectState,
  deps: ProjectCheckpointToolDeps,
): ToolDefinition[] {
  const { checkpoints, onRestored } = deps;
  const takeSnapshot = () =>
    deps.snapshot
      ? deps.snapshot(project)
      : withCanvasLock(project.workspacePath, () => checkpoints.snapshot(project));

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
        const [commit, filmRevision] = await Promise.all([
          takeSnapshot(),
          readFilmRevision(project.workspacePath),
        ]);
        const entry: NamedProjectCheckpoint = {
          id: `cp-${randomUUID().slice(0, 8)}`,
          name: trimmedName,
          ...(note?.trim() ? { note: note.trim() } : {}),
          commit,
          ...(filmRevision !== undefined ? { filmRevision } : {}),
          createdAt: new Date().toISOString(),
        };
        const existing = await readNamedProjectCheckpoints(project);
        await writeNamedProjectCheckpoints(project, [...existing, entry]);
        return jsonResult({ checkpoint: entry });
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
        const [currentCommit, currentFilmRevision] = await Promise.all([
          takeSnapshot(),
          readFilmRevision(project.workspacePath),
        ]);
        const [changes, summary] = await Promise.all([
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
        "Restore the project workspace to a saved named checkpoint. Automatically saves a safety backup checkpoint of the pre-restore state so the restore itself is reversible. Optionally pass expectedCommit or expectedFilmRevision (from preview_restore_checkpoint) to abort if the workspace changed since previewing.",
      parameters: Type.Object({
        checkpointId: Type.String({ minLength: 1, maxLength: 120 }),
        expectedCommit: Type.Optional(Type.String({ minLength: 7, maxLength: 64 })),
        expectedFilmRevision: Type.Optional(Type.Integer({ minimum: 0 })),
      }, exact),
      executionMode: "sequential",
      execute: async (_id, { checkpointId, expectedCommit, expectedFilmRevision }) => {
        const stored = await readNamedProjectCheckpoints(project);
        const target = stored.find((item) => item.id === checkpointId);
        if (!target) throw new Error(`Project checkpoint not found: ${checkpointId}`);
        if (!(await checkpoints.held(project, target.commit))) {
          throw new Error(`Checkpoint "${checkpointId}" snapshot data is no longer available.`);
        }
        if (await checkpoints.unfinished(project)) {
          throw new Error("Recover the interrupted file restore before restoring another checkpoint.");
        }
        if (expectedFilmRevision !== undefined) {
          const currentFilmRevision = await readFilmRevision(project.workspacePath);
          if (currentFilmRevision !== expectedFilmRevision) {
            throw new Error(
              `Film revision changed since preview (expected ${expectedFilmRevision}, found ${currentFilmRevision ?? "none"}). Run preview_restore_checkpoint again before restoring.`,
            );
          }
        }
        if (expectedCommit !== undefined) {
          const currentCommit = await takeSnapshot();
          const drift = await checkpoints.diff(project, expectedCommit, currentCommit);
          if (drift.length > 0) {
            const previewPaths = drift.slice(0, 10).map((item) => item.path).join(", ");
            throw new Error(
              `Workspace changed since preview (${drift.length} file(s): ${previewPaths}). Run preview_restore_checkpoint again before restoring.`,
            );
          }
        }

        const beforeFilmRevision = await readFilmRevision(project.workspacePath);
        const outcome = await withCanvasLock(project.workspacePath, () =>
          checkpoints.restore(project, target.commit),
        );

        // Save an automatic safety checkpoint pointing to the pre-restore workspace so rollback is reversible.
        const safetyEntry: NamedProjectCheckpoint = {
          id: `cp-${randomUUID().slice(0, 8)}`,
          name: `Before restore: ${target.name}`.slice(0, 120),
          note: `Automatic safety backup before restoring checkpoint ${target.id}`,
          commit: outcome.previous,
          ...(beforeFilmRevision !== undefined ? { filmRevision: beforeFilmRevision } : {}),
          createdAt: new Date().toISOString(),
        };
        const latestStored = await readNamedProjectCheckpoints(project);
        await writeNamedProjectCheckpoints(project, [...latestStored, safetyEntry]);
        onRestored?.(outcome.changed, target.id);

        return jsonResult({
          restored: true,
          checkpointId: target.id,
          name: target.name,
          targetCommit: target.commit,
          previousCommit: outcome.previous,
          safetyCheckpointId: safetyEntry.id,
          changedCount: outcome.changed.length,
          changed: outcome.changed,
        });
      },
    }),
  ];
}
