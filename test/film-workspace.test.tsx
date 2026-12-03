// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FilmDocument, FilmGenerateRequest, FilmShot } from "../src/shared/film.js";
import { FilmWorkspace } from "../src/renderer/film-workspace.js";
import { t } from "../src/renderer/i18n.js";

function shot(id: string, selected: boolean): FilmShot {
  return {
    id, sceneId: "scene", title: id, prompt: "A static wide shot", durationSeconds: 5,
    candidates: [{ id: id + "-clip", kind: "video", name: id + ".mp4", path: "assets/" + id + ".mp4", createdAt: "2026-12-02" }],
    ...(selected ? { selectedVideoId: id + "-clip" } : {}),
  };
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let saved: FilmDocument;
let generation: FilmGenerateRequest | undefined;
let exportedRevision: number | undefined;
let resumed: { revision: number; jobId: string } | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  saved = {
    version: 1, revision: 1, script: "Opening script",
    scenes: [{ id: "scene", title: "Scene", summary: "" }],
    shots: [shot("First", true), shot("Second", false)],
  };
  generation = undefined;
  exportedRevision = undefined;
  resumed = undefined;
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl = typeof input === "string" || input instanceof URL ? String(input) : input.url;
    const path = new URL(rawUrl, "http://localhost").pathname.replace(/^\/api/, "");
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
    if (path === "/projects/project/files/raw") return new Response(new Blob(["mock"], { type: "video/mp4" }));
    return Response.json({ models: [], providers: [] });
  }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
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

async function open(revision: number) {
  await act(async () => root.render(<FilmWorkspace projectId="project" workspaceRevision={revision} />));
}

function select(label: string): HTMLSelectElement {
  const field = [...host.querySelectorAll("label")].find((item) => item.textContent === label);
  return host.querySelector<HTMLSelectElement>("select[id=" + JSON.stringify(field?.htmlFor) + "]")!;
}

it("selects filmed versions, reorders shots, and saves the cut before exporting", async () => {
  await open(1);
  expect(button(t("filmWorkspace.export")).disabled).toBe(true);
  await click("Second");
  await click(t("filmWorkspace.select"));
  const items = host.querySelectorAll(".film-strip li");
  await click(t("filmWorkspace.moveEarlier"), items[1]);
  await click(t("filmWorkspace.export"));
  expect(saved.shots.map(({ id }) => id)).toEqual(["Second", "First"]);
  expect(saved.shots[0].selectedVideoId).toBe("Second-clip");
  expect(exportedRevision).toBe(saved.revision);
  expect(button(t("filmWorkspace.download")).disabled).toBe(false);
});

it("plays the trimmed segment then advances to the next shot", async () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  saved.shots = [{ ...shot("First", true), trimStartSeconds: 1, trimEndSeconds: 3 }, shot("Second", true)];
  await open(1);
  await click(t("filmWorkspace.preview"));
  const video = host.querySelector<HTMLVideoElement>(".film-cut-preview video")!;
  expect(video.getAttribute("aria-label")).toBe("First");
  Object.defineProperty(video, "duration", { value: 10 });
  await act(async () => video.dispatchEvent(new Event("loadedmetadata")));
  expect(video.currentTime).toBe(1);
  await act(async () => video.dispatchEvent(new Event("seeked")));
  expect(play).toHaveBeenCalledTimes(1);
  await act(async () => {
    video.currentTime = 3;
    video.dispatchEvent(new Event("timeupdate"));
  });
  const next = host.querySelector<HTMLVideoElement>(".film-cut-preview video");
  expect(next?.getAttribute("aria-label")).toBe("Second");
});

it("preserves the approved version when generating and lets the editor approve the new one", async () => {
  await open(1);
  await act(async () => {
    const kind = select(t("filmWorkspace.mediaKind"));
    kind.value = "video";
    kind.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click(t("filmWorkspace.generate"));
  expect(generation).toMatchObject({ shotId: "First", kind: "video", revision: 1 });
  expect(saved.shots[0].selectedVideoId).toBe("First-clip");
  const rows = [...host.querySelectorAll(".film-candidates li")];
  const next = rows.find((row) => row.textContent?.includes("new.mp4"));
  if (!next) throw new Error("Missing generated candidate");
  await click(t("filmWorkspace.select"), next);
  await click(t("filmWorkspace.save"));
  expect(saved.shots[0].selectedVideoId).toBe("new-clip");
});

it("resumes an interrupted provider task via its existing job", async () => {
  saved.jobs = [{
    id: "original-job", shotId: "First", kind: "video", prompt: "A static wide shot", status: "interrupted",
    startedAt: "2026-12-02",
    videoRecoveryInput: { projectId: "project", request: { prompt: "A static wide shot", model: { provider: "provider", id: "model" } } },
  }];
  await open(1);
  await click(t("filmWorkspace.resume"));
  expect(resumed).toEqual({ revision: 1, jobId: "original-job" });
  expect(generation).toBeUndefined();
  expect(saved.jobs[0].status).toBe("succeeded");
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
