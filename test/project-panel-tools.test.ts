import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { createCanvasBoard } from "../src/shared/canvas-workspace.js";
import { emptyFilm, FILM_FILE } from "../src/shared/film.js";
import { readCanvasAssets, registerCanvasAsset } from "../src/daemon/canvas-assets.js";
import { writeCanvasJson } from "../src/daemon/canvas-files.js";
import { createProjectPanelTools } from "../src/daemon/project-panel-tools.js";
import { createProjectCheckpointTools } from "../src/daemon/project-checkpoints.js";
import { CheckpointStore } from "../src/daemon/checkpoints.js";
import { createEditorControlTools, EditorControl } from "../src/daemon/editor-control.js";
import { ProjectWrites } from "../src/daemon/project-writes.js";
import { ProjectManager } from "../src/daemon/projects.js";
import { readWorkspaceVersion } from "../src/daemon/workspace-notice.js";

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "ohmyfilm-project-panels-"));
  const manager = new ProjectManager(directory);
  const project = await manager.create("Project panels");
  const changes: string[][] = [];
  const tools = createProjectPanelTools(project, manager, { writes: new ProjectWrites(), onChanged: (paths) => changes.push(paths) });
  const run = async <Details = unknown>(name: string, args: Record<string, unknown> = {}) => {
    const result = await tools.find((tool) => tool.name === name)!.execute("test", args, undefined, undefined, {} as never);
    return { ...result, details: result.details as Details };
  };
  return { project, run, changes, workspace: project.workspacePath, cleanup: () => rm(directory, { recursive: true, force: true }) };
}

describe("project panel MCP tools", () => {
  it("uses file revisions to serialize saves and keeps private paths out of Code", async () => {
    const { run, changes, workspace, cleanup } = await fixture();
    try {
      await run("create_project_entry", { name: "notes", kind: "folder" });
      await run("create_project_entry", { parent: "notes", name: "scene.md", kind: "file" });
      const source = "notes/scene.md";
      const { details } = await run<{ revision: string }>("read_project_file", { path: source });
      const saves = await Promise.allSettled(["First edit", "Second edit"].map((content) => run("write_project_file", { path: source, revision: details.revision, content })));
      expect(saves.map((save) => save.status)).toEqual(["fulfilled", "rejected"]);
      expect(await readFile(path.join(workspace, source), "utf8")).toBe("First edit");
      await expect(run("delete_project_entry", { path: "notes" })).rejects.toMatchObject({ statusCode: 409 });

      await writeFile(path.join(workspace, ".env"), "private test value");
      await expect(run("read_project_file", { path: ".env" })).rejects.toMatchObject({ statusCode: 400 });
      await expect(run("read_project_file", { path: "../other.md" })).rejects.toMatchObject({ statusCode: 400 });
      await expect(run("rename_project_entry", { path: source, name: ".env" })).rejects.toMatchObject({ statusCode: 400 });
      const files = (await run<{ items: { path: string }[] }>("list_project_files")).details.items.map((file) => file.path);
      expect(files).toContain(source);
      expect(files).not.toContain(".env");
      await expect(run("rename_project_entry", { path: source, name: "renamed.md" })).resolves.toMatchObject({ details: { path: "notes/renamed.md" } });
      await expect(run("delete_project_entry", { path: "notes/renamed.md" })).resolves.toMatchObject({ details: { deleted: true } });
      expect(changes).toEqual([["notes"], [source], [source], [source, "notes/renamed.md"], ["notes/renamed.md"]]);
    } finally { await cleanup(); }
  });

  it("imports and previews media and protects active Film and Canvas references", async () => {
    const { run, workspace, cleanup } = await fixture();
    try {
      const image = await sharp({ create: { width: 6, height: 4, channels: 3, background: "#ccaabb" } }).png().toBuffer();
      await writeFile(path.join(workspace, "source.png"), image);
      const imported = (await run<{ path: string }>("import_project_media", { path: "source.png", name: "prop" })).details.path;
      const registration = await registerCanvasAsset(workspace, { name: "prop.png", path: imported });
      const inspected = await run("inspect_project_media", { assetId: registration.id, includeImage: true });
      expect(inspected.details).toMatchObject({ path: imported, width: 6, height: 4, assetIds: [registration.id], hasPreview: true });
      expect(inspected.content[1]).toMatchObject({ type: "image", mimeType: "image/jpeg" });
      expect((await run<{ items: unknown[] }>("list_project_media", { query: "prop", mediaType: "image" })).details.items).toEqual([
        expect.objectContaining({ path: imported, assetIds: [registration.id], origin: "uploaded" }),
      ]);

      const board = createCanvasBoard();
      const position = { x: 0, y: 0 };
      board.nodes.push({ id: "photo", type: "asset", position, data: { assetId: registration.id, mediaType: "image" } });
      board.editorLayout.nodes.photo = position;
      const { editorLayout, ...content } = board;
      await writeCanvasJson(workspace, `boards/${board.id}.json`, { ...content, nodes: content.nodes.map(({ position: _, ...node }) => node) });
      await writeCanvasJson(workspace, `editor/${board.id}.json`, editorLayout);
      await writeCanvasJson(workspace, "index.json", { version: 1, boards: [{ id: board.id, name: "Board" }], documents: [] });
      await expect(run("delete_project_media", { path: imported })).rejects.toThrow(/Canvas board/);
      await expect(run("rename_project_media", { path: imported, name: "changed" })).rejects.toThrow(/Canvas board/);
      expect(await readFile(path.join(workspace, imported))).toEqual(image);

      const film = emptyFilm();
      film.scenes.push({ id: "scene-1", title: "Scene", summary: "" });
      film.shots.push({ id: "shot-1", sceneId: "scene-1", title: "Shot", prompt: "", durationSeconds: 5,
        candidates: [{ id: "candidate-1", kind: "image", path: "source.png", name: "Original", createdAt: new Date().toISOString() }] });
      await mkdir(path.dirname(path.join(workspace, FILM_FILE)), { recursive: true });
      await writeFile(path.join(workspace, FILM_FILE), JSON.stringify(film));
      await expect(run("rename_project_media", { path: "source.png", name: "changed" })).rejects.toThrow(/Film panel/);

      await expect(run("import_project_media", { path: "source.png", name: "spare" })).resolves.toMatchObject({ details: { sourcePath: "source.png" } });
      const spare = (await run<{ items: { path: string }[] }>("list_project_media", { query: "spare" })).details.items[0].path;
      const spareAsset = await registerCanvasAsset(workspace, { name: "spare.png", path: spare });
      const rename = (await run<{ path: string }>("rename_project_media", { assetId: spareAsset.id, name: "replacement" })).details;
      expect(rename.path).toMatch(/replacement\.png$/);
      expect((await readCanvasAssets(workspace)).assets[spareAsset.id].path).toBe(rename.path);
      await expect(run("delete_project_media", { assetId: spareAsset.id })).resolves.toMatchObject({ details: { path: rename.path, deleted: true } });
      expect((await readCanvasAssets(workspace)).assets[spareAsset.id]).toBeUndefined();
    } finally { await cleanup(); }
  });

  it("reads, searches, and patches large text files beyond 256 KiB with full-file revisions", async () => {
    const { run, workspace, cleanup } = await fixture();
    try {
      await mkdir(path.join(workspace, "production"), { recursive: true });
      const lines = Array.from({ length: 4_000 }, (_, index) =>
        `{"shot":${index + 1},"note":"${"A".repeat(80)}","marker":"ITEM_${index + 1}"}`,
      );
      const largeFile = "production/shot-plan.json";
      await writeFile(path.join(workspace, largeFile), lines.join("\n"), "utf8");
      await writeFile(path.join(workspace, "production/readme.txt"), "Shot plan overview\nITEM_3500 reference\n", "utf8");

      const firstChunk = await run<{
        content: string;
        truncated?: boolean;
        hasMore?: boolean;
        revision?: string;
        totalLines?: number;
        startLine?: number;
        endLine?: number;
      }>("read_project_file", { path: largeFile });
      expect(firstChunk.details.truncated).toBe(true);
      expect(firstChunk.details.hasMore).toBe(true);
      expect(firstChunk.details.totalLines).toBe(4_000);
      expect(firstChunk.details.startLine).toBe(1);
      expect(firstChunk.details.endLine).toBeLessThan(4_000);
      expect(firstChunk.details.revision).toMatch(/^[a-f0-9]{64}$/);

      const tail = await run<{ content: string; startLine: number; endLine: number; hasMore: boolean; revision: string }>(
        "read_project_file",
        { path: largeFile, startLine: 3_500, endLine: 3_502 },
      );
      expect(tail.details.revision).toBe(firstChunk.details.revision);
      expect(tail.details.startLine).toBe(3_500);
      expect(tail.details.endLine).toBe(3_502);
      expect(tail.details.hasMore).toBe(true);
      expect(tail.details.content).toContain("ITEM_3500");
      expect(tail.details.content.split("\n")).toHaveLength(3);

      const searched = await run<{ items: Array<{ path: string; line: number; text: string }>; total: number }>(
        "search_project_files",
        { query: "ITEM_3500", directory: "production" },
      );
      expect(searched.details.total).toBe(2);
      expect(searched.details.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: largeFile, line: 3_500 }),
        expect.objectContaining({ path: "production/readme.txt", line: 2 }),
      ]));

      // Patch by exact text on the >350 KiB file.
      const patched = await run<{ revision: string; changed: boolean; lines: number }>("patch_project_file", {
        path: largeFile,
        revision: tail.details.revision,
        edits: [{ oldText: '"marker":"ITEM_3500"', newText: '"marker":"ITEM_3500_UPDATED"' }],
      });
      expect(patched.details.changed).toBe(true);
      expect(patched.details.lines).toBe(4_000);
      // Stale revision must be rejected with 409.
      await expect(run("patch_project_file", {
        path: largeFile,
        revision: tail.details.revision,
        edits: [{ oldText: "ITEM_1", newText: "ITEM_1_BAD" }],
      })).rejects.toMatchObject({ statusCode: 409 });

      // Patch by 1-based lineRange using the new revision.
      const patchedLine = await run<{ revision: string; changed: boolean }>("patch_project_file", {
        path: largeFile,
        revision: patched.details.revision,
        lineRange: { startLine: 3_501, endLine: 3_501, newText: '{"shot":3501,"patched":true}' },
      });
      expect(patchedLine.details.changed).toBe(true);
      const reread = await run<{ content: string }>("read_project_file", { path: largeFile, startLine: 3_500, endLine: 3_501 });
      expect(reread.details.content).toContain("ITEM_3500_UPDATED");
      expect(reread.details.content).toContain('{"shot":3501,"patched":true}');
    } finally { await cleanup(); }
  });

  it("audits media references, finds unused and duplicate media, batch moves/deletes, and replaces references", async () => {
    const { run, workspace, cleanup } = await fixture();
    try {
      const redPng = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#cc2222" } }).png().toBuffer();
      const bluePng = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#2244cc" } }).png().toBuffer();
      await writeFile(path.join(workspace, "hero.png"), redPng);
      await writeFile(path.join(workspace, "hero-copy.png"), redPng);
      await writeFile(path.join(workspace, "alt.png"), bluePng);
      await writeFile(path.join(workspace, "unused.png"), bluePng);

      // Reference hero.png in both Film (shot candidate) and Canvas (asset node + document link).
      const asset = await registerCanvasAsset(workspace, { name: "hero.png", path: "hero.png" });
      const board = createCanvasBoard();
      board.nodes.push({ id: "img-node", type: "asset", position: { x: 0, y: 0 }, data: { assetId: asset.id, mediaType: "image" } });
      board.editorLayout.nodes["img-node"] = { x: 0, y: 0 };
      const { editorLayout, ...boardContent } = board;
      await writeCanvasJson(workspace, `boards/${board.id}.json`, { ...boardContent, nodes: boardContent.nodes.map(({ position: _, ...node }) => node) });
      await writeCanvasJson(workspace, `editor/${board.id}.json`, editorLayout);
      await mkdir(path.join(workspace, "canvas", "documents"), { recursive: true });
      await writeFile(path.join(workspace, "canvas", "documents", "doc-1.md"), "# Notes\n![Hero](../../hero.png)\n", "utf8");
      await writeCanvasJson(workspace, "index.json", {
        version: 1,
        boards: [{ id: board.id, name: "Main" }],
        documents: [{ id: "doc-1", title: "Notes" }],
      });
      const film = emptyFilm();
      film.scenes.push({ id: "scene-1", title: "S1", summary: "" });
      film.shots.push({
        id: "shot-1", sceneId: "scene-1", title: "Shot 1", prompt: "", durationSeconds: 3,
        candidates: [{ id: "cand-1", kind: "image", path: "hero.png", name: "Hero", createdAt: new Date().toISOString() }],
      });
      await mkdir(path.dirname(path.join(workspace, FILM_FILE)), { recursive: true });
      await writeFile(path.join(workspace, FILM_FILE), JSON.stringify(film));

      const refs = await run<{ referenced: boolean; referenceCount: number; items: Array<{ panel: string; kind: string }> }>(
        "query_media_references",
        { path: "hero.png" },
      );
      expect(refs.details.referenced).toBe(true);
      expect(refs.details.referenceCount).toBe(3);
      expect(refs.details.items.map((item) => `${item.panel}:${item.kind}`).sort()).toEqual([
        "canvas:board-node",
        "canvas:document-link",
        "film:shot-candidate",
      ]);

      const unused = await run<{ items: Array<{ path: string }>; totalUnusedBytes: number }>("list_unused_media");
      expect(unused.details.items.map((item) => item.path).sort()).toEqual(["alt.png", "hero-copy.png", "unused.png"]);
      expect(unused.details.totalUnusedBytes).toBeGreaterThan(0);

      const duplicates = await run<{
        potentialReclaimableBytes: number;
        safeReclaimableBytes: number;
        items: Array<{
          potentialReclaimableBytes: number;
          safeReclaimableBytes: number;
          files: Array<{ path: string; referenced: boolean }>;
        }>;
      }>("find_duplicate_media");
      expect(duplicates.details.items).toHaveLength(2);
      const redGroup = duplicates.details.items.find((group) => group.files.some((file) => file.path === "hero.png"))!;
      expect(redGroup.files).toEqual([
        { path: "hero.png", referenced: true, referenceCount: 3 },
        { path: "hero-copy.png", referenced: false, referenceCount: 0 },
      ]);
      // hero.png is referenced, hero-copy.png is unreferenced -> safe === potential for this group.
      expect(redGroup.safeReclaimableBytes).toBe(redGroup.potentialReclaimableBytes);
      expect(duplicates.details.safeReclaimableBytes).toBe(duplicates.details.potentialReclaimableBytes);

      // When ALL copies in a duplicate group are referenced (via project text file), safeReclaimableBytes drops to 0 while potentialReclaimableBytes stays > 0.
      await writeFile(path.join(workspace, "notes.json"), JSON.stringify({ copy: "hero-copy.png" }));
      const deepDuplicates = await run<{
        items: Array<{
          potentialReclaimableBytes: number;
          safeReclaimableBytes: number;
          files: Array<{ path: string; referenced: boolean }>;
        }>;
      }>("find_duplicate_media", { includeProjectTextReferences: true });
      const deepRedGroup = deepDuplicates.details.items.find((group) => group.files.some((file) => file.path === "hero.png"))!;
      expect(deepRedGroup.potentialReclaimableBytes).toBeGreaterThan(0);
      expect(deepRedGroup.safeReclaimableBytes).toBe(0);
      await rm(path.join(workspace, "notes.json"), { force: true });

      // Batch move hero.png into library/ and automatically keep Film + Canvas references valid.
      const moved = await run<{ succeededCount: number; failedCount: number; succeeded: Array<{ newPath: string; updatedReferences: number }> }>(
        "batch_manage_media",
        { operation: "move", paths: ["hero.png", "hero-copy.png"], targetDirectory: "shots/scene-1", updateReferences: true },
      );
      expect(moved.details.succeededCount).toBe(2);
      expect(moved.details.failedCount).toBe(0);
      expect((await run<{ referenceCount: number }>("query_media_references", { path: "shots/scene-1/hero.png" })).details.referenceCount).toBe(3);

      // Replace references from shots/scene-1/hero.png -> alt.png across Film & Canvas.
      const replaced = await run<{ filmCandidates: number; canvasAssets: number; canvasDocumentLinks: number; total: number }>(
        "replace_media_references",
        { sourcePath: "shots/scene-1/hero.png", targetPath: "alt.png" },
      );
      expect(replaced.details).toMatchObject({ filmCandidates: 1, canvasAssets: 1, canvasDocumentLinks: 1, total: 3 });
      expect((await run<{ referenced: boolean }>("query_media_references", { path: "shots/scene-1/hero.png" })).details.referenced).toBe(false);
      expect((await run<{ referenceCount: number }>("query_media_references", { path: "alt.png" })).details.referenceCount).toBe(3);

      // Batch delete: deletes unreferenced files and protects alt.png.
      const deleted = await run<{ succeededCount: number; failedCount: number; failed: Array<{ path: string }> }>(
        "batch_manage_media",
        { operation: "delete", paths: ["shots/scene-1/hero.png", "unused.png", "alt.png"] },
      );
      expect(deleted.details.succeededCount).toBe(2);
      expect(deleted.details.failedCount).toBe(1);
      expect(deleted.details.failed[0]!.path).toBe("alt.png");

      // Deep project text reference scanning protects media referenced in JSON/HTML plan files.
      await writeFile(path.join(workspace, "plan-ref.png"), redPng);
      await mkdir(path.join(workspace, "production"), { recursive: true });
      await writeFile(path.join(workspace, "production/shot-plan.json"), JSON.stringify({ ref: "plan-ref.png" }));
      const shallowUnused = await run<{ items: Array<{ path: string }> }>("list_unused_media");
      expect(shallowUnused.details.items.some((item) => item.path === "plan-ref.png")).toBe(true);
      const deepUnused = await run<{ items: Array<{ path: string }> }>("list_unused_media", { includeProjectTextReferences: true });
      expect(deepUnused.details.items.some((item) => item.path === "plan-ref.png")).toBe(false);
      const deepRefs = await run<{ referenced: boolean; items: Array<{ panel: string; kind: string; sourcePath?: string }> }>(
        "query_media_references",
        { path: "plan-ref.png", includeProjectTextReferences: true },
      );
      expect(deepRefs.details.referenced).toBe(true);
      expect(deepRefs.details.items).toContainEqual({ panel: "code", kind: "text-file", path: "plan-ref.png", sourcePath: "production/shot-plan.json", matchCount: 1 });
      const guardedDelete = await run<{ succeededCount: number; failedCount: number; failed: Array<{ path: string; error: string }> }>(
        "batch_manage_media",
        { operation: "delete", paths: ["plan-ref.png"], includeProjectTextReferences: true },
      );
      expect(guardedDelete.details.succeededCount).toBe(0);
      expect(guardedDelete.details.failedCount).toBe(1);
      expect(guardedDelete.details.failed[0]!.error).toContain("production/shot-plan.json");
    } finally { await cleanup(); }
  });
});

describe("editor control MCP tools", () => {
  it("coordinates live state reads, panel switching, selection/focus, screenshots, playback, and cancellation across windows", async () => {
    const published: Array<{ projectId: string; type: string; data: unknown }> = [];
    let openWindows = 0;
    const control = new EditorControl({
      publish: (projectId, type, data) => { published.push({ projectId, type, data }); },
      windows: () => openWindows,
    });
    const tools = createEditorControlTools("proj-1", control);
    const exec = (name: string, args: Record<string, unknown> = {}, signal?: AbortSignal) =>
      tools.find((tool) => tool.name === name)!.execute("call", args, signal, undefined, {} as never);

    // Fails clearly when no desktop window has the project open.
    await expect(exec("get_editor_state")).rejects.toThrow(/open in the OhMyFilm desktop app/);

    openWindows = 2;
    const statePromise = exec("get_editor_state");
    const stateEvent = published.at(-1)!;
    expect(stateEvent.type).toBe("editor.control");
    const stateReq = (stateEvent.data as { request: string; command: { command: string } });
    expect(stateReq.command).toEqual({ command: "get_state" });
    expect(control.answer("proj-1", stateReq.request, { started: true })).toBe(true);
    expect(control.answer("proj-1", stateReq.request, {
      result: { projectId: "proj-1", activePanel: "film", visiblePanels: ["chat", "film"], offeredPanels: ["chat", "film", "previs", "canvas", "assets", "code", "browser"] },
    })).toBe(true);
    const stateResult = await statePromise;
    expect(JSON.parse((stateResult.content[0] as { text: string }).text)).toMatchObject({ activePanel: "film" });

    // Alias "stage" normalizes to "previs".
    const switchPromise = exec("switch_panel", { panel: "stage" });
    const switchReq = published.at(-1)!.data as { request: string; command: { command: string; panel: string } };
    expect(switchReq.command).toEqual({ command: "switch_panel", panel: "previs" });
    control.answer("proj-1", switchReq.request, { started: true });
    control.answer("proj-1", switchReq.request, { result: { panel: "previs", activePanel: "previs", visiblePanels: ["chat", "previs"] } });
    expect(JSON.parse(((await switchPromise).content[0] as { text: string }).text)).toMatchObject({ panel: "previs" });

    // restore_editor_window forwards focus preference and returns updated window visibility.
    const restorePromise = exec("restore_editor_window", { focus: false });
    const restoreReq = published.at(-1)!.data as { request: string; command: { command: string; focus?: boolean } };
    expect(restoreReq.command).toEqual({ command: "restore_window", focus: false });
    control.answer("proj-1", restoreReq.request, { started: true });
    control.answer("proj-1", restoreReq.request, { result: { restored: true, windowMinimized: false, windowVisible: true, documentVisibilityState: "visible" } });
    expect(JSON.parse(((await restorePromise).content[0] as { text: string }).text)).toMatchObject({ restored: true, windowMinimized: false });

    // minimize_editor_window and control_playback(action: "close") dispatch cleanly.
    const minPromise = exec("minimize_editor_window");
    const minReq = published.at(-1)!.data as { request: string; command: { command: string } };
    expect(minReq.command).toEqual({ command: "minimize_window" });
    control.answer("proj-1", minReq.request, { started: true });
    control.answer("proj-1", minReq.request, { result: { minimized: true, windowMinimized: true, windowVisible: false, documentVisibilityState: "hidden" } });
    expect(JSON.parse(((await minPromise).content[0] as { text: string }).text)).toMatchObject({ minimized: true, windowMinimized: true });

    const closePlayPromise = exec("control_playback", { action: "close" });
    const closePlayReq = published.at(-1)!.data as { request: string; command: { command: string; action: string } };
    expect(closePlayReq.command).toEqual({ command: "control_playback", action: "close" });
    control.answer("proj-1", closePlayReq.request, { started: true });
    control.answer("proj-1", closePlayReq.request, { result: { playback: { active: false, playing: false, totalShots: 1, currentTimeSeconds: 0, durationSeconds: 0 } } });
    expect(JSON.parse(((await closePlayPromise).content[0] as { text: string }).text)).toMatchObject({ playback: { active: false } });

    const reloadCanvasPromise = exec("reload_canvas_board", { boardId: "board-2", unsavedChanges: "abort-if-dirty" });
    const reloadCanvasReq = published.at(-1)!.data as { request: string; command: { command: string; boardId?: string; unsavedChanges?: string } };
    expect(reloadCanvasReq.command).toEqual({ command: "reload_canvas_board", boardId: "board-2", unsavedChanges: "abort-if-dirty" });
    control.answer("proj-1", reloadCanvasReq.request, { started: true });
    control.answer("proj-1", reloadCanvasReq.request, { result: { panel: "canvas", canvas: { activeBoardId: "board-2", loadStatus: "ready", selectedNodeIds: [] } } });
    expect(JSON.parse(((await reloadCanvasPromise).content[0] as { text: string }).text)).toMatchObject({ canvas: { activeBoardId: "board-2", loadStatus: "ready" } });

    // Multi-window decline + desktop claim for capture_editor_panel returns both metadata and image block.
    const capturePromise = exec("capture_editor_panel", { panel: "stage", keepOpen: true });
    const captureReq = published.at(-1)!.data as { request: string; command: { command: string; panel: string; keepOpen?: boolean } };
    expect(captureReq.command).toEqual({ command: "capture_panel", panel: "previs", keepOpen: true });
    expect(control.answer("proj-1", captureReq.request, { declined: "Browser window cannot capture" })).toBe(true);
    expect(control.answer("proj-1", captureReq.request, { started: true })).toBe(true);
    expect(control.answer("proj-1", captureReq.request, {
      result: { panel: "previs", wasVisible: true },
      image: { panel: "previs", mediaType: "image/webp", data: "UklGRg==", width: 800, height: 450, theme: "dark" },
    })).toBe(true);
    const captureResult = await capturePromise;
    expect(JSON.parse((captureResult.content[0] as { text: string }).text)).toMatchObject({ panel: "previs", width: 800, height: 450 });
    expect(captureResult.content[1]).toEqual({ type: "image", data: "UklGRg==", mimeType: "image/webp" });

    // Playback control and cancellation broadcast editor.control.cancel.
    const abort = new AbortController();
    const playbackPromise = exec("control_playback", { action: "seek", shotId: "shot-1", seconds: 3 }, abort.signal);
    const playbackReq = published.at(-1)!.data as { request: string; command: { command: string; action: string; shotId?: string; seconds?: number } };
    expect(playbackReq.command).toEqual({ command: "control_playback", action: "seek", shotId: "shot-1", seconds: 3 });
    abort.abort();
    await expect(playbackPromise).rejects.toThrow();
    expect(published.at(-1)).toMatchObject({ projectId: "proj-1", type: "editor.control.cancel", data: { request: playbackReq.request } });
  });

  it("creates, lists, previews, guards concurrency on, and reversibly restores named project checkpoints", async () => {
    const { project, workspace, cleanup } = await fixture();
    try {
      const checkpoints = new CheckpointStore();
      const restoredEvents: Array<{ changed: string[]; checkpointId: string }> = [];
      const cpTools = createProjectCheckpointTools(project, {
        checkpoints,
        onRestored: (changed, checkpointId) => restoredEvents.push({ changed, checkpointId }),
      });
      const callCp = async <T>(name: string, args: Record<string, unknown> = {}) => {
        const tool = cpTools.find((item) => item.name === name);
        if (!tool) throw new Error(`Missing checkpoint tool ${name}`);
        const res = await tool.execute("cp-test", args, undefined, undefined, {} as never);
        return res.details as T;
      };

      await writeFile(path.join(workspace, "plan.json"), JSON.stringify({ step: 1 }), "utf8");
      const created = await callCp<{ checkpoint: { id: string; name: string; commit: string } }>("create_project_checkpoint", {
        name: "Before Scene 3",
        note: "Clean baseline",
      });
      expect(created.checkpoint.name).toBe("Before Scene 3");

      const listed = await callCp<{ count: number; items: Array<{ id: string; available: boolean }> }>("list_project_checkpoints");
      expect(listed.count).toBe(1);
      expect(listed.items[0]).toMatchObject({ id: created.checkpoint.id, available: true });

      // Mutate workspace and preview restore without modifying files.
      await writeFile(path.join(workspace, "plan.json"), JSON.stringify({ step: 2 }), "utf8");
      await writeFile(path.join(workspace, "extra.txt"), "temporary note", "utf8");
      const preview = await callCp<{
        currentCommit: string;
        hasChanges: boolean;
        willChangeCount: number;
        files: Array<{ path: string; kind: string }>;
      }>("preview_restore_checkpoint", { checkpointId: created.checkpoint.id });
      expect(preview.hasChanges).toBe(true);
      expect(preview.willChangeCount).toBe(2);
      expect(preview.files.map((f) => `${f.path}:${f.kind}`).sort()).toEqual(["extra.txt:removed", "plan.json:modified"]);

      // Concurrent edit after preview causes expectedCommit check to reject cleanly.
      await writeFile(path.join(workspace, "plan.json"), JSON.stringify({ step: 3 }), "utf8");
      await expect(callCp("restore_project_checkpoint", {
        checkpointId: created.checkpoint.id,
        expectedCommit: preview.currentCommit,
      })).rejects.toThrow(/changed since preview/i);

      // Re-preview and restore cleanly; verify auto-created safety checkpoint lets us roll forward again.
      const preview2 = await callCp<{ currentCommit: string }>("preview_restore_checkpoint", { checkpointId: created.checkpoint.id });
      const restored = await callCp<{ restored: boolean; safetyCheckpointId: string; changed: string[] }>("restore_project_checkpoint", {
        checkpointId: created.checkpoint.id,
        expectedCommit: preview2.currentCommit,
      });
      expect(restored.restored).toBe(true);
      expect(restoredEvents).toHaveLength(1);
      expect(JSON.parse(await readFile(path.join(workspace, "plan.json"), "utf8"))).toEqual({ step: 1 });
      await expect(readFile(path.join(workspace, "extra.txt"), "utf8")).rejects.toThrow();

      // Roll back the restore using the automatic safety checkpoint.
      await callCp("restore_project_checkpoint", { checkpointId: restored.safetyCheckpointId });
      expect(JSON.parse(await readFile(path.join(workspace, "plan.json"), "utf8"))).toEqual({ step: 3 });
      expect(await readFile(path.join(workspace, "extra.txt"), "utf8")).toBe("temporary note");

      // Snapshot-consistent filmRevision under concurrent write lock + persisted workspace version across simulated restart.
      const writes = new ProjectWrites();
      const guardedEvents: Array<{ changed: string[]; checkpointId: string; version: string }> = [];
      const guardedTools = createProjectCheckpointTools(project, {
        checkpoints,
        writes,
        snapshot: (p) => writes.snapshot(p.id, () => checkpoints.snapshot(p)),
        onRestored: (changed, checkpointId, version) => guardedEvents.push({ changed, checkpointId, version }),
      });
      const callGuarded = async <T>(name: string, args: Record<string, unknown> = {}) => {
        const res = await guardedTools.find((item) => item.name === name)!.execute("cp-guard", args, undefined, undefined, {} as never);
        return res.details as T;
      };
      await mkdir(path.dirname(path.join(workspace, FILM_FILE)), { recursive: true });
      const filmBase = emptyFilm();
      await writeFile(path.join(workspace, FILM_FILE), JSON.stringify({ ...filmBase, revision: 13 }), "utf8");
      let releaseWrite!: () => void;
      const writeHolding = new Promise<void>((resolve) => { releaseWrite = resolve; });
      let writeStarted!: () => void;
      const writeEntered = new Promise<void>((resolve) => { writeStarted = resolve; });
      const holding = writes.write(project.id, async () => {
        writeStarted();
        await writeHolding;
        await writeFile(path.join(workspace, FILM_FILE), JSON.stringify({ ...filmBase, revision: 14 }), "utf8");
      });
      await writeEntered;
      const cpDuringWritePromise = callGuarded<{ checkpoint: { id: string; filmRevision: number } }>("create_project_checkpoint", { name: "Concurrent rev 14" });
      await new Promise((resolve) => setTimeout(resolve, 25));
      releaseWrite();
      await holding;
      const cpDuringWrite = await cpDuringWritePromise;
      // filmRevision must be read from the committed snapshot (14), never the pre-lock disk value (13).
      expect(cpDuringWrite.checkpoint.filmRevision).toBe(14);

      // Restoring persists the new workspace version to disk so a restarted daemon still rejects stale pre-restore versions.
      const versionBefore = writes.version(project.id);
      const restoreRes = await callGuarded<{ workspaceVersion: string }>("restore_project_checkpoint", { checkpointId: created.checkpoint.id });
      const persistedVersion = await readWorkspaceVersion(project);
      expect(persistedVersion).toBe(restoreRes.workspaceVersion);
      expect(persistedVersion).not.toBe(versionBefore);
      const restartedWrites = new ProjectWrites();
      restartedWrites.initialize(project.id, persistedVersion);
      expect(() => restartedWrites.assertVersion(project.id, versionBefore)).toThrow(/restored/i);
      expect(() => restartedWrites.assertVersion(project.id, persistedVersion)).not.toThrow();

      // Restore back to step 3 + extra.txt before read-only failure test.
      await callGuarded("restore_project_checkpoint", { checkpointId: restored.safetyCheckpointId });
      guardedEvents.length = 0;

      // Transactional safety: if persisting the safety checkpoint index fails (read-only index), disk rolls back untouched!
      const indexFile = path.join(project.storagePath!, "named-checkpoints.json");
      const previewBeforeRo = await callGuarded<{ currentCommit: string }>("preview_restore_checkpoint", {
        checkpointId: created.checkpoint.id,
      });
      await chmod(indexFile, 0o444);
      try {
        await expect(callGuarded("restore_project_checkpoint", {
          checkpointId: created.checkpoint.id,
          expectedCommit: previewBeforeRo.currentCommit,
        })).rejects.toThrow();
        // Disk state must remain intact (rolled back to step 3 + extra.txt) and no restore notification emitted.
        expect(JSON.parse(await readFile(path.join(workspace, "plan.json"), "utf8"))).toEqual({ step: 3 });
        expect(await readFile(path.join(workspace, "extra.txt"), "utf8")).toBe("temporary note");
        expect(guardedEvents).toHaveLength(0);
      } finally {
        await chmod(indexFile, 0o666);
      }

      // Transactional safety #2: if persisting workspace-restore-notice.txt fails (read-only notice),
      // BOTH workspace files AND named-checkpoints.json roll back untouched, memory version stays unchanged, and no event fires!
      const noticeFile = path.join(project.storagePath!, "workspace-restore-notice.txt");
      const versionBeforeNoticeRo = writes.version(project.id);
      const countBeforeNoticeRo = (await callGuarded<{ totalCount: number }>("list_project_checkpoints")).totalCount;
      const previewBeforeNoticeRo = await callGuarded<{ currentCommit: string }>("preview_restore_checkpoint", {
        checkpointId: created.checkpoint.id,
      });
      await chmod(noticeFile, 0o444);
      try {
        await expect(callGuarded("restore_project_checkpoint", {
          checkpointId: created.checkpoint.id,
          expectedCommit: previewBeforeNoticeRo.currentCommit,
        })).rejects.toThrow();
        expect(JSON.parse(await readFile(path.join(workspace, "plan.json"), "utf8"))).toEqual({ step: 3 });
        expect(await readFile(path.join(workspace, "extra.txt"), "utf8")).toBe("temporary note");
        expect(writes.version(project.id)).toBe(versionBeforeNoticeRo);
        expect(guardedEvents).toHaveLength(0);
        expect((await callGuarded<{ totalCount: number }>("list_project_checkpoints")).totalCount).toBe(countBeforeNoticeRo);
      } finally {
        await chmod(noticeFile, 0o666);
      }

      // Corrupt index protection: truncated/malformed JSON refuses reads and creates instead of silently overwriting.
      const corruptBytes = '{"version":1,"items":[{"id":"cp-1"';
      await writeFile(indexFile, corruptBytes, "utf8");
      await expect(callGuarded("list_project_checkpoints")).rejects.toThrow(/corrupted/i);
      await expect(callGuarded("create_project_checkpoint", { name: "Should not overwrite" })).rejects.toThrow(/corrupted/i);
      expect(await readFile(indexFile, "utf8")).toBe(corruptBytes);

      // 200-entry cap double-fault safety: when BOTH notice write AND index rollback fail during restore,
      // entry #0 must NOT be evicted because staging preserves all existing entries until notice commits.
      const cappedItems = Array.from({ length: 200 }, (_, i) => ({
        id: `cp-cap-${i}`,
        name: `Cap ${i}`,
        commit: created.checkpoint.commit,
        createdAt: new Date(1700000000000 + i * 1000).toISOString(),
      }));
      await writeFile(indexFile, `${JSON.stringify({ version: 1, items: cappedItems }, null, 2)}\n`, "utf8");
      const origDiff = checkpoints.diff.bind(checkpoints);
      let failIndexRollback = true;
      checkpoints.diff = async (...args) => {
        if (failIndexRollback) {
          failIndexRollback = false;
          await chmod(indexFile, 0o444);
        }
        return origDiff(...args);
      };
      await chmod(noticeFile, 0o444);
      try {
        await expect(callGuarded("restore_project_checkpoint", { checkpointId: "cp-cap-199" })).rejects.toThrow();
        expect(JSON.parse(await readFile(path.join(workspace, "plan.json"), "utf8"))).toEqual({ step: 3 });
        const afterDoubleFault = JSON.parse(await readFile(indexFile, "utf8")) as { items: Array<{ id: string }> };
        expect(afterDoubleFault.items[0]?.id).toBe("cp-cap-0");
        expect(afterDoubleFault.items.length).toBe(201);
      } finally {
        checkpoints.diff = origDiff;
        await chmod(indexFile, 0o666);
        await chmod(noticeFile, 0o666);
      }

      // Unified unfinished-restore guard on ProjectWrites: blocks mutating MCP tools & create_project_checkpoint
      // while read-only tools remain available until recovery completes.
      writes.setWriteGuard(async (projectId) => {
        if (projectId === project.id && (await checkpoints.unfinished(project))) {
          throw new Error("Recover the interrupted file restore before changing this workspace.");
        }
      });
      const unfinishedPath = path.join(project.storagePath!, "checkpoints", "ohmygame-unfinished.json");
      await writeFile(unfinishedPath, JSON.stringify({ previous: created.checkpoint.commit }), "utf8");
      try {
        const panelWithGuard = createProjectPanelTools(project, { addMedia: async () => "x" } as never, { writes });
        const writeFileTool = panelWithGuard.find((t) => t.name === "write_project_file")!;
        const readFileTool = panelWithGuard.find((t) => t.name === "read_project_file")!;
        await expect(writeFileTool.execute("1", { path: "plan.json", content: '{"step":999}' }, undefined, undefined, {} as never))
          .rejects.toThrow(/Recover the interrupted file restore/i);
        await expect(callGuarded("create_project_checkpoint", { name: "Blocked during recovery" }))
          .rejects.toThrow(/Recover the interrupted file restore/i);
        // Read-only tools stay usable while unfinished recovery is pending.
        const readOut = await readFileTool.execute("2", { path: "plan.json" }, undefined, undefined, {} as never);
        expect(JSON.parse(readOut.content[0]!.type === "text" ? readOut.content[0]!.text : "{}").content).toContain('"step":3');
      } finally {
        await rm(unfinishedPath, { force: true });
      }
    } finally { await cleanup(); }
  });
});
