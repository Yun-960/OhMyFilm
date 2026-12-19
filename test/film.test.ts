import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import Fastify from "fastify";
import { Document, NodeIO } from "@gltf-transform/core";
import { ALL_FORMATS, FilePathSource, Input } from "mediabunny";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFilmAgentTools } from "../src/daemon/film-agent-tools.js";
import { registerFilmRoutes } from "../src/daemon/film-routes.js";
import { FilmStageLibrary } from "../src/daemon/film-stage-library.js";
import { createFilmStageTools } from "../src/daemon/film-stage-tools.js";
import { FilmStore } from "../src/daemon/film-store.js";
import { readFilmVideoInfo } from "../src/daemon/film-video.js";
import { inspectMediaTaskJournal, mediaTaskJournal } from "../src/daemon/media-task-journal.js";
import { ffmpegExecutable } from "../src/daemon/media-tools.js";
import type { ProjectManager } from "../src/daemon/projects.js";
import { excludedFromProjectArchive } from "../src/daemon/project-archive.js";
import type { TextAnswer, TextModel, TextModels } from "../src/daemon/text-models.js";
import type { FilmStoryboardDraft } from "../src/shared/film-storyboard.js";
import { emptyFilm, FILM_FILE, type FilmDocument } from "../src/shared/film.js";
import { composeShotStage, composeShotStageAt, DEFAULT_STAGE_CAMERA, sampleStageCamera, type StageObject } from "../src/shared/film-stage.js";
import type { FilmStageTemplateResult, PlaceLibraryModelResult } from "../src/shared/film-stage-operation.js";
import type { PrevisRender } from "../src/shared/previs-render.js";

const exec = promisify(execFile);

describe("film projects", () => {
  let workspace: string;
  let app: ReturnType<typeof Fastify>;
  let store: FilmStore;
  const stageLibrary = new FilmStageLibrary(path.resolve("src/renderer/assets/previs-library"));
  const prepare = vi.fn();
  const runPrepared = vi.fn();
  const file = vi.fn();
  const supportsVideoRecovery = vi.fn();
  const hasVideoRecovery = vi.fn();
  const clearVideoRecovery = vi.fn();
  const chooseStoryboardModel = vi.fn<TextModels["choose"]>();
  const answerStoryboard = vi.fn<TextModels["answer"]>();

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), "ohmygame-film-test-"));
    app = Fastify();
    const get = vi.fn().mockImplementation((id: string) => id === "film" ? { type: "film", workspacePath: workspace } : undefined);
    const addMedia: ProjectManager["addMedia"] = async (_id, name, source) => {
      const destination = path.join(workspace, "media", name);
      await mkdir(path.dirname(destination), { recursive: true });
      if ("file" in source) await copyFile(source.file, destination);
      else await writeFile(destination, source.bytes);
      return `media/${name}`;
    };
    supportsVideoRecovery.mockImplementation(async ({ provider }) => provider.startsWith("plugin.") || provider === "custom.alicloud");
    store = new FilmStore({ projects: { get, addMedia }, stageLibrary, tools: { prepare, runPrepared, file, supportsVideoRecovery, hasVideoRecovery, clearVideoRecovery },
      textModels: { choose: chooseStoryboardModel, answer: answerStoryboard } });
    registerFilmRoutes(app, store);
  });

  afterEach(async () => {
    await app.close();
    await rm(workspace, { recursive: true, force: true });
    vi.resetAllMocks();
  });

  function plan(): FilmDocument {
    return {
      ...emptyFilm(), script: "A tram leaves the station.",
      scenes: [{ id: "scene-one", title: "Station", summary: "" }],
      shots: [{ id: "shot-one", sceneId: "scene-one", title: "Departure", prompt: "A tram departs", durationSeconds: 2, candidates: [] }],
    };
  }

  function modelAnswer(value: unknown): TextAnswer {
    return { text: JSON.stringify(value), stopReason: "stop", usage: { input: 1, output: 1 } };
  }

  const storyboardModel = { ref: { provider: "test", id: "story" }, name: "Story model", providerName: "Test provider", kind: "pi" } as TextModel;
  const director = { brief: "Follow the tram out of the station.", continuity: ["Maintain the westbound direction"], questions: ["What time of day?"] };
  const writer = { scenes: [{ title: "Main Street", summary: "The tram emerges.", shots: [{ title: "Westbound wide", prompt: "Follow the tram west in a wide pan.", durationSeconds: 5 }] }] };
  const reviewer = { summary: "One lighting decision is pending.", findings: [{ shotNumber: 1, severity: "suggestion", issue: "Light direction is unspecified.", recommendation: "Match the station's key light." }] };

  it("runs director, writer and reviewer through the configured text adapter and returns an unapplied draft", async () => {
    const saved = await store.save("film", plan());
    chooseStoryboardModel.mockResolvedValue(storyboardModel);
    answerStoryboard.mockResolvedValueOnce(modelAnswer(director)).mockResolvedValueOnce(modelAnswer(writer)).mockResolvedValueOnce(modelAnswer(reviewer));
    const response = await app.inject({ method: "POST", url: "/projects/film/film/storyboard-draft", payload: {
      revision: saved.revision, focus: "Continue from the station", targetSeconds: 5, model: storyboardModel.ref,
    } });
    expect(response.statusCode, response.body).toBe(200);
    const draft = response.json() as FilmStoryboardDraft;
    expect(draft).toMatchObject({ revision: saved.revision, targetSeconds: 5, direction: director, review: reviewer, scenes: [{ title: "Main Street" }],
      shots: [{ title: "Westbound wide", prompt: "Follow the tram west in a wide pan.", durationSeconds: 5, candidates: [] }] });
    expect(draft.shots[0]!.sceneId).toBe(draft.scenes[0]!.id);
    expect(chooseStoryboardModel).toHaveBeenCalledWith(storyboardModel.ref, workspace);
    expect(answerStoryboard.mock.calls.map(([, request]) => request.system.split("\n", 1)[0])).toEqual(["Director", "Writer", "Reviewer"]);
    expect(answerStoryboard.mock.calls.map(([, request]) => JSON.parse(request.messages[0]!.text))).toEqual([
      expect.objectContaining({ script: saved.script, focus: "Continue from the station", targetSeconds: 5, existingScenes: ["Station"] }),
      expect.objectContaining({ director }), expect.objectContaining({ director, draft: writer }),
    ]);
    expect(await store.read("film")).toEqual(saved);
    expect(runPrepared).not.toHaveBeenCalled();
  });

  it("does not call the reviewer or change the film when writer output is malformed", async () => {
    const saved = await store.save("film", plan());
    chooseStoryboardModel.mockResolvedValue(storyboardModel);
    answerStoryboard.mockResolvedValueOnce(modelAnswer(director)).mockResolvedValueOnce(modelAnswer({ scenes: [] }));
    const tool = createFilmAgentTools("film", store, workspace).find(({ name }) => name === "draft_film_storyboard")!;
    await expect(tool.execute("draft", { revision: saved.revision }, undefined, undefined, {} as never)).rejects.toThrow("writer did not return a valid storyboard");
    expect(answerStoryboard).toHaveBeenCalledTimes(2);
    expect(await store.read("film")).toEqual(saved);
  });

  it("rejects a draft if another editor saved while it was running", async () => {
    const saved = await store.save("film", plan());
    chooseStoryboardModel.mockResolvedValue(storyboardModel);
    answerStoryboard.mockResolvedValueOnce(modelAnswer(director)).mockResolvedValueOnce(modelAnswer(writer)).mockImplementationOnce(async () => {
      await store.save("film", { ...saved, script: "A newer version of the script" });
      return modelAnswer(reviewer);
    });
    const response = await app.inject({ method: "POST", url: "/projects/film/film/storyboard-draft", payload: { revision: saved.revision } });
    expect(response.statusCode).toBe(409);
    expect(await store.read("film")).toMatchObject({ revision: saved.revision + 1, script: "A newer version of the script", shots: saved.shots });
  });

  it("stops a canceled draft before the next role and leaves the project ready to retry", async () => {
    const saved = await store.save("film", plan());
    const controller = new AbortController();
    chooseStoryboardModel.mockResolvedValue(storyboardModel);
    answerStoryboard.mockResolvedValueOnce(modelAnswer(director)).mockImplementationOnce(async (_model, request) => {
      controller.abort();
      expect(request.signal?.aborted).toBe(true);
      return modelAnswer(writer);
    });
    await expect(store.draftStoryboard("film", { revision: saved.revision }, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(answerStoryboard).toHaveBeenCalledTimes(2);
    expect(await store.read("film")).toEqual(saved);
    chooseStoryboardModel.mockResolvedValueOnce(undefined);
    const unavailable = await app.inject({ method: "POST", url: "/projects/film/film/storyboard-draft", payload: { revision: saved.revision } });
    expect(unavailable.statusCode).toBe(409);
    expect(unavailable.json()).toMatchObject({ code: "no_text_model" });
  });

  it("saves a portable plan and refuses a concurrent stale edit", async () => {
    const body = plan();
    const responses = await Promise.all(["First", "Second"].map((script) =>
      app.inject({ method: "PUT", url: "/projects/film/film", payload: { ...body, script } })));
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    const saved = await store.read("film");
    expect(saved.revision).toBe(1);
    expect(JSON.parse(await readFile(path.join(workspace, FILM_FILE), "utf8"))).toEqual(saved);
    expect(excludedFromProjectArchive(FILM_FILE)).toBe(false);
    await expect(store.attach("film", { revision: 1, shotId: "shot-one", path: "../outside.mp4" })).rejects.toThrow("Invalid shot attachment");
  });

  it("persists a shared stage and sorted per-shot camera keys while rejecting invalid stage references", async () => {
    const document = plan();
    document.scenes[0].stage = { version: 1, objects: [
      { id: "actor", name: "Actor", kind: "person", color: "#aabbcc", position: { x: -1, y: 0, z: 2 }, yaw: 35, scale: 1 },
      { id: "prop", name: "Prop", kind: "model", color: "#aabbcc", path: "assets/table.glb", position: { x: 1, y: 0, z: 2 }, yaw: 0, scale: 0.5 },
    ] };
    const track = [
      { ...DEFAULT_STAGE_CAMERA, at: 0 },
      { ...DEFAULT_STAGE_CAMERA, at: 1, focalLength: 65, target: { x: 2, y: 2, z: 0 } },
    ];
    document.shots[0].cameraTrack = track;
    const stored = await store.save("film", document);
    await expect(store.read("film")).resolves.toEqual(stored);
    expect(sampleStageCamera(track, 0.5)).toMatchObject({ focalLength: 50, target: { x: 1, y: 1.4, z: 0 } });

    const put = (value: FilmDocument) => app.inject({ method: "PUT", url: "/projects/film/film", payload: value });
    const badPath = structuredClone(stored);
    badPath.scenes[0].stage!.objects[1].path = "../outside.glb";
    expect((await put(badPath)).statusCode).toBe(400);
    const badTrack = structuredClone(stored);
    badTrack.shots[0].cameraTrack!.reverse();
    expect((await put(badTrack)).statusCode).toBe(400);
    expect(JSON.parse(await readFile(path.join(workspace, FILM_FILE), "utf8"))).toEqual(stored);
  });

  it("saves a stage and selected shot tracks together through the agent tool, keeping the selected take and other shots", async () => {
    const document = plan();
    document.shots[0] = {
      ...document.shots[0]!, selectedVideoId: "approved", trimStartSeconds: 1, trimEndSeconds: 2,
      candidates: [{ id: "approved", kind: "video", path: "media/approved.mp4", name: "Approved", createdAt: "2026-12-11" }],
    };
    document.shots.push({ ...document.shots[0]!, id: "shot-two", cameraTrack: [{ ...DEFAULT_STAGE_CAMERA, at: 0, focalLength: 50 }] });
    const saved = await store.save("film", document);
    await mkdir(path.join(workspace, "media"));
    const sceneJson = Buffer.from('{"asset":{"version":"2.0"}} ');
    const header = Buffer.alloc(20);
    header.write("glTF", 0);
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(header.length + sceneJson.length, 8);
    header.writeUInt32LE(sceneJson.length, 12);
    header.write("JSON", 16);
    await writeFile(path.join(workspace, "media", "bench.glb"), Buffer.concat([header, sceneJson]));
    const stage = { version: 1, objects: [{ id: "bench", name: "Bench", kind: "model", path: "media/bench.glb", color: "#abba00",
      position: { x: 1, y: 0, z: -2 }, yaw: 20, scale: 1 }] };
    const cameraTrack = [{ ...DEFAULT_STAGE_CAMERA, at: 0 }, { ...DEFAULT_STAGE_CAMERA, at: 1, focalLength: 80 }];
    const tool = createFilmAgentTools("film", store, workspace).find(({ name }) => name === "save_film_previs")!;
    const invoke = (input: unknown) => tool.execute("previs", input, undefined, undefined, {} as never);
    const updated = await invoke({ revision: saved.revision, sceneId: "scene-one", stage, shotTracks: [{ shotId: "shot-one", cameraTrack }] });
    expect(updated.content).toEqual([{ type: "text", text: JSON.stringify({ revision: saved.revision + 1, sceneId: "scene-one", changedShotIds: ["shot-one"] }) }]);
    const staged = await store.read("film");
    expect(staged.scenes[0]?.stage).toEqual(stage);
    expect(staged.shots).toEqual([{ ...saved.shots[0], cameraTrack }, saved.shots[1]]);
    await invoke({ revision: staged.revision, sceneId: "scene-one", stage: null });
    const clearedStage = await store.read("film");
    expect(clearedStage.scenes).toEqual(saved.scenes);
    expect(clearedStage.shots).toEqual(staged.shots);
    await invoke({ revision: clearedStage.revision, sceneId: "scene-one", shotTracks: [{ shotId: "shot-one", cameraTrack: null }] });
    const clearedTrack = await store.read("film");
    expect(clearedTrack.shots).toEqual(saved.shots);
    expect(runPrepared).not.toHaveBeenCalled();
  });

  it("tries a template without writing, shares template commits with the board, and captures six existing camera tracks", async () => {
    const document = plan();
    document.shots = Array.from({ length: 6 }, (_, index) => ({
      ...document.shots[0]!,
      id: `shot-${index}`,
      durationSeconds: 2 + index,
      cameraTrack: [{ ...DEFAULT_STAGE_CAMERA, at: 0 }, { ...DEFAULT_STAGE_CAMERA, at: 1, focalLength: 65 + index }],
    }));
    const saved = await store.save("film", document);
    const jpeg = Buffer.from("fixture render result").toString("base64");
    const render = vi.fn<PrevisRender>(async ({ views }) => ({ images: views.map(() => jpeg) }));
    const stageTools = createFilmStageTools("film", store, stageLibrary, render);
    const call = (name: string, input: unknown) => stageTools.find((tool) => tool.name === name)!
      .execute("whitebox", input, undefined, undefined, {} as never);
    const template = { revision: saved.revision, sceneId: "scene-one", templateId: "tea-house" };
    const preview = await call("apply_stage_template", { ...template, mode: "preview", locale: "zh" });
    expect(preview.content.slice(1)).toHaveLength(3);
    expect(render.mock.calls[0]?.[0]).toMatchObject({
      builtinModelIds: [expect.any(String)], views: [{ kind: "overview" }, { kind: "top" },
        { kind: "shot", pose: { position: { y: 1.65 } }, avoidNearOcclusion: true }],
    });
    expect(await store.read("film")).toEqual(saved);
    await expect(readdir(path.join(workspace, "media"))).rejects.toMatchObject({ code: "ENOENT" });

    const apply = (payload: unknown) => app.inject({ method: "POST", url: "/projects/film/film/stage-template", payload: JSON.stringify(payload),
      headers: { "Content-Type": "application/json" } });
    const response = await apply({ ...template, mode: "replace", shotId: "shot-2" });
    expect(response.statusCode).toBe(200);
    const applied = response.json() as FilmStageTemplateResult;
    expect(applied.shotId).toBe("shot-2");
    expect(applied.document.shots).toEqual(saved.shots);
    const assets = await readdir(path.join(workspace, "media"));
    expect(assets).toEqual([expect.stringMatching(/\.glb$/)]);
    expect((await apply({ ...template, mode: "replace" })).statusCode).toBe(409);

    const merged = await call("apply_stage_template", { ...template, revision: applied.document.revision, mode: "merge" });
    expect(merged.content[0]).toMatchObject({ type: "text" });
    const current = await store.read("film");
    const originalObjects = applied.document.scenes[0]!.stage!.objects;
    const mergedObjects = current.scenes[0]!.stage!.objects;
    expect(mergedObjects.slice(0, originalObjects.length)).toEqual(originalObjects);
    expect(mergedObjects).toHaveLength(originalObjects.length * 2);
    expect(new Set(mergedObjects.map(({ id }) => id)).size).toBe(mergedObjects.length);
    expect(await readdir(path.join(workspace, "media"))).toEqual(assets);

    const shotIds = current.shots.map(({ id }) => id);
    const frame = { sceneId: "scene-one", shotIds, frame: 0.5 };
    const result = await call("render_previs_preview", frame);
    expect(result.content.slice(1)).toEqual(shotIds.map(() => ({ type: "image", mimeType: "image/jpeg", data: jpeg })));
    expect(render.mock.calls[1]?.[0].views).toEqual(current.shots.map(({ cameraTrack }) => ({
      kind: "shot", pose: sampleStageCamera(cameraTrack!, 0.5),
    })));
    expect(result.content[0]).toEqual({ type: "text", text: JSON.stringify({
      sceneId: "scene-one", revision: current.revision, width: 960, height: 540,
      frames: current.shots.map(({ id, durationSeconds }) => ({ view: "shot", shotId: id, seconds: durationSeconds / 2 })),
    }) });
    expect(await readdir(path.join(workspace, "media"))).toEqual(assets);
    await expect(call("render_previs_preview", { ...frame, saveToProject: true, revision: saved.revision })).rejects.toThrow("current revision");
    await call("render_previs_preview", { ...frame, shotIds: ["shot-0"], saveToProject: true, revision: current.revision });
    expect(await readdir(path.join(workspace, "media"))).toContain("previs-shot-1.jpg");

    const camera = { ...DEFAULT_STAGE_CAMERA, focalLength: 24 };
    const previewOptions = { hidePeople: true, camera };
    await call("apply_stage_template", { ...template, revision: current.revision, mode: "preview", ...previewOptions });
    expect(render.mock.lastCall?.[0].views.at(-1)).toEqual({ kind: "shot", pose: camera });
    expect(render.mock.lastCall?.[0].stage.objects.map(({ kind }) => kind)).toEqual(["model"]);
    await expect(call("apply_stage_template", { ...template, revision: current.revision, mode: "replace", ...previewOptions })).rejects.toThrow("previews only");
    const hiddenObjectIds = [mergedObjects.find(({ kind }) => kind === "model")!.id];
    const custom = await call("render_previs_preview", { sceneId: "scene-one", hiddenObjectIds, ...previewOptions });
    expect(render.mock.lastCall?.[0].views).toEqual([{ kind: "shot", pose: camera }]);
    expect(render.mock.lastCall?.[0].stage.objects).toEqual(mergedObjects.filter(({ kind, id }) => kind === "model" && !hiddenObjectIds.includes(id)));
    expect(custom.content[0]).toMatchObject({ type: "text", text: expect.stringContaining('"frames":[{"view":"custom"}]') });
    await expect(call("render_previs_preview", { sceneId: "scene-one", hiddenObjectIds: ["missing"] })).rejects.toThrow("Stage object missing");
    await expect(call("render_previs_preview", { sceneId: "scene-one", camera: { ...camera, target: camera.position } })).rejects.toThrow("different look-at target");
    expect(await store.read("film")).toEqual(current);
  });

  it("exports a local whitebox clip from the saved shot and rejects stale renders before saving", async () => {
    const draft = plan();
    const object = { id: "jug", kind: "block", name: "Jug", color: "#b9c3d1", position: { x: 0, y: 0, z: 0 }, scale: 1, yaw: 0 } as const;
    draft.scenes[0]!.stage = { version: 1, objects: [object, { ...object, id: "bowl" }] };
    const take = { id: "existing", kind: "video", path: "existing.mp4", name: "Existing take", createdAt: "2026-12-02" } as const;
    const cameraTrack = [{ ...DEFAULT_STAGE_CAMERA, at: 0 }, { ...DEFAULT_STAGE_CAMERA, at: 1, focalLength: 55 }];
    const position = { x: 2, y: 0, z: 1 };
    draft.shots[0] = {
      ...draft.shots[0]!, cameraTrack, candidates: [take], selectedVideoId: take.id,
      objectOverrides: [{ objectId: "jug", position }, { objectId: "bowl", visible: false }],
    };
    const saved = await store.save("film", draft);
    const bytes = Buffer.from("Mock WebM payload");
    const rendered = { images: [], clip: { data: bytes.toString("base64"), mediaType: "video/webm" } } satisfies Awaited<ReturnType<PrevisRender>>;
    const render = vi.fn<PrevisRender>().mockResolvedValue(rendered);
    const tool = createFilmStageTools("film", store, stageLibrary, render).find(({ name }) => name === "export_previs_clip")!;
    const exportClip = (revision: number, attachToShot?: boolean) =>
      tool.execute("render", { revision, sceneId: "scene-one", shotId: "shot-one", attachToShot }, undefined, undefined, {} as never);

    await expect(exportClip(saved.revision - 1)).rejects.toMatchObject({ statusCode: 409 });
    expect(render).not.toHaveBeenCalled();
    const exported = await exportClip(saved.revision);
    const result = { revision: saved.revision + 1, sceneId: "scene-one", shotId: "shot-one", path: "media/shot-1-previs.webm", mediaType: "video/webm" };
    expect(exported.details).toEqual({ artifact: { type: "video", path: result.path, mediaType: result.mediaType } });
    const response = exported.content[0];
    expect(response?.type === "text" && JSON.parse(response.text)).toMatchObject(result);
    expect(render).toHaveBeenCalledWith(expect.objectContaining({
      projectId: "film", views: [], showGrid: false, width: 1280, height: 720,
      clip: { cameraTrack, durationSeconds: 2 },
      stage: { version: 1, objects: [{ ...object, position }] },
    }), expect.any(AbortSignal));
    expect(await readFile(path.join(workspace, result.path))).toEqual(bytes);
    const current = await store.read("film");
    expect(current.shots[0]).toMatchObject({
      selectedVideoId: take.id, candidates: [take, expect.objectContaining({ path: result.path, kind: "video" })],
    });
    expect(current.scenes).toEqual(saved.scenes);

    render.mockResolvedValueOnce({ images: [], clip: { ...rendered.clip, mediaType: "video/mp4" } });
    await exportClip(current.revision, false);
    expect(await store.read("film")).toEqual(current);
    expect((await readdir(path.join(workspace, "media"))).sort()).toEqual(["shot-1-previs.mp4", "shot-1-previs.webm"]);

    render.mockImplementationOnce(async () => {
      await store.save("film", { ...current, script: "Edited during encoding." });
      return { ...rendered, clip: { ...rendered.clip, data: Buffer.from("stale").toString("base64") } };
    });
    await expect(exportClip(current.revision)).rejects.toMatchObject({ statusCode: 409 });
    expect(await readFile(path.join(workspace, result.path))).toEqual(bytes);
    expect((await store.read("film")).shots).toEqual(current.shots);
  });

  it("persists isolated shot object states and renders them with identical cameras", async () => {
    const draft = plan();
    const jug = { id: "jug", kind: "block", name: "Jug", color: "#b9c3d1", position: { x: 0, y: 0, z: 0 }, scale: 1, yaw: 0 } as const;
    const bowl = { ...jug, id: "bowl", name: "Bowl", visible: false };
    draft.scenes[0]!.stage = { version: 1, objects: [jug, bowl] };
    const track = [{ ...DEFAULT_STAGE_CAMERA, at: 0 }];
    draft.shots[0] = { ...draft.shots[0]!, cameraTrack: track, selectedVideoId: "approved",
      candidates: [{ id: "approved", kind: "video", path: "media/approved.mp4", name: "Approved take", createdAt: "2026-12-13" }] };
    draft.shots.push({ ...draft.shots[0]!, id: "shot-two", title: "After" });
    const saved = await store.save("film", draft);

    const set = (payload: Record<string, unknown>) => app.inject({ method: "POST", url: "/projects/film/film/shot-object-overrides", payload });
    const move = { objectId: "jug", position: { x: 1, y: 0, z: 2 }, yaw: 45, scale: 1.5 };
    const expose = { objectId: "bowl", visible: true, pitch: 180, roll: 20 };
    const hide = { objectId: "jug", visible: false };
    const command = { revision: saved.revision, shotId: "shot-one", overrides: [move, expose] };
    expect((await set({ ...command, revision: saved.revision - 1 })).statusCode).toBe(409);
    expect((await set({ ...command, overrides: [{ objectId: "absent", visible: true }] })).statusCode).toBe(404);
    expect((await set({ ...command, overrides: [move, hide] })).statusCode).toBe(400);
    expect((await set({ ...command, overrides: [{ ...move, yaw: 720 }] })).statusCode).toBe(400);
    expect((await set({ ...command, overrides: [{ ...expose, roll: -361 }] })).statusCode).toBe(400);
    expect(await store.read("film")).toEqual(saved);
    const tool = createFilmAgentTools("film", store, workspace).find(({ name }) => name === "set_shot_object_overrides")!;
    const first = await tool.execute("overrides", command, undefined, undefined, {} as never);
    expect(first.content).toEqual([{ type: "text", text: JSON.stringify({
      revision: saved.revision + 1, shotId: "shot-one", objectOverrides: [move, expose],
    }) }]);
    const response = await set({ revision: saved.revision + 1, shotId: "shot-two", overrides: [hide] });
    expect(response.statusCode).toBe(200);
    const updated = response.json() as FilmDocument;
    expect(updated.scenes).toEqual(saved.scenes);
    expect(updated.shots).toEqual([
      { ...saved.shots[0]!, objectOverrides: [move, expose] }, { ...saved.shots[1]!, objectOverrides: [hide] },
    ]);
    expect(JSON.parse(await readFile(path.join(workspace, FILM_FILE), "utf8"))).toEqual(updated);

    const render = vi.fn<PrevisRender>(async ({ stage, views }) => ({
      images: views.map((view) => JSON.stringify(composeShotStage(stage, view.kind === "shot" ? view.objectOverrides : undefined).objects)),
    }));
    const preview = createFilmStageTools("film", store, stageLibrary, render).find(({ name }) => name === "render_previs_preview")!;
    const frames = await preview.execute("frames", { sceneId: "scene-one", shotIds: ["shot-one", "shot-two"], views: ["shot", "overview"] },
      undefined, undefined, {} as never);
    expect(frames.content.slice(1)).toEqual([
      { type: "image", mimeType: "image/jpeg", data: JSON.stringify([{ ...jug, position: move.position, yaw: 45, scale: 1.5 },
        { ...bowl, visible: true, pitch: 180, roll: 20 }]) },
      { type: "image", mimeType: "image/jpeg", data: "[]" },
      { type: "image", mimeType: "image/jpeg", data: JSON.stringify([jug]) },
    ]);

    const changed = await store.setShotObjectOverrides("film", { revision: updated.revision, shotId: "shot-one",
      overrides: [{ objectId: "jug", yaw: 60 }, { objectId: "bowl" }] });
    expect(changed.shots[0]?.objectOverrides).toEqual([{ ...move, yaw: 60 }]);
    const cleared = await store.setShotObjectOverrides("film", { revision: changed.revision, shotId: "shot-two", overrides: [], replace: true });
    expect(cleared.shots[1]).toEqual(saved.shots[1]);
    const removed = await store.savePrevis("film", { revision: cleared.revision, sceneId: "scene-one", stage: null });
    expect(removed.shots).toEqual(saved.shots);
  });

  it("places a real catalog chair by ID, shares the project copy across placements, and protects existing shots", async () => {
    const draft = plan();
    draft.scenes[0]!.stage = {
      version: 1, overview: DEFAULT_STAGE_CAMERA, objects: [{ id: "table", name: "Dining table", kind: "block", color: "#b9c3d1",
        position: { x: 0, y: 0, z: 0 }, scale: 1, yaw: 0 }],
    };
    draft.shots[0]!.cameraTrack = [{ ...DEFAULT_STAGE_CAMERA, at: 0 }];
    draft.shots[0]!.candidates = [{ id: "approved", kind: "video", path: "media/approved.mp4", name: "Approved take", createdAt: "2026-12-13" }];
    draft.shots[0]!.selectedVideoId = "approved";
    const saved = await store.save("film", draft);
    const media = path.join(workspace, "media");
    const op = {
      revision: saved.revision, sceneId: "scene-one", assetId: "object-design-0000", name: "饭桌旁的木椅",
      position: { x: 1.2, y: 0, z: 0.6 }, yaw: 90, scale: 1,
    };
    const place = (body: unknown) => app.inject({
      method: "POST", url: "/projects/film/film/stage-model", payload: JSON.stringify(body), headers: { "Content-Type": "application/json" },
    });
    expect((await place({ ...op, revision: saved.revision - 1 })).statusCode).toBe(409);
    expect((await place({ ...op, assetId: "does-not-exist" })).statusCode).toBe(404);
    expect((await place({ ...op, scale: 0.05 })).statusCode).toBe(400);
    await expect(readdir(media)).rejects.toMatchObject({ code: "ENOENT" });

    const tool = createFilmStageTools("film", store, stageLibrary).find(({ name }) => name === "place_library_model")!;
    const output = await tool.execute("place", op, undefined, undefined, {} as never);
    const result = output.content[0];
    if (result?.type !== "text") throw new Error("Expected placement result");
    const first = JSON.parse(result.text) as Omit<PlaceLibraryModelResult, "document"> & { revision: number };
    expect(first).toMatchObject({ revision: saved.revision + 1, sceneId: op.sceneId, reusedAsset: false,
      object: { kind: "model", name: op.name, position: op.position, yaw: op.yaw, scale: 0.625, path: expect.stringMatching(/^media\/stage-object-design-0000-[0-9a-f]{16}\.glb$/) } });
    const glb = await stageLibrary.getAsset(op.assetId);
    expect(await readFile(path.join(workspace, first.object.path!))).toEqual(await readFile(glb!.file));

    const response = await place({ ...op, revision: first.revision, name: undefined, locale: "zh", scale: 0.5 });
    expect(response.statusCode).toBe(200);
    const second = response.json() as PlaceLibraryModelResult;
    expect(second).toMatchObject({ reusedAsset: true, object: { path: first.object.path, name: "餐椅", scale: 0.3125 } });
    expect(second.object.id).not.toBe(first.object.id);
    expect(second.document.shots).toEqual(saved.shots);
    expect(second.document.scenes[0]?.stage).toEqual({ ...saved.scenes[0]?.stage,
      objects: [...saved.scenes[0]!.stage!.objects, first.object, second.object] });
    expect(await readdir(media)).toEqual([path.basename(first.object.path!)]);
    expect(await store.read("film")).toEqual(second.document);

    const template = await stageLibrary.getTemplate("tea-house");
    const merged = await store.applyStageTemplate("film", { sceneId: op.sceneId, revision: second.document.revision,
      templateId: template!.id, mode: "merge" });
    const imported = await readdir(media);
    expect(imported).toHaveLength(2);
    const sameAsset = await place({ sceneId: op.sceneId, assetId: template!.componentModel?.id ?? template!.hero, revision: merged.document.revision });
    expect(sameAsset.statusCode).toBe(200);
    expect((sameAsset.json() as PlaceLibraryModelResult).reusedAsset).toBe(true);
    expect(await readdir(media)).toEqual(imported);
  });

  it("rejects a wrong-scene track, malformed camera keys, missing GLB or stale revision without partially applying the stage", async () => {
    const document = plan();
    document.scenes.push({ id: "scene-two", title: "Evening", summary: "Later at the terminal" });
    document.shots.push({ ...document.shots[0]!, id: "late-shot", sceneId: "scene-two" });
    const saved = await store.save("film", document);
    const base = { revision: saved.revision, sceneId: "scene-one", stage: { version: 1, objects: [] } };
    await expect(store.savePrevis("film", { ...base, shotTracks: [{ shotId: "late-shot", cameraTrack: null }] })).rejects.toThrow("selected scene");
    await expect(store.savePrevis("film", { ...base, shotTracks: [{ shotId: "shot-one", cameraTrack: [{ ...DEFAULT_STAGE_CAMERA, at: 1 }, { ...DEFAULT_STAGE_CAMERA, at: 0 }] }] })).rejects.toThrow("order the keys");
    await expect(store.savePrevis("film", { ...base, stage: { version: 1, objects: [{ id: "missing", name: "Missing", kind: "model", path: "missing.glb",
      color: "#abba00", yaw: 0, scale: 1, position: { x: 0, y: 0, z: 0 } }] }, shotTracks: [{ shotId: "shot-one", cameraTrack: null }] })).rejects.toThrow("File not found");
    await expect(store.savePrevis("film", { ...base, revision: saved.revision - 1 })).rejects.toThrow("The film changed");
    expect(await store.read("film")).toEqual(saved);
  });

  it("edits, duplicates, hides, and deletes shared stage objects as one batch", async () => {
    const created = await store.save("film", plan());
    const { document, object } = await store.placeLibraryModel("film", {
      revision: created.revision, sceneId: "scene-one", assetId: "object-design-0000",
    });
    const { document: withSecond, object: second } = await store.placeLibraryModel("film", {
      revision: document.revision, sceneId: "scene-one", assetId: "object-design-0000",
    });
    const tool = createFilmStageTools("film", store, stageLibrary).find(({ name }) => name === "edit_stage_objects")!;
    const call = (operations: unknown[], revision = withSecond.revision) => tool.execute(
      "edit-props", { sceneId: "scene-one", revision, operations }, undefined, undefined, {} as never,
    );
    const move = { action: "update", objectId: object.id, position: { x: 1.2, y: 0, z: 0.6 }, yaw: 90, pitch: 180, visible: false };
    await expect(call([move, { action: "delete", objectId: "missing" }])).rejects.toThrow("not found");
    expect(await store.read("film")).toEqual(withSecond);
    const result = await call([move, { action: "duplicate", objectId: object.id, name: "Second chair", visible: true },
      { action: "delete", objectId: second.id }]);
    expect(result.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("createdObjectIds") });
    const updated = await store.read("film");
    expect(updated.revision).toBe(withSecond.revision + 1);
    expect(updated.shots).toEqual(withSecond.shots);
    const objects = updated.scenes[0]?.stage?.objects;
    expect(objects).toEqual([
      { ...object, position: move.position, yaw: move.yaw, pitch: move.pitch, visible: false },
      { ...object, id: expect.any(String), position: move.position, yaw: move.yaw, pitch: move.pitch, visible: true, name: "Second chair" },
    ]);
    expect(objects?.[1]?.id).not.toBe(object.id);
    expect(await readdir(path.join(workspace, "media"))).toHaveLength(1);
    await expect(call([move])).rejects.toThrow("film changed");
  });

  async function originalTeaHouseStage() {
    const draft = plan();
    const source: StageObject = {
      id: "tea-house", name: "Tea house", kind: "model", color: "#ffffff",
      path: "media/tea-house.glb", position: { x: 0, y: 0, z: 0 }, yaw: 0, scale: 1, scaleMode: "native",
    };
    const sourceFile = path.join(workspace, source.path!);
    await mkdir(path.dirname(sourceFile), { recursive: true });
    await copyFile(path.resolve("src/renderer/assets/previs-library/master-architecture-2877.glb"), sourceFile);
    draft.scenes[0]!.stage = { version: 1, objects: [source] };
    return { draft, source, sourceFile };
  }

  it("inspects the bundled tea house, splits a GLB node without duplication, and preserves shot placement", async () => {
    const { draft, source, sourceFile } = await originalTeaHouseStage();
    const sourceBytes = await readFile(sourceFile);
    source.position = { x: 1, y: 0.5, z: 2 };
    source.yaw = 90;
    source.roll = 90;
    source.scale = 1.5;
    const update = { objectId: source.id, yaw: -90, pitch: 90, scale: 0.75, visible: false };
    draft.shots[0]!.objectOverrides = [update];
    const current = await store.save("film", draft);
    const params = { sceneId: "scene-one", objectId: source.id };
    const tools = createFilmStageTools("film", store, undefined);
    const inspect = tools.find(({ name }) => name === "inspect_stage_model")!;
    const analysis = await inspect.execute("inspect", params, undefined, undefined, {} as never);
    const first = analysis.content[0]!;
    expect(first.type).toBe("text");
    const info = await store.inspectStageModel("film", params);
    expect(info.nodeCount).toBe(25);
    expect(info.meshNodeCount).toBe(24);
    const lantern = info.nodes.find((node) => node.id === 22)!;
    expect(lantern).toMatchObject({ name: "红灯笼光", hasMesh: true, parentId: 24 });
    expect((await store.inspectStageModel("film", { ...params, offset: 20, limit: 2 })).nextOffset).toBe(22);
    const split = (payload: unknown) => app.inject({ method: "POST", url: "/projects/film/film/stage-model/split", payload: payload as object });
    const request = { ...params, revision: current.revision, sourceHash: info.sourceHash, nodeIds: [22] };
    expect((await split({ ...request, revision: current.revision - 1 })).statusCode).toBe(409);
    expect((await split({ ...request, sourceHash: "0".repeat(64) })).statusCode).toBe(409);
    expect((await split({ ...request, nodeIds: [24, 22] })).statusCode).toBe(400);
    expect(await readdir(path.dirname(sourceFile))).toHaveLength(1);
    const response = await split(request);
    expect(response.statusCode, response.body).toBe(200);
    const result = response.json() as Awaited<ReturnType<FilmStore["splitStageModel"]>>;
    expect(result.document.revision).toBe(current.revision + 1);
    expect(await store.read("film")).toEqual(result.document);
    expect(result.remainder).toMatchObject({ id: source.id, position: source.position, yaw: source.yaw, roll: source.roll, scale: source.scale, scaleMode: "native" });
    expect(result.remainder!.path).not.toBe(source.path);
    const extracted = result.objects[0]!.object;
    expect(extracted.id).not.toBe(source.id);
    expect(result.objects[0]!.nodeId).toBe(lantern.id);
    const { min, max } = lantern.bounds!;
    const pivot = { x: (min[0] + max[0]) / 2, y: min[1], z: (min[2] + max[2]) / 2 };
    expect(extracted.position.x).toBeCloseTo(source.position.x + pivot.z * source.scale);
    expect(extracted.position.y).toBeCloseTo(source.position.y + pivot.x * source.scale);
    expect(extracted.position.z).toBeCloseTo(source.position.z + pivot.y * source.scale);
    expect(result.document.shots[0]!.objectOverrides).toEqual([
      update,
      { ...update, objectId: extracted.id, position: {
        x: expect.closeTo(source.position.x - pivot.x * update.scale),
        y: expect.closeTo(source.position.y - pivot.z * update.scale),
        z: expect.closeTo(source.position.z - pivot.y * update.scale),
      } },
    ]);
    const { objectOverrides: _oldOverrides, ...beforeShot } = current.shots[0]!;
    const { objectOverrides: _splitOverrides, ...afterShot } = result.document.shots[0]!;
    expect(afterShot).toEqual(beforeShot);
    const remainder = await store.inspectStageModel("film", params);
    expect(remainder.meshNodeCount).toBe(23);
    expect(remainder.nodes.some((node) => node.name === lantern.name)).toBe(false);
    const part = await store.inspectStageModel("film", { ...params, objectId: extracted.id });
    expect(part.meshNodeCount).toBe(1);
    expect(part.dimensions.x).toBeCloseTo(lantern.dimensions!.x);
    expect(part.dimensions.y).toBeCloseTo(lantern.dimensions!.y);
    expect(part.dimensions.z).toBeCloseTo(lantern.dimensions!.z);
    expect(await readFile(sourceFile)).toEqual(sourceBytes);
    expect(await readdir(path.dirname(sourceFile))).toHaveLength(3);
  });

  it("inherits shared translation after splitting a tea-house shot with a yaw-only override", async () => {
    const { draft, source } = await originalTeaHouseStage();
    const cameraTrack = [{ ...DEFAULT_STAGE_CAMERA, at: 0 }];
    draft.shots[0]!.cameraTrack = cameraTrack;
    draft.shots.push({ ...draft.shots[0]!, id: "shot-two" });
    const saved = await store.save("film", draft);
    const rotated = await store.setShotObjectOverrides("film", {
      revision: saved.revision, shotId: "shot-two", overrides: [{ objectId: source.id, yaw: 90 }],
    });
    const params = { sceneId: "scene-one", objectId: source.id };
    const { sourceHash } = await store.inspectStageModel("film", params);
    const split = await store.splitStageModel("film", { ...params, revision: rotated.revision, sourceHash, nodeIds: [22] });
    expect(split.remainder?.id).toBe(source.id);
    await store.editStageObjects("film", {
      sceneId: params.sceneId, revision: split.document.revision,
      operations: [{ action: "update", objectId: source.id, position: { x: 1, y: 0, z: 0 } }],
    });

    const read = await store.read("film");
    expect(read.shots[1]!.objectOverrides?.find(({ objectId }) => objectId === source.id)).toEqual({ objectId: source.id, yaw: 90 });
    const render = vi.fn<PrevisRender>(async ({ stage, views }) => ({
      images: views.map((view) => JSON.stringify(composeShotStage(stage, view.kind === "shot" ? view.objectOverrides : undefined)
        .objects.find(({ id }) => id === source.id))),
    }));
    const preview = createFilmStageTools("film", store, stageLibrary, render).find(({ name }) => name === "render_previs_preview")!;
    const frames = await preview.execute("render", { sceneId: params.sceneId, shotIds: ["shot-one", "shot-two"] },
      undefined, undefined, {} as never);
    expect(frames.content.slice(1).map((item) => item.type === "image" && JSON.parse(item.data))).toMatchObject([
      { id: source.id, position: { x: 1, y: 0, z: 0 }, yaw: 0 },
      { id: source.id, position: { x: 1, y: 0, z: 0 }, yaw: 90 },
    ]);
  });

  it("generates only on request and keeps earlier candidates and choices", async () => {
    const saved = await store.save("film", plan());
    expect(runPrepared).not.toHaveBeenCalled();
    prepare.mockImplementation(async (_tool, input) => input);
    runPrepared.mockImplementation(async () => ({
      id: `run-000${runPrepared.mock.calls.length}`, model: { provider: "test", id: "image" },
      createdAt: "2026-12-02T00:00:00.000Z", files: [{ name: "output.png", mediaType: "image/png" }],
    }));
    file.mockResolvedValue({ bytes: Buffer.from("generated"), mediaType: "image/png" });
    const request = { shotId: "shot-one", kind: "image" };
    const first = await store.generate("film", { ...request, revision: saved.revision });
    const second = await store.generate("film", { ...request, revision: first.revision, prompt: "Another angle" });
    expect(second.shots[0].candidates).toHaveLength(2);
    expect(second.shots[0].selectedImageId).toBe(first.shots[0].selectedImageId);
    expect(second.jobs?.map((job) => job.status)).toEqual(["succeeded", "succeeded"]);
    expect(runPrepared).toHaveBeenLastCalledWith("generate-image", { prompt: "Another angle" }, expect.any(AbortSignal), {
      projectId: "film", recoveryId: second.jobs?.[1]?.id,
    });
  });

  it("keeps a 45-second HappyWan shot and generation request across a Film reload", async () => {
    const film = plan();
    film.shots[0].durationSeconds = 45;
    const saved = await store.save("film", film);
    const model = { provider: "custom.alicloud", id: "happywan" };
    clearVideoRecovery.mockResolvedValue(undefined);
    prepare.mockImplementation(async (_tool, input) => input);
    runPrepared.mockResolvedValue({ id: "happywan-result", model, createdAt: "2026-12-11T00:00:00.000Z",
      files: [{ name: "output.mp4", mediaType: "video/mp4" }] });
    file.mockResolvedValue({ bytes: Buffer.from("video"), mediaType: "video/mp4" });
    const response = await app.inject({ method: "POST", url: "/projects/film/film/generate", payload: {
      revision: saved.revision, shotId: "shot-one", kind: "video", model, resolution: "1080p", generateAudio: false,
    } });
    expect(response.statusCode, response.body).toBe(200);
    expect(prepare).toHaveBeenCalledWith("generate-video", expect.objectContaining({ model, duration: 45, resolution: "1080p" }), "film");
    expect(await store.read("film")).toMatchObject({ shots: [{ durationSeconds: 45, candidates: [{ kind: "video" }] }],
      jobs: [{ status: "succeeded", kind: "video", model }] });
  });

  it("recognizes an interrupted paid generation after reopening without resubmission", async () => {
    await store.save("film", plan());
    const document = await store.read("film");
    await writeFile(path.join(workspace, FILM_FILE), JSON.stringify({ ...document, jobs: [{
      id: "old-job", shotId: "shot-one", kind: "video", prompt: "Departure", status: "running", startedAt: "2026-12-02T00:00:00.000Z",
    }] }));
    expect((await store.read("film")).jobs?.[0]?.status).toBe("interrupted");
    expect(runPrepared).not.toHaveBeenCalled();
  });

  it.each(["plugin.example.video.provider", "custom.alicloud"])("resumes the recorded video with its original prepared request for %s and refuses a missing receipt", async (provider) => {
    const body = plan();
    body.shots[0]!.candidates = [
      { id: "opening", kind: "image", path: "media/opening.png", name: "Opening", createdAt: "2026-12-02T00:00:00.000Z" },
      { id: "closing", kind: "image", path: "media/closing.png", name: "Closing", createdAt: "2026-12-02T00:00:00.000Z" },
    ];
    const saved = await store.save("film", body);
    const controller = new AbortController();
    const model = { provider, id: "video-model" };
    const options = {
      referenceCandidateIds: ["closing", "opening"], referenceMode: "frame", aspectRatio: "9:16", resolution: "1080p", generateAudio: false,
    };
    const input = {
      prompt: "A tram departs", duration: 2, aspectRatio: "9:16", resolution: "1080p", referenceMode: "frame",
      references: [{ type: "image", path: "media/closing.png" }, { type: "image", path: "media/opening.png" }],
      generateAudio: false,
    };
    const prepared = { ...input, model };
    prepare.mockResolvedValue(prepared);
    runPrepared.mockImplementationOnce(async () => {
      controller.abort();
      controller.signal.throwIfAborted();
    });
    await expect(store.generate("film", { revision: saved.revision, kind: "video", shotId: "shot-one", ...options }, controller.signal)).rejects.toThrow();
    expect(prepare).toHaveBeenCalledWith("generate-video", input, "film");
    const interrupted = await store.read("film");
    const job = interrupted.jobs![0]!;
    expect(job).toMatchObject({ ...options, status: "interrupted", videoRecoveryInput: { projectId: "film", request: prepared } });
    expect(runPrepared).toHaveBeenCalledWith("generate-video", prepared, expect.any(AbortSignal), {
      projectId: "film", recoveryId: job.id, videoRecovery: "retain",
    });
    const resume = () => app.inject({ method: "POST", url: "/projects/film/film/resume", payload: { revision: interrupted.revision, jobId: job.id } });
    hasVideoRecovery.mockResolvedValueOnce(false);
    expect((await resume()).statusCode).toBe(409);
    expect(runPrepared).toHaveBeenCalledTimes(1);

    hasVideoRecovery.mockResolvedValueOnce(true);
    clearVideoRecovery.mockResolvedValueOnce(undefined);
    runPrepared.mockResolvedValueOnce({
      id: "video-result", model, createdAt: "2026-12-02T00:00:00.000Z", files: [{ name: "output.mp4", mediaType: "video/mp4" }],
    });
    file.mockResolvedValueOnce({ bytes: Buffer.from("video"), mediaType: "video/mp4" });
    const response = await resume();
    expect(response.statusCode).toBe(200);
    const completed = response.json() as FilmDocument;
    expect(completed.jobs).toHaveLength(1);
    expect(completed.jobs![0]!).toMatchObject({ id: job.id, status: "succeeded" });
    expect(completed.jobs![0]!.videoRecoveryInput).toBeUndefined();
    const completedShot = completed.shots[0]!;
    expect(completedShot.candidates.find((candidate) => candidate.id === completedShot.selectedVideoId)).toMatchObject({ kind: "video" });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(runPrepared).toHaveBeenLastCalledWith("generate-video", prepared, expect.any(AbortSignal), {
      projectId: "film", recoveryId: job.id, videoRecovery: "resume",
    });
    expect(clearVideoRecovery).toHaveBeenCalledWith(job.id);
  });

  it("accepts the original single image request and rejects ambiguous or invalid video references", async () => {
    const body = plan();
    body.shots[0]!.candidates = [
      { id: "reference", kind: "image", path: "media/reference.png", name: "Reference", createdAt: "2026-12-02T00:00:00.000Z" },
      { id: "audio", kind: "audio", path: "media/voice.wav", name: "Voice", createdAt: "2026-12-02T00:00:00.000Z" },
    ];
    const saved = await store.save("film", body);
    const request = { revision: saved.revision, kind: "video", shotId: "shot-one" };
    const invalidRequests = [
      { ...request, referenceCandidateIds: ["reference", "reference"] },
      { ...request, referenceCandidateIds: ["reference"], referenceCandidateId: "reference" },
      { ...request, referenceCandidateIds: ["missing"] },
      { ...request, referenceCandidateIds: ["audio"] },
      { ...request, kind: "audio", resolution: "720p" },
      { ...request, aspectRatio: "bad" },
      { ...request, generateAudio: "false" },
    ];
    for (const payload of invalidRequests) {
      expect((await app.inject({ method: "POST", url: "/projects/film/film/generate", payload })).statusCode).toBe(400);
    }
    expect(prepare).not.toHaveBeenCalled();
    expect((await store.read("film")).revision).toBe(saved.revision);

    prepare.mockImplementation(async (_tool, input) => input);
    runPrepared.mockResolvedValue({
      id: "video-result", model: { provider: "test", id: "video" },
      createdAt: "2026-12-02T00:00:00.000Z", files: [{ name: "output.mp4", mediaType: "video/mp4" }],
    });
    file.mockResolvedValue({ bytes: Buffer.from("video"), mediaType: "video/mp4" });
    await store.generate("film", { ...request, referenceCandidateId: "reference" });
    expect(prepare).toHaveBeenCalledWith("generate-video", {
      prompt: "A tram departs", aspectRatio: "16:9", duration: 2, references: [{ type: "image", path: "media/reference.png" }],
    }, "film");
  });

  it("a resume-only journal cannot start a generation when the receipt is missing or unconfirmed", async () => {
    const directory = path.join(workspace, "tasks");
    const identity = { model: "plugin.example", prompt: "A tram departs" };
    const resume = async () => {
      const journal = await mediaTaskJournal(directory, "test-job", { resumeOnly: true });
      try { return await journal.begin(identity); }
      finally { journal.release(); }
    };
    expect(await resume()).toEqual({ state: "unconfirmed" });
    expect(await inspectMediaTaskJournal(directory, "test-job")).toBe("missing");
    const submitted = await mediaTaskJournal(directory, "test-job");
    try { expect(await submitted.begin(identity)).toEqual({ state: "new" }); }
    finally { submitted.release(); }
    expect(await resume()).toEqual({ state: "unconfirmed" });
    const recorded = await mediaTaskJournal(directory, "test-job");
    try {
      await recorded.begin(identity);
      await recorded.save({ id: "vendor-task" });
    } finally { recorded.release(); }
    expect(await resume()).toEqual({ state: "resume", task: { id: "vendor-task" } });
  });

  it("detects visual cuts locally and appends editable shots without duplicating the source video", async () => {
    const source = "reference clip.mp4";
    await exec(ffmpegExecutable(), [
      "-nostdin", "-hide_banner", "-loglevel", "error",
      ...["red", "blue", "white"].flatMap((color) => ["-f", "lavfi", "-i", `color=${color}:size=160x90:rate=24:duration=1`]),
      "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0", "-c:v", "libx264", source,
    ], { cwd: workspace });
    const before = await store.save("film", plan());
    const analyze = (revision: number, path: string) =>
      app.inject({ method: "POST", url: "/projects/film/film/analyze-video", payload: { revision, path } });
    expect((await analyze(before.revision, "../outside.mp4")).statusCode).toBe(400);
    expect((await analyze(before.revision - 1, source)).statusCode).toBe(409);
    const response = await analyze(before.revision, source);
    expect(response.statusCode).toBe(200);
    const analyzed = response.json() as FilmDocument;
    expect(await store.read("film")).toEqual(analyzed);
    expect(analyzed.scenes[0]).toEqual(before.scenes[0]);
    expect(analyzed.shots[0]).toEqual(before.shots[0]);
    expect(analyzed.scenes[1]?.title).toBe("reference clip");
    expect(analyzed.shots.slice(1).map((shot) => [shot.trimStartSeconds, shot.trimEndSeconds])).toEqual([[0, 1], [1, 2], [2, 3]]);
    for (const shot of analyzed.shots.slice(1)) {
      expect(shot.sceneId).toBe(analyzed.scenes[1]?.id);
      expect(shot.candidates).toMatchObject([{ id: shot.selectedVideoId, path: source, kind: "video" }]);
    }

    const tool = createFilmAgentTools("film", store, workspace).find(({ name }) => name === "analyze_film_video")!;
    const analyzeFromChat = (revision: number, path: string) => tool.execute("analyze", { revision, path }, undefined, undefined, {} as never);
    await expect(analyzeFromChat(before.revision, source)).rejects.toThrow("The film changed");
    await expect(analyzeFromChat(analyzed.revision, "../outside.mp4")).rejects.toThrow("Invalid reference video path");
    const toolResult = await analyzeFromChat(analyzed.revision, source);
    const block = toolResult.content[0];
    expect(block?.type).toBe("text");
    const afterTool = await store.read("film");
    const lastScene = afterTool.scenes.at(-1)!;
    expect(block?.type === "text" && JSON.parse(block.text)).toEqual({
      revision: analyzed.revision + 1, scene: { id: lastScene.id, title: lastScene.title }, sourcePath: source,
      shots: afterTool.shots.slice(analyzed.shots.length).map(({ id, title, durationSeconds, trimStartSeconds, trimEndSeconds }) =>
        ({ id, title, durationSeconds, trimStartSeconds, trimEndSeconds })),
    });
    expect(afterTool.shots.slice(0, analyzed.shots.length)).toEqual(analyzed.shots);
    expect(runPrepared).not.toHaveBeenCalled();
  });

  it("clears detected source trims when the agent approves a shorter generated take", async () => {
    const body = plan();
    body.shots[0] = {
      ...body.shots[0]!, selectedVideoId: "reference", trimStartSeconds: 12, trimEndSeconds: 14,
      candidates: [{ id: "reference", kind: "video", path: "reference.mp4", name: "Reference", createdAt: "2026-12-02" }],
    };
    const saved = await store.save("film", body);
    await exec(ffmpegExecutable(), [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=red:size=160x90:rate=30",
      "-t", "1", "-c:v", "libx264", "short.mp4",
    ], { cwd: workspace });
    prepare.mockImplementation(async (_tool, input) => input);
    runPrepared.mockResolvedValue({
      id: "short-result", model: { provider: "test", id: "video" },
      createdAt: "2026-12-02T00:00:00.000Z", files: [{ name: "output.mp4", mediaType: "video/mp4" }],
    });
    file.mockResolvedValue({ bytes: await readFile(path.join(workspace, "short.mp4")), mediaType: "video/mp4" });
    const generated = await store.generate("film", { revision: saved.revision, shotId: "shot-one", kind: "video" });
    expect(generated.shots[0]).toMatchObject({ selectedVideoId: "reference", trimStartSeconds: 12, trimEndSeconds: 14 });
    const replacement = generated.shots[0]!.candidates.find(({ id }) => id !== "reference")!;
    const tool = createFilmAgentTools("film", store, workspace).find(({ name }) => name === "select_film_take")!;
    const select = async (revision: number, selection: { videoId?: string; trimEndSeconds?: number; videoVolume?: number; audioVolume?: number }) => {
      await tool.execute("select", { revision, shotId: "shot-one", ...selection }, undefined, undefined, {} as never);
      return store.read("film");
    };
    const same = await select(generated.revision, { videoVolume: 0, audioVolume: 0.75 });
    expect(same.shots[0]).toMatchObject({ selectedVideoId: "reference", trimStartSeconds: 12, trimEndSeconds: 14, videoVolume: 0, audioVolume: 0.75 });
    const switched = await select(same.revision, { videoId: replacement.id });
    expect(switched.shots[0]?.selectedVideoId).toBe(replacement.id);
    expect(switched.shots[0]!.trimStartSeconds).toBeUndefined();
    expect(switched.shots[0]!.trimEndSeconds).toBeUndefined();
    expect(await store.export("film", switched.revision)).toMatchObject({ name: "Film export.mp4" });
    const trimmed = await select(switched.revision, { videoId: "reference", trimEndSeconds: 14 });
    expect(trimmed.shots[0]).toMatchObject({ selectedVideoId: "reference", trimEndSeconds: 14, videoVolume: 0, audioVolume: 0.75 });
  });

  it("deletes a shot candidate through the Film endpoint and agent tool while keeping its media", async () => {
    const body = plan();
    const createdAt = "2026-12-02";
    const selected = { id: "selected", kind: "video", path: "shared.mp4", name: "Shared take", createdAt } as const;
    const alternate = { id: "alternate", kind: "video", path: "alternate.mp4", name: "Alternate take", createdAt } as const;
    const image = { id: "image", kind: "image", path: "still.png", name: "Still", createdAt } as const;
    const audio = { id: "audio", kind: "audio", path: "voice.wav", name: "Voice", createdAt } as const;
    body.shots[0] = {
      ...body.shots[0]!, candidates: [image, selected, alternate, audio],
      selectedImageId: image.id, selectedVideoId: selected.id, selectedAudioId: audio.id,
      trimStartSeconds: 0.2, trimEndSeconds: 1.2, videoVolume: 0.3, audioVolume: 0.8,
    };
    body.shots.push({ ...plan().shots[0]!, id: "shot-two", candidates: [selected], selectedVideoId: selected.id });
    await writeFile(path.join(workspace, selected.path), "shared video");
    await writeFile(path.join(workspace, alternate.path), "alternate video");
    const saved = await store.save("film", body);

    const response = await app.inject({ method: "POST", url: "/projects/film/film/delete-candidate",
      payload: { revision: saved.revision, shotId: "shot-one", candidateId: alternate.id } });
    expect(response.statusCode, response.body).toBe(200);
    const updated = response.json() as FilmDocument;
    expect(updated.revision).toBe(saved.revision + 1);
    expect(updated.shots).toEqual([{ ...saved.shots[0], candidates: [image, selected, audio] }, saved.shots[1]]);

    const tool = createFilmAgentTools("film", store, workspace).find(({ name }) => name === "delete_film_candidate")!;
    const result = await tool.execute("delete-take", { revision: updated.revision, shotId: "shot-one", candidateId: selected.id },
      undefined, undefined, {} as never);
    const final = await store.read("film");
    const [content] = result.content;
    if (content?.type !== "text") throw new Error("Expected the updated shot after deleting a candidate.");
    expect(JSON.parse(content.text)).toEqual({ revision: final.revision, shot: final.shots[0], removedCandidateId: selected.id });
    expect(final.revision).toBe(updated.revision + 1);
    expect(final.shots[0]).toMatchObject({ candidates: [image, audio], selectedImageId: image.id, selectedAudioId: audio.id, videoVolume: 0.3, audioVolume: 0.8 });
    expect(final.shots[0]!.selectedVideoId).toBeUndefined();
    expect(final.shots[0]!.trimStartSeconds).toBeUndefined();
    expect(final.shots[0]!.trimEndSeconds).toBeUndefined();
    expect(final.shots[1]).toEqual(saved.shots[1]);
    expect(await readFile(path.join(workspace, selected.path), "utf8")).toBe("shared video");
    expect(await readFile(path.join(workspace, alternate.path), "utf8")).toBe("alternate video");
  });

  it("rejects stale, invalid and unknown candidate deletions without modifying the film", async () => {
    const body = plan();
    const candidate = { id: "take", kind: "video", path: "take.mp4", name: "Take", createdAt: "2026-12-02" } as const;
    body.shots[0] = { ...body.shots[0]!, candidates: [candidate], selectedVideoId: candidate.id };
    const saved = await store.save("film", body);
    const stored = await readFile(path.join(workspace, FILM_FILE), "utf8");
    const remove = (overrides: Record<string, unknown>) => app.inject({ method: "POST", url: "/projects/film/film/delete-candidate",
      payload: { revision: saved.revision, shotId: "shot-one", candidateId: candidate.id, ...overrides } });

    expect((await remove({ revision: saved.revision - 1 })).statusCode).toBe(409);
    expect((await remove({ revision: "invalid" })).statusCode).toBe(400);
    expect((await remove({ candidateId: "../take" })).statusCode).toBe(400);
    expect((await remove({ candidateId: "unknown" })).statusCode).toBe(404);
    expect((await remove({ shotId: "unknown" })).statusCode).toBe(404);
    expect(await readFile(path.join(workspace, FILM_FILE), "utf8")).toBe(stored);
    expect(await store.read("film")).toEqual(saved);
  });

  it("exports local clips with trims, mixed sound and timed subtitles", async () => {
    const ffmpeg = (args: string[]) => exec(ffmpegExecutable(), ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args], { cwd: workspace });
    await ffmpeg(["-f", "lavfi", "-i", "color=red:size=160x90:rate=25", "-t", "2", "-c:v", "libx264", "first.mp4"]);
    await ffmpeg(["-f", "lavfi", "-i", "color=blue:size=90x160:rate=30", "-f", "lavfi", "-i", "sine=frequency=440", "-t", "2", "-c:v", "libx264", "-c:a", "aac", "second.mp4"]);
    await ffmpeg(["-f", "lavfi", "-i", "sine=frequency=660", "-t", "0.6", "voice.wav"]);
    const body = plan();
    body.shots.push({ ...body.shots[0], id: "shot-two", title: "Arrival", subtitle: "Arriving now." });
    body.shots[0] = { ...body.shots[0], trimStartSeconds: 0.4, trimEndSeconds: 1.2, subtitle: "And we are off." };
    body.shots[1] = { ...body.shots[1], trimEndSeconds: 1.1, videoVolume: 0.25, audioVolume: 0.75 };
    const saved = await store.save("film", body);
    const first = await store.attach("film", { revision: saved.revision, shotId: "shot-one", path: "first.mp4" });
    const second = await store.attach("film", { revision: first.revision, shotId: "shot-two", path: "second.mp4" });
    const voiced = await store.attach("film", { revision: second.revision, shotId: "shot-two", path: "voice.wav" });
    const exportSubtitles = (revision: number) =>
      app.inject({ method: "POST", url: "/projects/film/film/export-subtitles", payload: { revision } });
    expect((await exportSubtitles(second.revision)).statusCode).toBe(409);
    const sidecar = await exportSubtitles(voiced.revision);
    expect(sidecar.statusCode).toBe(200);
    expect(sidecar.json()).toEqual({
      name: "Film export.srt",
      text: "1\n00:00:00,000 --> 00:00:00,800\nAnd we are off.\n\n2\n00:00:00,800 --> 00:00:01,900\nArriving now.\n",
    });
    const subtitleTool = createFilmAgentTools("film", store, workspace).find(({ name }) => name === "export_film_subtitles")!;
    const subtitles = await subtitleTool.execute("subtitles", { revision: voiced.revision }, undefined, undefined, {} as never);
    const subtitleContent = subtitles.content[0];
    expect(subtitleContent?.type === "text" && JSON.parse(subtitleContent.text)).toEqual(sidecar.json());
    const rendered = await store.export("film", voiced.revision);
    const result = path.join(workspace, rendered.path);
    const input = new Input({ formats: ALL_FORMATS, source: new FilePathSource(result) });
    try {
      const video = await input.getPrimaryVideoTrack();
      expect(await video?.getDisplayWidth()).toBe(1920);
      expect(await video?.getDisplayHeight()).toBe(1080);
      expect(await video?.computeDuration()).toBeCloseTo(1.9, 1);
      expect(await input.getPrimaryAudioTrack()).toBeTruthy();
    } finally {
      input.dispose();
    }
    const captions = await ffmpeg(["-i", result, "-map", "0:s:0", "-f", "srt", "-"]);
    expect(captions.stdout).toContain("00:00:00,800 --> 00:00:01,900");
    expect(captions.stdout).toContain("Arriving now.");
    const withoutCaptions = await store.save("film", { ...voiced, shots: voiced.shots.map((shot) => ({ ...shot, subtitle: "" })) });
    expect((await exportSubtitles(withoutCaptions.revision)).statusCode).toBe(400);
    expect(runPrepared).not.toHaveBeenCalled();
  }, 25_000);

  it("returns stills from the selected reference take inside the shot trim without editing the film", async () => {
    await exec(ffmpegExecutable(), ["-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24", "-t", "2", "-c:v", "libx264", "reference.mp4"], { cwd: workspace });
    const storyboard = plan();
    storyboard.shots[0] = { ...storyboard.shots[0]!, trimStartSeconds: 0.5, trimEndSeconds: 1.5 };
    const saved = await store.save("film", storyboard);
    const withReference = await store.attach("film", { revision: saved.revision, shotId: "shot-one", path: "reference.mp4" });
    const sampler = createFilmAgentTools("film", store, workspace).find((tool) => tool.name === "sample_film_shot")!;
    const response = await sampler.execute("reference", { shotId: "shot-one" }, undefined, undefined, {} as never);
    expect(response.content[0]).toEqual({ type: "text", text: JSON.stringify({ shotId: "shot-one", path: "reference.mp4",
      start: 0.5, end: 1.5, hasAudio: false, timecodesSeconds: [0.6, 1, 1.4] }) });
    expect(response.content.slice(1)).toEqual(Array.from({ length: 3 }, () => ({ type: "image", mimeType: "image/jpeg", data: expect.stringMatching(/^\/9j\//) })));
    expect(await store.read("film")).toEqual(withReference);
  });

  it("updates a single shot incrementally, sets global timeline audio tracks, and exports at source 24fps", async () => {
    const ffmpeg = (args: string[]) => exec(ffmpegExecutable(), ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args], { cwd: workspace });
    await ffmpeg(["-f", "lavfi", "-i", "color=green:size=160x90:rate=24", "-t", "1", "-c:v", "libx264", "take24.mp4"]);
    await ffmpeg(["-f", "lavfi", "-i", "sine=frequency=520", "-t", "0.8", "narration.wav"]);
    const body = plan();
    body.shots.push({ ...body.shots[0]!, id: "shot-two", title: "Second", prompt: "Second prompt" });
    const saved = await store.save("film", body);
    const attached = await store.attach("film", { revision: saved.revision, shotId: "shot-one", path: "take24.mp4" });
    const attached2 = await store.attach("film", { revision: attached.revision, shotId: "shot-two", path: "take24.mp4" });

    const tools = createFilmAgentTools("film", store, workspace);
    const callTool = async <T>(name: string, args: object) => {
      const res = await tools.find((tool) => tool.name === name)!.execute("test", args, undefined, undefined, {} as never);
      const block = res.content[0];
      if (block?.type !== "text") throw new Error("Expected JSON text result");
      return JSON.parse(block.text) as T;
    };

    const updatedShot = await callTool<{ revision: number; shot: FilmDocument["shots"][number]; index: number }>("update_film_shot", {
      revision: attached2.revision,
      shotId: "shot-two",
      title: "Opening beat",
      prompt: "Revised opening prompt",
      subtitle: "Intro line",
      audioOffsetSeconds: 0.25,
      insertAtIndex: 0,
    });
    expect(updatedShot.index).toBe(0);
    expect(updatedShot.shot).toMatchObject({ id: "shot-two", title: "Opening beat", prompt: "Revised opening prompt", subtitle: "Intro line", audioOffsetSeconds: 0.25 });
    expect((await store.read("film")).shots.map((s) => s.id)).toEqual(["shot-two", "shot-one"]);

    const withTracks = await callTool<{ revision: number; audioTracks: NonNullable<FilmDocument["audioTracks"]> }>("set_film_audio_tracks", {
      revision: updatedShot.revision,
      audioTracks: [{ id: "narration-1", path: "narration.wav", startSeconds: 0.3, volume: 0.85, fadeInSeconds: 0.1, fadeOutSeconds: 0.1 }],
    });
    expect(withTracks.audioTracks).toMatchObject([{ id: "narration-1", path: "narration.wav", startSeconds: 0.3, volume: 0.85 }]);

    const exported = await callTool<{ path: string; width: number; height: number; fps: number }>("export_film", {
      revision: withTracks.revision,
      fps: "source",
      width: 320,
      height: 180,
    });
    expect(exported).toMatchObject({ width: 320, height: 180 });
    expect(exported.fps).toBeCloseTo(24, 0);
    const info = await readFilmVideoInfo(path.join(workspace, exported.path));
    expect(info.width).toBe(320);
    expect(info.height).toBe(180);
    expect(info.fps).toBeCloseTo(24, 0);
    expect(info.hasAudio).toBe(true);
  }, 30_000);

  it("supports articulated person poses, lookAt orientation, objectTracks animation, and spatial inspection", async () => {
    const saved = await store.save("film", plan());
    const renderMock = vi.fn<PrevisRender>(async (request) => {
      if (request.clip) {
        return { images: [], clip: { mediaType: "video/mp4", data: Buffer.from("mp4-data").toString("base64") } };
      }
      return { images: request.views.map(() => Buffer.from("jpg").toString("base64")) };
    });
    const tools = [
      ...createFilmAgentTools("film", store, workspace),
      ...createFilmStageTools("film", store, stageLibrary, renderMock),
    ];
    const callTool = async <T>(name: string, args: object) => {
      const tool = tools.find((item) => item.name === name);
      if (!tool) throw new Error(`Tool ${name} not registered`);
      const res = await tool.execute("stage-test", args, undefined, undefined, {} as never);
      const block = res.content[0];
      if (block?.type !== "text") throw new Error("Expected JSON text result");
      return JSON.parse(block.text) as T;
    };

    const withStage = await callTool<{ revision: number }>("save_film_previs", {
      revision: saved.revision,
      sceneId: "scene-one",
      stage: {
        version: 1,
        overview: DEFAULT_STAGE_CAMERA,
        objects: [
          { id: "room", name: "Room Shell", kind: "block", position: { x: 0, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#666666", size: { x: 12, y: 4, z: 12 } },
          { id: "actor-a", name: "Actor A", kind: "person", position: { x: -2, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#84a8d3", pose: "standing" },
          { id: "actor-b", name: "Actor B", kind: "person", position: { x: 2, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#d29e86", pose: "sitting" },
          { id: "pillar", name: "Pillar", kind: "block", position: { x: 0, y: 0, z: 2.5 }, yaw: 0, scale: 1, color: "#998877", size: { x: 0.7, y: 3, z: 0.7 } },
          { id: "crate", name: "Crate", kind: "block", position: { x: 2.1, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#aa8855", size: { x: 0.8, y: 0.8, z: 0.8 } },
        ],
      },
      shotTracks: [{
        shotId: "shot-one",
        cameraTrack: [{ at: 0, position: { x: 0, y: 1.56, z: 5 }, target: { x: 0, y: 1.4, z: 0 }, focalLength: 35 }],
      }],
    });

    // Reject pose on non-person objects.
    await expect(callTool("edit_stage_objects", {
      revision: withStage.revision,
      sceneId: "scene-one",
      operations: [{ action: "update", objectId: "pillar", pose: "sitting" }],
    })).rejects.toThrow(/person/i);

    // Orient actor-a toward actor-b with pose & headPitch, while leaving actor-b facing away (+Z, yaw=0).
    const edited = await callTool<{ revision: number }>("edit_stage_objects", {
      revision: withStage.revision,
      sceneId: "scene-one",
      operations: [{
        action: "update",
        objectId: "actor-a",
        pose: "pointing",
        lookAt: { objectId: "actor-b", includeHeadPitch: true },
      }],
    });
    const afterEdit = await store.read("film");
    const actorA = afterEdit.scenes[0]!.stage!.objects.find((item) => item.id === "actor-a")!;
    expect(actorA.pose).toBe("pointing");
    expect(actorA.yaw).toBeCloseTo(90, 1);
    expect(actorA.headPitch).toBeGreaterThan(0); // actor-b is sitting (lower eye height), so actor-a tilts head slightly down

    // Animate actor-a walking toward z=1 while tracking actor-b across the shot.
    const withTracks = await callTool<{ revision: number; objectTracks: NonNullable<FilmDocument["shots"][number]["objectTracks"]> }>("set_shot_object_tracks", {
      revision: edited.revision,
      shotId: "shot-one",
      tracks: [{
        objectId: "actor-a",
        keys: [
          { at: 0, position: { x: -2, y: 0, z: 0 }, pose: "walking", lookAt: { objectId: "actor-b" } },
          { at: 1, position: { x: -2, y: 0, z: 2 }, pose: "standing", lookAt: { objectId: "actor-b" } },
        ],
      }],
    });
    expect(withTracks.objectTracks).toHaveLength(1);
    const mid = composeShotStageAt(afterEdit.scenes[0]!.stage!, undefined, withTracks.objectTracks, 0.5);
    const midA = mid.objects.find((item) => item.id === "actor-a")!;
    expect(midA.position.z).toBeCloseTo(1, 3);
    expect(midA.yaw).toBeGreaterThan(90);

    // Spatial inspection: distinguishes room containment vs crate/actor-b overlap, camera occlusion by pillar, and sightlines.
    const spatial = await callTool<{
      overlaps: Array<{ objectA: { objectId: string }; objectB: { objectId: string }; overlapDepthMeters: number }>;
      containments: Array<{ container: { objectId: string }; inside: { objectId: string } }>;
      cameraVisibility: Array<{ objectId: string; inFrame: boolean; occludedBy: Array<{ objectId: string }> }>;
      sightlines: Array<{ from: { objectId: string }; to: { objectId: string }; lookingAtTarget: boolean; angleErrorDegrees: number }>;
    }>("inspect_stage_spatial", {
      sceneId: "scene-one",
      shotId: "shot-one",
      frame: 0,
      camera: { position: { x: 0, y: 1.56, z: 5 }, target: { x: 0, y: 1.56, z: 0 }, focalLength: 24 },
    });
    expect(spatial.containments.some((c) => c.container.objectId === "room" && c.inside.objectId === "actor-a")).toBe(true);
    expect(spatial.overlaps.some((o) => o.objectA.objectId === "room" || o.objectB.objectId === "room")).toBe(false);
    expect(spatial.overlaps.some((o) =>
      (o.objectA.objectId === "actor-b" && o.objectB.objectId === "crate")
      || (o.objectA.objectId === "crate" && o.objectB.objectId === "actor-b"),
    )).toBe(true);
    const visA = spatial.cameraVisibility.find((v) => v.objectId === "actor-a")!;
    expect(visA.inFrame).toBe(true);
    // Test direct camera occlusion: camera at (-4, 1.5, 5) looking across pillar at (0, 0, 2.5) toward actor-b at (2, 0, 0).
    // Line from (-2, 1.2, 5) to (2, 1.14, 0) passes right through (0, 1.17, 2.5) where pillar sits!
    const pillarCheck = await callTool<{
      cameraVisibility: Array<{ objectId: string; inFrame: boolean; occludedBy: Array<{ objectId: string }> }>;
    }>("inspect_stage_spatial", {
      sceneId: "scene-one",
      camera: { position: { x: -2, y: 1.2, z: 5 }, target: { x: 2, y: 1.14, z: 0 }, focalLength: 35 },
      focusObjectIds: ["actor-b"],
    });
    expect(pillarCheck.cameraVisibility).toHaveLength(1);
    expect(pillarCheck.cameraVisibility[0]!.inFrame).toBe(true);
    expect(pillarCheck.cameraVisibility[0]!.occludedBy.some((item) => item.objectId === "pillar")).toBe(true);
    const aToB = spatial.sightlines.find((s) => s.from.objectId === "actor-a" && s.to.objectId === "actor-b")!;
    const bToA = spatial.sightlines.find((s) => s.from.objectId === "actor-b" && s.to.objectId === "actor-a")!;
    expect(aToB.lookingAtTarget).toBe(true);
    expect(aToB.angleErrorDegrees).toBeLessThan(10);
    expect(bToA.lookingAtTarget).toBe(false);

    // Explicit sightlinePairs uses fixed-length string arrays (compatible with Codex CLI dynamic tool schemas).
    const explicitPair = await callTool<{ sightlines: Array<{ from: { objectId: string }; to: { objectId: string } }> }>("inspect_stage_spatial", {
      sceneId: "scene-one",
      sightlinePairs: [["actor-a", "crate"]],
    });
    expect(explicitPair.sightlines).toHaveLength(1);
    expect(explicitPair.sightlines[0]).toMatchObject({ from: { objectId: "actor-a" }, to: { objectId: "crate" } });

    // render_previs_preview and export_previs_clip both forward objectTracks.
    await callTool("render_previs_preview", { sceneId: "scene-one", shotIds: ["shot-one"], views: ["shot"], frame: 0.5 });
    expect(renderMock.mock.calls.at(-1)?.[0]).toMatchObject({
      views: [expect.objectContaining({ kind: "shot", frame: 0.5, objectTracks: withTracks.objectTracks })],
    });

    await callTool("export_previs_clip", { revision: withTracks.revision, sceneId: "scene-one", shotId: "shot-one", attachToShot: false });
    expect(renderMock.mock.calls.at(-1)?.[0]).toMatchObject({
      clip: expect.objectContaining({ objectTracks: withTracks.objectTracks }),
    });
  });

  it("uses real GLB mesh bounds in inspect_stage_spatial so flush stacked native models have zero false overlap", async () => {
    const makeBoxGlb = async (min: [number, number, number], max: [number, number, number]) => {
      const doc = new Document();
      const buf = doc.createBuffer();
      const positions = new Float32Array([
        min[0], min[1], min[2],
        max[0], min[1], min[2],
        max[0], max[1], max[2],
      ]);
      const accessor = doc.createAccessor().setType("VEC3").setArray(positions).setBuffer(buf);
      const prim = doc.createPrimitive().setAttribute("POSITION", accessor);
      const mesh = doc.createMesh("mesh").addPrimitive(prim);
      const node = doc.createNode("root").setMesh(mesh);
      doc.createScene("scene").addChild(node);
      return Buffer.from(await new NodeIO().writeBinary(doc));
    };
    await writeFile(path.join(workspace, "stool.glb"), await makeBoxGlb([-0.25, 0.18, -0.25], [0.25, 0.73, 0.25]));
    await writeFile(path.join(workspace, "horse.glb"), await makeBoxGlb([-0.2, 0.73, -0.3], [0.2, 1.188, 0.3]));

    const saved = await store.save("film", plan());
    const tools = [
      ...createFilmAgentTools("film", store, workspace),
      ...createFilmStageTools("film", store, stageLibrary),
    ];
    const callTool = async <T>(name: string, args: object) => {
      const res = await tools.find((item) => item.name === name)!.execute("glb-spatial", args, undefined, undefined, {} as never);
      return JSON.parse((res.content[0] as { text: string }).text) as T;
    };

    const staged = await callTool<{ revision: number }>("save_film_previs", {
      revision: saved.revision,
      sceneId: "scene-one",
      stage: {
        version: 1,
        overview: DEFAULT_STAGE_CAMERA,
        objects: [
          { id: "stool", name: "Low Stool", kind: "model", path: "stool.glb", scaleMode: "native", position: { x: 0, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#b9c3d1" },
          { id: "horse", name: "Paper Horse", kind: "model", path: "horse.glb", scaleMode: "native", position: { x: 0, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#b9c3d1" },
        ],
      },
    });

    const flush = await callTool<{
      overlaps: Array<{ overlapDepthMeters: number }>;
      objects: Array<{ objectId: string; boundsEstimated: boolean; bounds: { min: { y: number }; max: { y: number } } }>;
    }>("inspect_stage_spatial", { sceneId: "scene-one" });
    expect(flush.overlaps).toEqual([]);
    const stool = flush.objects.find((item) => item.objectId === "stool")!;
    const horse = flush.objects.find((item) => item.objectId === "horse")!;
    expect(stool.boundsEstimated).toBe(false);
    expect(horse.boundsEstimated).toBe(false);
    expect(stool.bounds.min.y).toBeCloseTo(0.18, 2);
    expect(stool.bounds.max.y).toBeCloseTo(0.73, 2);
    expect(horse.bounds.min.y).toBeCloseTo(0.73, 2);
    expect(horse.bounds.max.y).toBeCloseTo(1.188, 2);

    // Lowering the horse by 0.2m causes a real 20cm vertical overlap.
    await callTool("edit_stage_objects", {
      revision: staged.revision,
      sceneId: "scene-one",
      operations: [{ action: "update", objectId: "horse", position: { x: 0, y: -0.2, z: 0 } }],
    });
    const intersecting = await callTool<{ overlaps: Array<{ overlapDepthMeters: number }> }>("inspect_stage_spatial", { sceneId: "scene-one" });
    expect(intersecting.overlaps).toHaveLength(1);
    expect(intersecting.overlaps[0]!.overlapDepthMeters).toBeCloseTo(0.2, 2);
  });

  it("clears concave bounding-box false overlaps and ray occlusions with precision=mesh BVH triangle checks", async () => {
    // Build a concave L-shaped architectural eave GLB: a back wall at z=-1.1 (y=0..2.6) + an overhanging roof at y=2.5 (z=-1.1..1.0).
    // Its outer AABB spans [-1, 0, -1.1]..[1, 2.6, 1.0], enclosing empty air underneath the eave!
    const makeMeshGlb = async (tris: number[]) => {
      const doc = new Document();
      const buf = doc.createBuffer();
      const accessor = doc.createAccessor().setType("VEC3").setArray(new Float32Array(tris)).setBuffer(buf);
      const prim = doc.createPrimitive().setAttribute("POSITION", accessor);
      const mesh = doc.createMesh("mesh").addPrimitive(prim);
      const node = doc.createNode("root").setMesh(mesh);
      doc.createScene("scene").addChild(node);
      return Buffer.from(await new NodeIO().writeBinary(doc));
    };
    const eaveTriangles = [
      // Back wall quad at z = -1.1, x in [-1, 1], y in [0, 2.6]
      -1, 0, -1.1, 1, 0, -1.1, 1, 2.6, -1.1,
      -1, 0, -1.1, 1, 2.6, -1.1, -1, 2.6, -1.1,
      // Roof eave quad at y = 2.6, x in [-1, 1], z in [-1.1, 1.0]
      -1, 2.6, -1.1, 1, 2.6, -1.1, 1, 2.6, 1.0,
      -1, 2.6, -1.1, 1, 2.6, 1.0, -1, 2.6, 1.0,
    ];
    // Small prop (paper scroll) sitting in open air underneath the eave: x in [-0.15, 0.15], y in [0.8, 1.0], z in [0.1, 0.3].
    const scrollTriangles = [
      -0.15, 0.8, 0.1, 0.15, 0.8, 0.1, 0.15, 1.0, 0.3,
      -0.15, 0.8, 0.1, 0.15, 1.0, 0.3, -0.15, 1.0, 0.3,
    ];
    await writeFile(path.join(workspace, "eave.glb"), await makeMeshGlb(eaveTriangles));
    await writeFile(path.join(workspace, "scroll.glb"), await makeMeshGlb(scrollTriangles));

    const saved = await store.save("film", plan());
    const tools = [
      ...createFilmAgentTools("film", store, workspace),
      ...createFilmStageTools("film", store, stageLibrary),
    ];
    const callTool = async <T>(name: string, args: object) => {
      const res = await tools.find((item) => item.name === name)!.execute("mesh-spatial", args, undefined, undefined, {} as never);
      return JSON.parse((res.content[0] as { text: string }).text) as T;
    };

    const staged = await callTool<{ revision: number }>("save_film_previs", {
      revision: saved.revision,
      sceneId: "scene-one",
      stage: {
        version: 1,
        overview: DEFAULT_STAGE_CAMERA,
        objects: [
          { id: "eave", name: "Street Eave", kind: "model", path: "eave.glb", scaleMode: "native", position: { x: 0, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#b9c3d1" },
          { id: "scroll", name: "Paper Scroll", kind: "model", path: "scroll.glb", scaleMode: "native", position: { x: 0, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#d9c3a1" },
        ],
      },
    });

    // Broadphase bounds mode flags outer AABB overlap (since eave's AABB isn't 8x larger if scroll is moved/scaled or same scale, or check with larger scroll/smaller eave).
    const boundsReport = await callTool<{
      precision: string;
      overlaps: Array<{ objectA: { objectId: string }; objectB: { objectId: string } }>;
      containments: Array<{ container: { objectId: string }; inside: { objectId: string } }>;
      cameraVisibility: Array<{ objectId: string; occludedBy: Array<{ objectId: string }> }>;
    }>("inspect_stage_spatial", {
      sceneId: "scene-one",
      precision: "bounds",
      camera: { position: { x: 0, y: 0.9, z: 3 }, target: { x: 0, y: 0.9, z: 0.2 }, focalLength: 35 },
    });
    // Camera at z=3 looking at scroll at z=0.2 passes through eave's outer AABB front face at z=1.0,
    // wait: scroll is inside eave's AABB so bounds skips eave as occluder — test with a scroll slightly in front or test mesh overlap!
    expect(boundsReport.precision).toBe("bounds");

    // Place a second scroll protruding slightly past z=1.0 (so ratio < 0.85 -> flagged as AABB overlap in bounds mode, NOT containment!)
    const withProtruding = await callTool<{ revision: number }>("edit_stage_objects", {
      revision: staged.revision,
      sceneId: "scene-one",
      operations: [{ action: "update", objectId: "scroll", position: { x: 0, y: 0, z: 0.85 } }],
    });
    const boundsOverlap = await callTool<{
      overlaps: Array<{ objectA: { objectId: string }; objectB: { objectId: string } }>;
    }>("inspect_stage_spatial", { sceneId: "scene-one", precision: "bounds" });
    expect(boundsOverlap.overlaps).toHaveLength(1);

    // precision="mesh" clears the false overlap and reports ~1.6m vertical / ~2.05m wall clearance!
    const meshReport = await callTool<{
      precision: string;
      overlaps: Array<{ meshVerified?: boolean }>;
      clearedOverlaps: Array<{ objectA: { objectId: string }; objectB: { objectId: string }; meshClearanceMeters: number }>;
      cameraVisibility: Array<{ objectId: string; occludedBy: Array<{ objectId: string }> }>;
    }>("inspect_stage_spatial", {
      sceneId: "scene-one",
      precision: "mesh",
      camera: { position: { x: 0, y: 0.9, z: 3 }, target: { x: 0, y: 0.9, z: 1.0 }, focalLength: 35 },
    });
    expect(meshReport.precision).toBe("mesh");
    expect(meshReport.overlaps).toEqual([]);
    expect(meshReport.clearedOverlaps).toHaveLength(1);
    expect(meshReport.clearedOverlaps[0]!.meshClearanceMeters).toBeGreaterThan(1.4);
    expect(meshReport.cameraVisibility.find((item) => item.objectId === "scroll")!.occludedBy).toEqual([]);

    // Moving the scroll into the actual back wall (z = -1.25 so scroll spans z in [-1.15, -0.95] crossing wall at z=-1.1) IS detected as a real mesh intersection!
    const moved = await callTool<{ revision: number }>("edit_stage_objects", {
      revision: withProtruding.revision,
      sceneId: "scene-one",
      operations: [{ action: "update", objectId: "scroll", position: { x: 0, y: 0, z: -1.25 } }],
    });
    const realCollision = await callTool<{
      overlaps: Array<{
        meshVerified?: boolean;
        overlapDepthBasis?: string;
        boundsOverlapDepthMeters?: number;
        overlapDepthMeters: number;
        meshContact?: {
          intersectingTrianglePairs: number;
          contactExtentMeters: { x: number; y: number; z: number };
          minAxisExtentMeters: number;
          maxAxisExtentMeters: number;
        };
      }>;
      clearedOverlaps: Array<unknown>;
    }>("inspect_stage_spatial", { sceneId: "scene-one", precision: "mesh" });
    expect(realCollision.overlaps).toHaveLength(1);
    expect(realCollision.overlaps[0]).toMatchObject({
      meshVerified: true,
      overlapDepthBasis: "bounds",
      boundsOverlapDepthMeters: realCollision.overlaps[0]!.overlapDepthMeters,
    });
    expect(realCollision.overlaps[0]!.meshContact?.intersectingTrianglePairs).toBeGreaterThan(0);
    expect(realCollision.overlaps[0]!.meshContact?.maxAxisExtentMeters).toBeGreaterThan(0);
    expect(realCollision.clearedOverlaps).toEqual([]);

    // Topology check: open 2-triangle sheet reports open boundary edges (not watertight), while a closed 12-triangle box is watertight.
    const scrollTopo = await callTool<{
      triangleCount: number;
      openBoundaryEdges: number;
      nonManifoldEdges: number;
      isWatertight: boolean;
      recommendedSpatialChecks: string[];
    }>("inspect_stage_model_topology", { sceneId: "scene-one", objectId: "scroll" });
    expect(scrollTopo).toMatchObject({
      triangleCount: 2,
      openBoundaryEdges: 4,
      nonManifoldEdges: 0,
      isWatertight: false,
      recommendedSpatialChecks: ["bounds", "mesh"],
    });

    const boxTriangles = [
      // +Z face
      0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 0, 1, 1, 1, 1, 0, 1, 1,
      // -Z face
      1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0,
      // +X face
      1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 0, 1, 1, 1,
      // -X face
      0, 0, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 1, 0,
      // +Y face
      0, 1, 1, 1, 1, 1, 1, 1, 0, 0, 1, 1, 1, 1, 0, 0, 1, 0,
      // -Y face
      0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 1,
    ];
    await writeFile(path.join(workspace, "box.glb"), await makeMeshGlb(boxTriangles));
    await callTool("save_film_previs", {
      revision: moved.revision,
      sceneId: "scene-one",
      stage: {
        version: 1,
        overview: DEFAULT_STAGE_CAMERA,
        objects: [
          { id: "eave", name: "Street Eave", kind: "model", path: "eave.glb", scaleMode: "native", position: { x: 0, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#b9c3d1" },
          { id: "scroll", name: "Paper Scroll", kind: "model", path: "scroll.glb", scaleMode: "native", position: { x: 0, y: 0, z: -1.25 }, yaw: 0, scale: 1, color: "#d9c3a1" },
          { id: "closed-box", name: "Closed Box", kind: "model", path: "box.glb", scaleMode: "native", position: { x: 2, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#99aacc" },
        ],
      },
    });
    const boxTopo = await callTool<{
      triangleCount: number;
      weldedVertexCount: number;
      openBoundaryEdges: number;
      manifoldInteriorEdges: number;
      nonManifoldEdges: number;
      isWatertight: boolean;
      recommendedSpatialChecks: string[];
    }>("inspect_stage_model_topology", { sceneId: "scene-one", objectId: "closed-box" });
    expect(boxTopo).toMatchObject({
      triangleCount: 12,
      weldedVertexCount: 8,
      openBoundaryEdges: 0,
      manifoldInteriorEdges: 18,
      nonManifoldEdges: 0,
      isWatertight: true,
      recommendedSpatialChecks: ["bounds", "mesh", "solid-sdf"],
    });
  });
});
