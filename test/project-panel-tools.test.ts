import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { createCanvasBoard } from "../src/shared/canvas-workspace.js";
import { emptyFilm, FILM_FILE } from "../src/shared/film.js";
import { readCanvasAssets, registerCanvasAsset } from "../src/daemon/canvas-assets.js";
import { writeCanvasJson } from "../src/daemon/canvas-files.js";
import { createProjectPanelTools } from "../src/daemon/project-panel-tools.js";
import { ProjectWrites } from "../src/daemon/project-writes.js";
import { ProjectManager } from "../src/daemon/projects.js";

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
  return { run, changes, workspace: project.workspacePath, cleanup: () => rm(directory, { recursive: true, force: true }) };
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
});
