// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ModelRef, VideoModel, WorkspaceFile } from "../src/shared/contracts.js";
import type { FilmDeleteCandidateRequest, FilmDocument, FilmGenerateRequest, FilmShot } from "../src/shared/film.js";
import { DEFAULT_STAGE_CAMERA, type StageCameraPose } from "../src/shared/film-stage.js";
import type { FilmStoryboardDraft, FilmStoryboardRequest } from "../src/shared/film-storyboard.js";
import type { FilmStageTemplateInput, PlaceLibraryModelInput, PlaceLibraryModelResult } from "../src/shared/film-stage-operation.js";
import { FilmWorkspace } from "../src/renderer/film-workspace.js";
import { assembleStageTemplate, stageTemplateModelIds, stageTemplates } from "../src/renderer/film-stage-templates.js";
import { t } from "../src/renderer/i18n.js";
import type { ModelPreview } from "../src/renderer/model-preview.js";

vi.mock("../src/renderer/film-stage-library-catalog.js", () => ({
  STAGE_LIBRARY_CATEGORIES: ["architecture", "furniture", "props", "nature", "transport", "people"],
  bundledStageAssets: [{ id: "rehearsal-chair", name: { en: "Rehearsal chair", zh: "排练椅" }, category: "furniture", keywords: ["seat"],
    creator: "Fixture Studio", license: "MIT", modelUrl: "/assets/rehearsal-chair.glb", thumbnailUrl: "/assets/rehearsal-chair.webp", stageScale: 0.8 },
  ...[{ id: "master-architecture-2897", en: "Classroom set", zh: "现代教室布景" }, { id: "master-architecture-2895", en: "Ward set", zh: "现代病房布景" }]
    .map(({ id, en, zh }) => ({ id, name: { en, zh }, category: "architecture", creator: "Fixture Studio", license: "MIT", modelUrl: `/assets/${id}.glb` }))],
  stageLibraryNotices: [{ name: "LICENSE.fixture.txt", url: "/assets/LICENSE.fixture.txt" }],
}));

vi.mock("../src/renderer/model-preview.js", () => ({
  ModelPreview: ({ capture }: Parameters<typeof ModelPreview>[0]) => capture ? <button
    disabled={capture.disabled}
    onClick={() => capture.onCapture({
      isConnected: true,
      modelIsVisible: true,
      toBlob: async () => new Blob(["captured frame"], { type: "image/png" }),
    })}
  >{capture.label}</button> : null,
}));

const stageView = vi.hoisted(() => ({ setObjects: vi.fn(), setView: vi.fn(), getPose: vi.fn<() => StageCameraPose>(), capture: vi.fn(), encodeClip: vi.fn(), dispose: vi.fn() }));
vi.mock("../src/renderer/film-stage-webgl.js", () => ({ createFilmStageView: () => stageView }));

function shot(id: string, selected: boolean): FilmShot {
  return {
    id, sceneId: "scene", title: id, prompt: "A static wide shot", durationSeconds: 5,
    candidates: [{ id: id + "-clip", kind: "video", name: id + ".mp4", path: "assets/" + id + ".mp4", createdAt: "2026-12-02" }],
    ...(selected ? { selectedVideoId: id + "-clip" } : {}),
  };
}

let host: HTMLDivElement;
let previsHost: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let saved: FilmDocument;
let generation: FilmGenerateRequest | undefined;
let deletedCandidate: FilmDeleteCandidateRequest | undefined;
let exportedRevision: number | undefined;
let subtitlesRevision: number | undefined;
let resumed: { revision: number; jobId: string } | undefined;
let analyzedVideo: { revision: number; path: string } | undefined;
let storyboardRequested: FilmStoryboardRequest | undefined;
let templateRequested: FilmStageTemplateInput | undefined;
let placementRequested: PlaceLibraryModelInput | undefined;
let videoModels: VideoModel[];
let projectFiles: WorkspaceFile[];
let uploadedPrevis: File | undefined;
let uploadedStageModels: Map<string, File>;
let unavailableAssets: Set<string>;
const openPrevis = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  previsHost = document.createElement("div");
  document.body.append(host, previsHost);
  root = createRoot(host);
  saved = {
    version: 1, revision: 1, script: "Opening script",
    scenes: [{ id: "scene", title: "Scene", summary: "" }],
    shots: [shot("First", true), shot("Second", false)],
  };
  generation = undefined;
  deletedCandidate = undefined;
  exportedRevision = undefined;
  subtitlesRevision = undefined;
  resumed = undefined;
  analyzedVideo = undefined;
  storyboardRequested = undefined;
  templateRequested = undefined;
  placementRequested = undefined;
  videoModels = [];
  projectFiles = [];
  uploadedPrevis = undefined;
  uploadedStageModels = new Map();
  unavailableAssets = new Set(["assets/missing.glb"]);
  openPrevis.mockClear();
  stageView.setObjects.mockClear();
  stageView.setView.mockClear();
  stageView.getPose.mockReset().mockReturnValue(DEFAULT_STAGE_CAMERA);
  stageView.capture.mockReset().mockResolvedValue(new Blob(["staged frame"], { type: "image/png" }));
  stageView.encodeClip.mockReset().mockResolvedValue(new Blob(["staged clip"], { type: "video/mp4" }));
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl = typeof input === "string" || input instanceof URL ? String(input) : input.url;
    const url = new URL(rawUrl, "http://localhost");
    const path = url.pathname.replace(/^\/api/, "");
    if (path === "/projects/project/film") {
      if (init?.method === "PUT") {
        const draft = JSON.parse(String(init.body)) as FilmDocument;
        if (draft.revision !== saved.revision) return Response.json({ error: "Revision changed" }, { status: 409 });
        saved = { ...draft, revision: draft.revision + 1 };
      }
      return Response.json(saved);
    }
    if (path === "/projects/project/film/export") {
      exportedRevision = JSON.parse(String(init?.body)).revision;
      return Response.json({ path: "assets/film.mp4", name: "film.mp4" });
    }
    if (path === "/projects/project/film/stage-template") {
      const body = JSON.parse(String(init?.body)) as FilmStageTemplateInput;
      templateRequested = body;
      if (body.revision !== saved.revision) return Response.json({ error: "Revision changed" }, { status: 409 });
      const template = stageTemplates.find(({ id }) => id === body.templateId)!;
      const paths = new Map(stageTemplateModelIds(template).map((id) => {
        const assetPath = `assets/stage-${id}-fixture.glb`;
        projectFiles.push({ path: assetPath, size: 12, mediaType: "model" });
        return [id, assetPath];
      }));
      const stage = assembleStageTemplate(template, paths, body.locale ?? "en");
      const sceneId = body.mode === "new" ? `template-scene-${saved.scenes.length}` : body.sceneId!;
      const shotId = body.shotId ?? `template-shot-${saved.shots.length}`;
      if (body.mode === "merge") stage.objects = [...(saved.scenes.find((scene) => scene.id === sceneId)?.stage?.objects ?? []), ...stage.objects];
      saved = { ...saved, revision: saved.revision + 1,
        scenes: body.mode === "new" ? [...saved.scenes, { id: sceneId, title: template.title[body.locale ?? "en"], summary: "", stage }]
          : saved.scenes.map((scene) => scene.id === sceneId ? { ...scene, stage } : scene),
        shots: body.shotId ? saved.shots : [...saved.shots, { ...shot(shotId, false), sceneId, title: body.shotTitle ?? shotId, candidates: [] }],
      };
      return Response.json({ document: saved, sceneId, shotId });
    }
    if (path === "/projects/project/film/stage-model") {
      const body = JSON.parse(String(init?.body)) as PlaceLibraryModelInput;
      placementRequested = body;
      if (body.revision !== saved.revision) return Response.json({ error: "Revision changed" }, { status: 409 });
      const assetPath = `assets/stage-${body.assetId}-0123456789abcdef.glb`;
      const reusedAsset = projectFiles.some((file) => file.path === assetPath);
      if (!reusedAsset) projectFiles.push({ path: assetPath, size: 12, mediaType: "model" });
      const object = { id: `placed-${saved.revision}`, kind: "model" as const, path: assetPath,
        name: body.name!, position: body.position!, yaw: body.yaw!, scale: 0.8, color: "#b9c3d1" };
      saved = { ...saved, revision: saved.revision + 1,
        scenes: saved.scenes.map((scene) => scene.id === body.sceneId
          ? { ...scene, stage: { ...scene.stage, version: 1, objects: [...(scene.stage?.objects ?? []), object] } } : scene) };
      return Response.json({ document: saved, sceneId: body.sceneId, object, reusedAsset } satisfies PlaceLibraryModelResult);
    }
    if (path === "/projects/project/film/storyboard-draft") {
      const body = JSON.parse(String(init?.body)) as FilmStoryboardRequest;
      storyboardRequested = body;
      return Response.json({
        revision: body.revision, model: { id: "demo", provider: "fixture", name: "Fixture model", providerName: "Tests" },
        direction: { brief: "Begin with a moving tram.", continuity: ["Westbound"], questions: ["Is the station open?"] },
        scenes: [{ id: "team-scene", title: "Team scene", summary: "Exterior station" }],
        shots: [{ id: "team-shot", sceneId: "team-scene", title: "Team shot", prompt: "Wide tram pan", durationSeconds: 3, candidates: [] }],
        review: { summary: "Review the direction of the sunlight.", findings: [{ shotNumber: 1, severity: "suggestion", issue: "The lighting is undefined.", recommendation: "Match the previous scene." }] },
      } satisfies FilmStoryboardDraft);
    }
    if (path === "/projects/project/film/export-subtitles") {
      subtitlesRevision = JSON.parse(String(init?.body)).revision;
      return Response.json({ name: "film.srt", text: "1\n00:00:00,000 --> 00:00:01,000\nHello\n" });
    }
    if (path === "/projects/project/film/analyze-video") {
      analyzedVideo = JSON.parse(String(init?.body));
      saved = {
        ...saved, revision: saved.revision + 1,
        scenes: [...saved.scenes, { id: "reference", title: "Reference", summary: "" }],
        shots: [...saved.shots, { ...shot("Reference clip", true), sceneId: "reference", trimStartSeconds: 1, trimEndSeconds: 2 }],
      };
      return Response.json(saved);
    }
    if (path === "/projects/project/film/attach") {
      const request = JSON.parse(String(init?.body));
      if (request.revision !== saved.revision) return Response.json({ error: "Revision changed" }, { status: 409 });
      saved.revision++;
      const kind = /\.(mp4|webm)$/.test(request.path) ? "video" : "image";
      saved.shots.find(({ id }) => id === request.shotId)!.candidates.push({
        id: kind === "image" ? "framing-still" : "framing-clip", kind, path: request.path,
        name: request.path.split("/").at(-1), createdAt: "2026-12-02",
      });
      return Response.json(saved);
    }
    if (path === "/projects/project/film/delete-candidate" && init?.method === "POST") {
      const input = JSON.parse(String(init.body)) as FilmDeleteCandidateRequest;
      deletedCandidate = input;
      if (input.revision !== saved.revision) return Response.json({ error: "Revision changed" }, { status: 409 });
      saved = { ...saved, revision: saved.revision + 1, shots: saved.shots.map((item) => item.id !== input.shotId ? item : {
        ...item,
        candidates: item.candidates.filter(({ id }) => id !== input.candidateId),
        ...(item.selectedVideoId === input.candidateId ? { selectedVideoId: undefined, trimStartSeconds: undefined, trimEndSeconds: undefined } : {}),
      }) };
      return Response.json(saved);
    }
    if (path === "/projects/project/film/resume") {
      resumed = JSON.parse(String(init?.body));
      saved = { ...saved, revision: saved.revision + 1, jobs: saved.jobs?.map((job) => (
        job.id === resumed?.jobId ? { ...job, status: "succeeded" } : job
      )) };
      return Response.json(saved);
    }
    if (path === "/projects/project/film/generate") {
      generation = JSON.parse(String(init?.body)) as FilmGenerateRequest;
      const { shotId, kind } = generation;
      saved = {
        ...saved,
        revision: saved.revision + 1,
        shots: saved.shots.map((item) => item.id === shotId ? {
          ...item,
          candidates: [...item.candidates, {
            id: "new-clip", kind, path: "assets/new.mp4", name: "new.mp4", createdAt: "2026-12-02",
          }],
        } : item),
      };
      return Response.json(saved);
    }
    if (path === "/projects/project/files") return Response.json(projectFiles);
    if (path.startsWith("/assets/master-architecture-")) return new Response(new Blob([path]));
    if (path === "/projects/project/files/raw") {
      const assetPath = url.searchParams.get("path") ?? "";
      return unavailableAssets.has(assetPath) ? Response.json({ error: "Missing asset" }, { status: 404 })
        : new Response(uploadedStageModels.get(assetPath) ?? new Blob(["mock"]));
    }
    if (path === "/projects/project/media") {
      if (url.searchParams.get("mediaType") === "model/gltf-binary") {
        const model = init?.body as File;
        const assetPath = `assets/${model.name}`;
        uploadedStageModels.set(assetPath, model);
        projectFiles.push({ path: assetPath, size: model.size, mediaType: "model" });
        return Response.json({ path: assetPath });
      }
      uploadedPrevis = init?.body as File;
      return Response.json({ path: `assets/${uploadedPrevis.name}` });
    }
    if (path === "/video-models/catalog") return Response.json({ models: videoModels, providers: [], defaultModel: videoModels[0] });
    return Response.json({ models: [], providers: [] });
  }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  previsHost.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function button(label: string, within: ParentNode = host): HTMLButtonElement {
  const match = [...within.querySelectorAll("button")].find((item) => item.textContent === label || item.getAttribute("aria-label") === label);
  if (!match) throw new Error("Missing button " + label);
  return match;
}

async function click(label: string, within?: ParentNode) {
  await act(async () => button(label, within).click());
}

async function open(revision: number, projectVideoModel?: ModelRef) {
  await act(async () => root.render(<FilmWorkspace projectId="project" projectVideoModel={projectVideoModel} workspaceRevision={revision} />));
}

async function renderWithPrevis(visible: boolean, props?: Partial<NonNullable<ComponentProps<typeof FilmWorkspace>["previs"]>>) {
  await act(async () => root.render(<FilmWorkspace projectId="project" workspaceRevision={1}
    previs={{ target: previsHost, visible, assetsRevision: 1, open: openPrevis, ...props }} />));
}

function field<Element extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(label: string, within: ParentNode = host): Element {
  const match = [...within.querySelectorAll("label")].find((item) => item.textContent === label);
  if (!match?.control) throw new Error("Missing field " + label);
  return match.control as Element;
}

async function choose(label: string, value: string, within?: ParentNode) {
  await act(async () => {
    const input = field<HTMLSelectElement>(label, within);
    input.value = value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function inspectShot(count: number, title: string) {
  return click(t("filmWorkspace.timelineShot", { count, title }), host.querySelector(".film-strip")!);
}

async function expandFilmDetails(label: string) {
  const summary = [...host.querySelectorAll("summary")].find((item) => item.textContent === label);
  const details = summary?.parentElement as HTMLDetailsElement;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
}

it("opens the full screenplay, saves edits and returns to the same inline draft", async () => {
  const script = Array.from({ length: 36 }, (_, index) =>
    `第 ${index + 1} 场　外景·老街——夜\n青石板泛着雨光。\n阿岚：「等一下，你听到了吗？」`).join("\n\n");
  saved = { ...saved, script };
  await open(1);
  const inline = field<HTMLTextAreaElement>(t("filmWorkspace.script"));
  expect(inline.value).toBe(script);

  const expand = button(t("filmWorkspace.expandScript"));
  expand.focus();
  await click(t("filmWorkspace.expandScript"));
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)?.textContent).toBe(t("filmWorkspace.script"));
  const editor = dialog.querySelector("textarea")!;
  expect(editor.getAttribute("aria-label")).toBe(t("filmWorkspace.script"));
  expect(editor.value).toBe(script);
  expect(button(t("filmWorkspace.save"), dialog).disabled).toBe(true);

  const edited = `${script}\n\n画面切黑。`;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(editor, edited);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(button(t("filmWorkspace.save"), dialog).disabled).toBe(false);
  await click(t("filmWorkspace.save"), dialog);
  expect(saved.script).toBe(edited);

  await act(async () => {
    editor.scrollTop = 240;
    editor.dispatchEvent(new Event("scroll"));
  });
  await act(async () => editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.body.contains(dialog)).toBe(false);
  expect(field<HTMLTextAreaElement>(t("filmWorkspace.script")).value).toBe(edited);
  expect(document.activeElement).toBe(expand);

  await click(t("filmWorkspace.expandScript"));
  const reopened = document.body.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!;
  expect(reopened.value).toBe(edited);
  expect(reopened.scrollTop).toBe(240);
});

it("shows the storyboard team's draft and review before adding editable shots alongside the approved cut", async () => {
  saved.shots[0] = { ...saved.shots[0]!, trimStartSeconds: 1, trimEndSeconds: 2 };
  const original = structuredClone(saved);
  await open(1);
  const panel = host.querySelector<HTMLDetailsElement>(".film-storyboard-panel")!;
  await act(async () => { panel.open = true; });
  await click(t("filmWorkspace.storyboardDraftButton"), panel);
  expect(storyboardRequested).toEqual({ revision: 1 });
  expect(panel.textContent).toContain("Is the station open?");
  expect(panel.textContent).toContain("Match the previous scene.");
  expect(panel.textContent).toContain("Wide tram pan");
  expect(saved).toEqual(original);
  await click(t("filmWorkspace.storyboardAppend"), panel);
  expect(saved.scenes).toEqual([...original.scenes, expect.objectContaining({ id: "team-scene" })]);
  expect(saved.shots).toEqual([...original.shots, expect.objectContaining({ id: "team-shot", candidates: [] })]);
  expect(field(t("filmWorkspace.shotName")).value).toBe("Team shot");
  expect(field(t("filmWorkspace.shotPrompt")).value).toBe("Wide tram pan");
});

it("keeps a stale storyboard draft from overwriting the newer project", async () => {
  await open(1);
  const panel = host.querySelector<HTMLDetailsElement>(".film-storyboard-panel")!;
  await act(async () => { panel.open = true; });
  await click(t("filmWorkspace.storyboardDraftButton"), panel);
  expect(button(t("filmWorkspace.storyboardAppend"), panel).disabled).toBe(false);
  saved = { ...saved, script: "The updated script", revision: saved.revision + 1 };
  await open(2);
  expect(button(t("filmWorkspace.storyboardAppend"), panel).disabled).toBe(true);
  expect(panel.textContent).toContain(t("filmWorkspace.storyboardStale"));
  expect(saved.shots).toHaveLength(2);
});

it("selects filmed versions, reorders shots, and saves the cut before exporting", async () => {
  saved.scenes.push({ id: "other", title: "Another scene", summary: "" });
  saved.shots[1] = { ...saved.shots[1], sceneId: "other", prompt: "A close-up", trimStartSeconds: 1 };
  await open(1);
  expect(button(t("filmWorkspace.export")).disabled).toBe(true);
  await inspectShot(2, "Second");
  const inspector = host.querySelector(".film-shot-inspector")!;
  expect(field(t("filmWorkspace.shotPrompt"), inspector).value).toBe("A close-up");
  expect(field(t("filmWorkspace.scene"), inspector).value).toBe("other");
  await click(t("filmWorkspace.select"), inspector);
  expect(field(t("filmWorkspace.originalSound"), inspector).value).toBe("1");
  await click(t("filmWorkspace.moveEarlier"), inspector);
  await click(t("filmWorkspace.export"));
  expect(saved.shots.map(({ id }) => id)).toEqual(["Second", "First"]);
  expect(saved.shots[0].selectedVideoId).toBe("Second-clip");
  expect(exportedRevision).toBe(saved.revision);
  expect(button(t("filmWorkspace.download")).disabled).toBe(false);
});

it("saves the current draft before removing a confirmed candidate and keeps it in project assets", async () => {
  const first = saved.shots[0]!;
  first.trimStartSeconds = 1;
  first.trimEndSeconds = 2;
  first.candidates.push(shot("Alternate", false).candidates[0]!);
  projectFiles = [{ path: "assets/First.mp4", mediaType: "video", size: 4 }];
  const confirmed = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  await open(1);
  const controls = () => [...host.querySelectorAll(".film-candidates li")].find((row) => row.textContent?.includes("First.mp4"))!;
  await click(t("filmWorkspace.removeCandidate"), controls());
  expect(deletedCandidate).toBeUndefined();

  const script = field<HTMLTextAreaElement>(t("filmWorkspace.script"));
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(script, "Updated screenplay draft");
    script.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(t("filmWorkspace.removeCandidate"), controls());
  expect(confirmed).toHaveBeenLastCalledWith(t("filmWorkspace.removeCandidateConfirm", { name: "First.mp4" }));
  expect(deletedCandidate).toEqual({ revision: 2, shotId: "First", candidateId: "First-clip" });
  expect(saved.script).toBe("Updated screenplay draft");
  expect(saved.shots[0]).toMatchObject({ candidates: [{ id: "Alternate-clip" }], selectedVideoId: undefined, trimStartSeconds: undefined, trimEndSeconds: undefined });
  expect(saved.shots[1]).toEqual(shot("Second", false));
  expect(controls()).toBeUndefined();

  await expandFilmDetails(t("filmWorkspace.projectAssets"));
  const picker = host.querySelector<HTMLSelectElement>(".film-attach select")!;
  expect([...picker.options].map(({ value }) => value)).toContain("assets/First.mp4");
});

it("adds detected shots from a selected project video and opens the result for editing", async () => {
  projectFiles = [
    { path: "assets/reference.mp4", mediaType: "video", size: 4 },
    { path: "assets/still.png", mediaType: "image", size: 4 },
  ];
  await open(1);
  const summary = [...host.querySelectorAll("summary")].find((element) => element.textContent === t("filmWorkspace.importReferenceVideo"))!;
  const picker = summary.parentElement as HTMLDetailsElement;
  await act(async () => {
    picker.open = true;
    picker.dispatchEvent(new Event("toggle"));
  });
  const input = picker.querySelector("select")!;
  expect([...input.options].map((option) => option.value)).toEqual(["", "assets/reference.mp4"]);
  await act(async () => {
    input.value = "assets/reference.mp4";
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click(t("filmWorkspace.detectShots"), picker);
  expect(analyzedVideo).toEqual({ revision: 1, path: "assets/reference.mp4" });
  expect(field(t("filmWorkspace.shotName")).value).toBe("Reference clip");
  expect(field(t("filmWorkspace.trimStart")).value).toBe("1");
});

it.each([false, true])("plays next trimmed segment (shared video: %s)", async (shareSource) => {
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  saved.shots = [{ ...shot("First", true), trimStartSeconds: 1, trimEndSeconds: 3 }, shot("Second", true)];
  const path = saved.shots[0]!.candidates[0]!.path;
  if (shareSource) saved.shots[1]!.candidates[0]!.path = path;
  await open(1);
  await click(t("filmWorkspace.preview"));
  const video = host.querySelector<HTMLVideoElement>(".film-cut-preview video")!;
  expect(video.getAttribute("aria-label")).toBe("First");
  Object.defineProperty(video, "duration", { value: 10 });
  await act(async () => video.dispatchEvent(new Event("loadedmetadata")));
  expect(video.currentTime).toBe(1);
  await act(async () => video.dispatchEvent(new Event("seeked")));
  expect(play).toHaveBeenCalledTimes(1);
  const assetRequests = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes(`path=${encodeURIComponent(path)}`)).length;
  const previousRequests = assetRequests();
  await act(async () => {
    video.currentTime = 3;
    video.dispatchEvent(new Event("timeupdate"));
  });
  const next = host.querySelector<HTMLVideoElement>(".film-cut-preview video");
  expect(next?.getAttribute("aria-label")).toBe("Second");
  expect(assetRequests()).toBe(previousRequests);
});

it("preserves the approved version when generating and lets the editor approve the new one", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  saved.shots[0] = { ...saved.shots[0]!, trimStartSeconds: 18, trimEndSeconds: 21 };
  await open(1);
  await choose(t("filmWorkspace.mediaKind"), "video");
  await click(t("filmWorkspace.generate"));
  expect(confirm).toHaveBeenLastCalledWith(t("filmWorkspace.confirmVideo", { count: 1, title: "First" }));
  expect(generation).toBeUndefined();
  await click(t("filmWorkspace.generate"));
  expect(generation).toMatchObject({ shotId: "First", kind: "video", revision: 1 });
  expect(saved.shots[0].selectedVideoId).toBe("First-clip");
  expect(saved.shots[0]).toMatchObject({ trimStartSeconds: 18, trimEndSeconds: 21 });
  const rows = [...host.querySelectorAll(".film-candidates li")];
  const next = rows.find((row) => row.textContent?.includes("new.mp4"));
  if (!next) throw new Error("Missing generated candidate");
  await click(t("filmWorkspace.select"), next);
  await click(t("filmWorkspace.save"));
  expect(saved.shots[0].selectedVideoId).toBe("new-clip");
  expect(saved.shots[0].trimStartSeconds).toBeUndefined();
  expect(saved.shots[0].trimEndSeconds).toBeUndefined();
});

it("resumes an interrupted provider task via its existing job", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  saved.jobs = [{
    id: "original-job", shotId: "First", kind: "video", prompt: "A static wide shot", status: "interrupted",
    startedAt: "2026-12-02",
    videoRecoveryInput: { projectId: "project", request: { prompt: "A static wide shot", model: { provider: "provider", id: "model" } } },
  }];
  await open(1);
  await click(t("filmWorkspace.resume"));
  expect(resumed).toEqual({ revision: 1, jobId: "original-job" });
  expect(generation).toBeUndefined();
  expect(confirm).not.toHaveBeenCalled();
  expect(saved.jobs[0].status).toBe("succeeded");
});

it("keeps ordered reference drafts with their shot and sends only advertised video options", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const projectModel = { id: "project-model", provider: "provider" };
  videoModels = [{
    id: "global-model", provider: "provider", providerName: "Provider", name: "Global default", maxImageReferences: 0,
    aspectRatios: ["1:1"], durations: [10], resolutions: ["720p"],
  }, {
    ...projectModel, providerName: "Provider", name: "Project model", maxImageReferences: 3,
    referenceModes: ["frame", "reference"], aspectRatios: ["16:9", "9:16"], frameAspectRatios: ["16:9"],
    durations: [5, 10], resolutions: ["720p", "1080p"], supportsGenerateAudio: true,
  }];
  saved.shots[0].candidates.push(
    { id: "first-frame", kind: "image", path: "assets/start.png", name: "start.png", createdAt: "2026-12-02" },
    { id: "last-frame", kind: "image", path: "assets/end.png", name: "end.png", createdAt: "2026-12-02" },
  );
  saved.shots[0].selectedImageId = "first-frame";
  await open(1, projectModel);
  await choose(t("filmWorkspace.mediaKind"), "video");
  expect([...field<HTMLSelectElement>(t("assetCanvas.videoAspect")).options].map(({ value }) => value)).toEqual(["16:9"]);
  await choose(t("filmWorkspace.addReference"), "last-frame");
  await click(t("filmWorkspace.moveEarlier"), host.querySelectorAll(".film-references li")[1]);
  await choose(t("assetCanvas.referenceMode"), "reference");
  await choose(t("assetCanvas.videoAspect"), "9:16");
  await choose(t("assetCanvas.videoResolution"), "1080p");
  await choose(t("filmWorkspace.generateClipAudio"), "false");
  await inspectShot(2, "Second");
  await inspectShot(1, "First");
  await click(t("filmWorkspace.generate"));
  expect(generation).toMatchObject({
    shotId: "First", kind: "video", referenceCandidateIds: ["last-frame", "first-frame"],
    referenceMode: "reference", aspectRatio: "9:16", resolution: "1080p", generateAudio: false,
  });
});

it("exports SRT from the saved cut after a subtitle is added", async () => {
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toBe("film.srt");
  });
  saved.shots[1].selectedVideoId = "Second-clip";
  await open(1);
  expect(button(t("filmWorkspace.exportSubtitles")).disabled).toBe(true);
  const subtitle = field<HTMLTextAreaElement>(t("filmWorkspace.subtitle"));
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(subtitle, "Hello");
    subtitle.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(t("filmWorkspace.exportSubtitles"));
  expect(saved.shots[0].subtitle).toBe("Hello");
  expect(subtitlesRevision).toBe(saved.revision);
  expect(download).toHaveBeenCalledOnce();
});

it("captures a project model and attaches the PNG to the timeline shot", async () => {
  projectFiles = [{ path: "assets/stage.glb", size: 12, mediaType: "model" }];
  await open(1);
  await inspectShot(2, "Second");
  const summary = [...host.querySelectorAll("summary")].find((item) => item.textContent === t("filmWorkspace.previs"));
  const details = summary?.parentElement as HTMLDetailsElement;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
  await choose(t("filmWorkspace.previsModel"), "assets/stage.glb");
  await click(t("filmWorkspace.capturePrevis"));
  expect(uploadedPrevis?.name).toBe("shot-2-previs.png");
  expect(await uploadedPrevis?.text()).toBe("captured frame");
  expect(saved.shots[0].candidates).toHaveLength(1);
  expect(saved.shots[1].candidates).toContainEqual(expect.objectContaining({ kind: "image", path: "assets/shot-2-previs.png" }));
});

it("uses the Film selection and unsaved draft on the previs board, then saves blocking and a shot-specific frame", async () => {
  await renderWithPrevis(false);
  await inspectShot(2, "Second");
  await expandFilmDetails(t("filmWorkspace.previs"));
  await click(t("filmWorkspace.stage.open"));
  expect(openPrevis).toHaveBeenCalledOnce();
  const prompt = field<HTMLTextAreaElement>(t("filmWorkspace.shotPrompt"));
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(prompt, "A tighter angle on the set");
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await renderWithPrevis(true);
  expect(field<HTMLSelectElement>(t("filmWorkspace.stage.shot"), previsHost).value).toBe("Second");
  expect(host.querySelector(".film-stage-editor")).toBeNull();
  await act(async () => vi.waitFor(() => expect(stageView.setObjects).toHaveBeenCalled()));
  await click(t("filmWorkspace.stage.dialogueTemplate"), previsHost);
  await click(t("filmWorkspace.stage.addKey"), previsHost);
  const stagePanel = previsHost.querySelector(".film-stage-editor")!;
  const playhead = stagePanel.querySelector<HTMLInputElement>("input[type=range]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(playhead, "1");
    playhead.dispatchEvent(new Event("input", { bubbles: true }));
  });
  stageView.getPose.mockReturnValue({ ...DEFAULT_STAGE_CAMERA, focalLength: 55 });
  await click(t("filmWorkspace.stage.addKey"), previsHost);
  await click(t("filmWorkspace.stage.capture"), previsHost);
  expect(saved.scenes[0].stage?.objects.map((item) => item.kind)).toEqual(["person", "person", "block"]);
  expect(saved.shots[0].cameraTrack).toBeUndefined();
  expect(saved.shots[1].prompt).toBe("A tighter angle on the set");
  expect(saved.shots[1].cameraTrack).toMatchObject([{ at: 0, focalLength: 35 }, { at: 1, focalLength: 55 }]);
  expect(await uploadedPrevis?.text()).toBe("staged frame");
  await choose(t("filmWorkspace.stage.shot"), "First", previsHost);
  expect(field<HTMLSelectElement>(t("filmWorkspace.stage.selectedObject"), previsHost).options).toHaveLength(3);
  expect(button(t("filmWorkspace.stage.cameraView"), previsHost).disabled).toBe(true);
  await renderWithPrevis(false);
  expect(field<HTMLInputElement>(t("filmWorkspace.shotName")).value).toBe("First");
});

it("edits the selected shot's visibility independently and can restore the shared stage", async () => {
  const bottle = { id: "bottle", name: "Wine bottle", kind: "block" as const, color: "#11aabb",
    position: { x: 0, y: 0, z: 0 }, scale: 1, yaw: 0 };
  saved.scenes[0]!.stage = { version: 1, objects: [bottle] };
  await renderWithPrevis(true);
  await act(async () => vi.waitFor(() => expect(stageView.setObjects.mock.lastCall?.[0]).toEqual([bottle])));
  await choose(t("filmWorkspace.stage.objectScope"), "shot", previsHost);
  await act(async () => field<HTMLInputElement>(t("filmWorkspace.stage.objectVisible"), previsHost).click());
  expect(stageView.setObjects.mock.lastCall?.[0]).toEqual([]);
  await click(t("filmWorkspace.save"), previsHost);
  expect(saved.shots[0]?.objectOverrides).toEqual([{ objectId: bottle.id, visible: false }]);
  expect(saved.scenes[0]?.stage?.objects).toEqual([bottle]);
  await choose(t("filmWorkspace.stage.shot"), "Second", previsHost);
  await act(async () => vi.waitFor(() => expect(stageView.setObjects.mock.lastCall?.[0]).toEqual([bottle])));
  expect(saved.shots[1]?.objectOverrides).toBeUndefined();
  await choose(t("filmWorkspace.stage.shot"), "First", previsHost);
  await act(async () => vi.waitFor(() => expect(stageView.setObjects.mock.lastCall?.[0]).toEqual([])));
  await click(t("filmWorkspace.stage.resetShotObject"), previsHost);
  await click(t("filmWorkspace.save"), previsHost);
  expect(saved.shots[0]?.objectOverrides).toBeUndefined();
  expect(stageView.setObjects.mock.lastCall?.[0]).toEqual([bottle]);
});

it("creates the first scene and shot directly on the previsualization board", async () => {
  saved.scenes = [];
  saved.shots = [];
  await renderWithPrevis(true);
  await click(t("filmWorkspace.stage.start"), previsHost);
  await click(t("filmWorkspace.stage.dialogueTemplate"), previsHost);
  await click(t("filmWorkspace.save"), previsHost);
  expect(saved.scenes).toHaveLength(1);
  expect(saved.scenes[0].stage?.objects).toHaveLength(3);
  expect(saved.shots).toHaveLength(1);
  expect(saved.shots[0].sceneId).toBe(saved.scenes[0].id);
  expect(field<HTMLSelectElement>(t("filmWorkspace.stage.shot"), previsHost).value).toBe(saved.shots[0].id);
});

it("creates an editable template scene from a blank Film with real project model references", async () => {
  saved.scenes = [];
  saved.shots = [];
  await renderWithPrevis(true);
  await click(t("filmWorkspace.stage.templates.title"), previsHost);
  await click("Modern classroom", document.body);
  await click(t("filmWorkspace.stage.templates.create"), document.body);
  await act(async () => vi.waitFor(() => expect(saved.scenes).toHaveLength(1)));
  const stage = saved.scenes[0].stage!;
  expect(saved.scenes[0].title).toBe("Modern classroom");
  expect(saved.shots[0].sceneId).toBe(saved.scenes[0].id);
  expect(stage.objects.map(({ kind }) => kind)).toEqual(["model", "person", "person"]);
  expect(stage.objects[0]).toMatchObject({ scaleMode: "native", path: expect.stringMatching(/^assets\/stage-master-architecture-2897-/) });
  expect(templateRequested).toMatchObject({ mode: "new", revision: 1, locale: "en" });
  expect(uploadedStageModels.size).toBe(0);
  expect(projectFiles).toHaveLength(1);
  await act(async () => vi.waitFor(() => expect(stageView.setView).toHaveBeenCalledWith(stage.overview, true)));
});

it("merges a template into the current stage through the scene operation endpoint", async () => {
  saved.scenes[0].stage = { version: 1, objects: [{ id: "existing", name: "Existing prop", kind: "person",
    position: { x: 0, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#aaaaaa" }] };
  await renderWithPrevis(true);
  await click(t("filmWorkspace.stage.templates.title"), previsHost);
  await click("Modern classroom", document.body);
  await click(t("filmWorkspace.stage.templates.merge"), document.body);
  expect(templateRequested).toMatchObject({ mode: "merge", revision: 1, sceneId: "scene", shotId: "First" });
  expect(saved.scenes).toHaveLength(1);
  expect(saved.scenes[0].stage?.objects.map((item) => item.kind)).toEqual(["person", "model", "person", "person"]);
  expect(saved.scenes[0].stage?.objects[0].id).toBe("existing");
});

it("keeps an occupied scene and its tracked shots when creating a scene from a template", async () => {
  saved.scenes[0].stage = { version: 1, objects: [{ id: "existing", name: "Existing prop", kind: "person",
    position: { x: 0, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#aaaaaa" }] };
  saved.shots[0].cameraTrack = [{ ...DEFAULT_STAGE_CAMERA, at: 0 }];
  const original = structuredClone(saved);
  await renderWithPrevis(true);
  await click(t("filmWorkspace.stage.templates.title"), previsHost);
  await click("Modern twin ward", document.body);
  await click(t("filmWorkspace.stage.templates.create"), document.body);
  await vi.waitFor(async () => {
    await act(async () => Promise.resolve());
    expect(saved.scenes).toHaveLength(2);
    expect(field<HTMLSelectElement>(t("filmWorkspace.stage.shot"), previsHost).value).toBe(saved.shots[2].id);
  });
  expect(saved.scenes[0]).toEqual(original.scenes[0]);
  expect(saved.shots.slice(0, 2)).toEqual(original.shots);
  expect(projectFiles).toHaveLength(1);
});

it("preserves the existing shot track and takes when explicitly replacing blocking", async () => {
  saved.scenes[0].stage = { version: 1, objects: [{ id: "existing", name: "Existing prop", kind: "person",
    position: { x: 0, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#aaaaaa" }] };
  saved.shots[0].cameraTrack = [{ ...DEFAULT_STAGE_CAMERA, at: 0 }];
  const original = structuredClone(saved);
  await renderWithPrevis(true);
  await click(t("filmWorkspace.stage.templates.title"), previsHost);
  await click("Modern twin ward", document.body);
  const replace = document.querySelector<HTMLInputElement>(".film-stage-template-replace input")!;
  await act(async () => replace.click());
  await click(t("filmWorkspace.stage.templates.replace"), document.body);
  expect(document.querySelector(".film-stage-template-replace")).toBeNull();
  await vi.waitFor(async () => {
    await act(async () => Promise.resolve());
    expect(saved.scenes[0].stage?.objects[0].kind).toBe("model");
  });
  expect(saved.scenes).toHaveLength(1);
  expect(saved.shots).toEqual(original.shots);
  expect(projectFiles).toHaveLength(1);
});

it("saves the camera track before rendering and attaches the local clip to the selected shot", async () => {
  await renderWithPrevis(true);
  await choose(t("filmWorkspace.stage.shot"), "Second", previsHost);
  await act(async () => vi.waitFor(() => expect(stageView.setObjects).toHaveBeenCalled()));
  await click(t("filmWorkspace.stage.dialogueTemplate"), previsHost);
  const exportClip = t("filmWorkspace.stage.exportClip");
  expect(button(exportClip, previsHost).disabled).toBe(true);
  await click(t("filmWorkspace.stage.addKey"), previsHost);
  stageView.encodeClip.mockImplementationOnce(async () => {
    expect(saved.shots[1].cameraTrack).toMatchObject([{ at: 0, focalLength: 35 }]);
    return new Blob(["staged clip"], { type: "video/webm" });
  });
  await click(exportClip, previsHost);
  expect(stageView.encodeClip).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ at: 0 })]), 5, expect.any(AbortSignal));
  expect(await uploadedPrevis?.text()).toBe("staged clip");
  expect(uploadedPrevis?.type).toBe("video/webm");
  expect(saved.shots[0].candidates).toHaveLength(1);
  expect(saved.shots[1].candidates).toContainEqual(expect.objectContaining({ kind: "video", path: "assets/shot-2-previs.webm" }));
});

it("filters the model library, places one bundled project copy across reloads, and links an existing project GLB", async () => {
  projectFiles = [{ path: "assets/local-coach.glb", size: 4, mediaType: "model" }];
  await renderWithPrevis(true);
  const library = () => previsHost.querySelector(".film-stage-library")!;
  const search = field<HTMLInputElement>(t("filmWorkspace.stage.library.search"), library());
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "seat");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(library().querySelectorAll(".film-stage-library-item")).toHaveLength(1);
  expect(library().querySelector("img")?.getAttribute("src")).toBe("/assets/rehearsal-chair.webp");
  await click("Rehearsal chair", library());
  expect(library().textContent).toContain("Fixture Studio · MIT");
  const script = field<HTMLTextAreaElement>(t("filmWorkspace.script"));
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(script, "Revised script");
    script.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(t("filmWorkspace.stage.library.place"), library());
  await act(async () => vi.waitFor(() => expect(saved.scenes[0].stage?.objects).toHaveLength(1)));
  const [first] = saved.scenes[0].stage!.objects;
  expect(first).toMatchObject({ kind: "model", name: "Rehearsal chair", scale: 0.8, path: expect.stringMatching(/^assets\/stage-rehearsal-chair-[0-9a-f]{16}\.glb$/) });
  expect(placementRequested).toMatchObject({ revision: 2, sceneId: "scene", assetId: "rehearsal-chair", name: "Rehearsal chair" });
  expect(saved.script).toBe("Revised script");
  expect(field<HTMLSelectElement>(t("filmWorkspace.stage.selectedObject"), previsHost).value).toBe(first.id);
  expect(uploadedStageModels.size).toBe(0);
  expect(projectFiles).toHaveLength(2);

  await act(async () => root.render(null));
  await renderWithPrevis(true);
  await click("Rehearsal chair", library());
  await click(t("filmWorkspace.stage.library.place"), library());
  await vi.waitFor(async () => {
    await act(async () => Promise.resolve());
    expect(field<HTMLSelectElement>(t("filmWorkspace.stage.selectedObject"), previsHost).options).toHaveLength(2);
  });
  expect(field<HTMLSelectElement>(t("filmWorkspace.stage.selectedObject"), previsHost).value).toBe(saved.scenes[0].stage?.objects[1]?.id);
  await choose(t("filmWorkspace.stage.library.source"), "project", library());
  await click("local-coach", library());
  await click(t("filmWorkspace.stage.library.place"), library());
  await click(t("filmWorkspace.save"), previsHost);
  expect(projectFiles).toHaveLength(2);
  expect(saved.scenes[0].stage?.objects.map(({ path }) => path)).toEqual([first.path, first.path, "assets/local-coach.glb"]);
});

it("prevents stage capture when a saved GLB is missing from the project", async () => {
  saved.scenes[0].stage = { version: 1, objects: [{
    id: "missing", kind: "model", path: "assets/missing.glb", name: "Missing prop",
    position: { x: 0, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#cccccc",
  }] };
  await renderWithPrevis(true);
  await act(async () => vi.waitFor(() => expect(previsHost.textContent).toContain(t("filmWorkspace.stage.modelUnavailable"))));
  expect(button(t("filmWorkspace.stage.capture"), previsHost).disabled).toBe(true);
});

it("loads referenced stage models before the picker updates and refetches the changed path", async () => {
  const first = "assets/stale-list.glb";
  const second = "assets/other.glb";
  saved.scenes[0].stage = { version: 1, objects: [first, second].map((path, index) => ({
    id: `prop-${index}`, kind: "model", path, name: path, position: { x: 0, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#cccccc",
  })) };
  const requests = (path: string) => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes(`path=${encodeURIComponent(path)}`));
  await renderWithPrevis(true);
  await act(async () => vi.waitFor(() => expect(stageView.setObjects.mock.lastCall?.[1].has(first)).toBe(true)));
  expect(requests(first)).toHaveLength(1);
  expect(requests(second)).toHaveLength(1);
  expect(previsHost.textContent).not.toContain(t("filmWorkspace.stage.modelUnavailable"));
  await renderWithPrevis(true, { assetsRevision: 2, modelVersions: new Map([[first, 1]]) });
  await act(async () => vi.waitFor(() => expect(requests(first)).toHaveLength(2)));
  expect(requests(second)).toHaveLength(1);
  expect(stageView.setObjects.mock.lastCall?.[1].has(first)).toBe(true);
});

it("reports the displayed scene, shot, object and camera mode as editor context", async () => {
  const onContextChange = vi.fn();
  saved.shots[0].cameraTrack = [{ ...DEFAULT_STAGE_CAMERA, at: 0 }];
  await renderWithPrevis(true, { onContextChange });
  await click(t("filmWorkspace.stage.dialogueTemplate"), previsHost);
  const objectId = field<HTMLSelectElement>(t("filmWorkspace.stage.selectedObject"), previsHost).options[1]!.value;
  await choose(t("filmWorkspace.stage.selectedObject"), objectId, previsHost);
  await click(t("filmWorkspace.stage.cameraView"), previsHost);
  const latest = onContextChange.mock.lastCall?.[0];
  expect(latest?.kind).toBe("film-previs");
  expect(JSON.parse(latest.text.split("\n")[0])).toMatchObject({ activePanel: "film-previs", sceneId: "scene", shotId: "First",
    selectedObjectIds: [objectId], stageObjectCount: 3, viewportMode: "shot", availableLibraries: expect.arrayContaining(["stage-templates"]) });
  await renderWithPrevis(false, { onContextChange });
  expect(onContextChange.mock.lastCall?.[0]).toBeUndefined();
});

it("refreshes on agent changes and keeps a draft when a newer film is saved elsewhere", async () => {
  await open(1);
  saved = { ...saved, revision: 2, script: "Agent draft" };
  await open(2);
  const script = host.querySelector("textarea")!;
  expect(script.value).toBe("Agent draft");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(script, "My edit");
    script.dispatchEvent(new Event("input", { bubbles: true }));
  });
  saved = { ...saved, revision: 3, script: "Another agent draft" };
  await open(3);
  expect(script.value).toBe("My edit");
  await click(t("filmWorkspace.save"));
  expect(host.textContent).toContain(t("filmWorkspace.saveFailed"));
  expect(saved.script).toBe("Another agent draft");
});

it("applies cross-shot 3D previs object, camera mode, and frame in a single focus call", async () => {
  saved.scenes[0].stage = {
    version: 1,
    overview: DEFAULT_STAGE_CAMERA,
    objects: [
      { id: "prop-default", kind: "block", name: "Table", position: { x: 0, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#998877" },
      { id: "prop-wine", kind: "sphere", name: "Wine Jug", position: { x: 1, y: 0, z: 0 }, yaw: 0, scale: 0.4, color: "#ccaa88" },
    ],
  };
  saved.shots[0].cameraTrack = [{ ...DEFAULT_STAGE_CAMERA, at: 0 }];
  saved.shots[1] = {
    ...saved.shots[1],
    title: "Shot 2",
    prompt: "Close on wine jug",
    cameraTrack: [
      { ...DEFAULT_STAGE_CAMERA, at: 0 },
      { position: { x: 2, y: 1.5, z: 3 }, target: { x: 1, y: 0.5, z: 0 }, focalLength: 50, at: 1 },
    ],
  };

  let filmCtrl: Parameters<NonNullable<ComponentProps<typeof FilmWorkspace>["onControllerReady"]>>[0];
  await act(async () => root.render(
    <FilmWorkspace
      projectId="project"
      workspaceRevision={1}
      previs={{ target: previsHost, visible: true, assetsRevision: 1, open: openPrevis }}
      onControllerReady={(ctrl) => { filmCtrl = ctrl; }}
    />,
  ));
  await act(async () => vi.waitFor(() => expect(filmCtrl?.getState()?.shotId).toBe("First")));

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  const focused = await filmCtrl!.focus({
    sceneId: "scene",
    shotId: "Second",
    objectId: "prop-wine",
    viewportMode: "shot",
    frame: 0.6,
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Let async WebGL init & React effects settle to verify overview restore never clobbers viewportMode/frame.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });

  expect(focused).toMatchObject({
    sceneId: "scene",
    shotId: "Second",
    previs: {
      selectedObjectId: "prop-wine",
      viewportMode: "shot",
      frame: 0.6,
      playing: false,
    },
  });
  expect(filmCtrl!.getState()).toMatchObject({
    shotId: "Second",
    previs: {
      selectedObjectId: "prop-wine",
      viewportMode: "shot",
      frame: 0.6,
      playing: false,
    },
  });
});
