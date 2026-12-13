// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { ReactFlowInstance } from "@xyflow/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAssetCanvasDocument, createAssetGenerationNode } from "../src/shared/asset-canvas.js";
import type { ProjectState, ToolJob } from "../src/shared/contracts.js";
import { CanvasBoardEditor } from "../src/renderer/asset-canvas-workspace.js";
import { listCanvasJobs, resumeCanvasVideo } from "../src/renderer/canvas-api.js";
import { submissionCsv } from "../src/renderer/canvas-submission-history.js";
import type { CanvasBoardStorage } from "../src/renderer/canvas-board-storage.js";
import type { CanvasDocuments } from "../src/renderer/canvas-document-node.js";
import { CanvasTableStorage } from "../src/renderer/canvas-table-storage.js";

vi.mock("../src/renderer/editor-canvas.js", async (original) => {
  const { useEffect } = await import("react");
  return {
    ...(await original<typeof import("../src/renderer/editor-canvas.js")>()),
    EditorCanvas: ({ onInit, selectionAction }: { onInit: (instance: ReactFlowInstance) => void; selectionAction: ReactNode }) => {
      useEffect(() => {
        onInit({ getViewport: () => ({ x: 0, y: 0, zoom: 1 }) } as ReactFlowInstance);
      }, []);
      return <div>{selectionAction}</div>;
    },
  };
});
vi.mock("../src/renderer/model-selector.js", async (original) => ({
  ...(await original<typeof import("../src/renderer/model-selector.js")>()),
  useAgentModels: () => ({ models: [], status: "ready" }),
}));
vi.mock("../src/renderer/canvas-sync.js", () => ({
  followCanvasChanges: (_project: string, _scope: string, refresh: () => Promise<void>) => {
    void refresh();
    return () => {};
  },
}));
vi.mock("../src/renderer/canvas-api.js", async (original) => ({
  ...(await original<typeof import("../src/renderer/canvas-api.js")>()),
  listCanvasJobs: vi.fn(async () => []),
  resumeCanvasVideo: vi.fn(),
}));
vi.mock("../src/renderer/api.js", async (original) => ({
  ...(await original<typeof import("../src/renderer/api.js")>()),
  listImageModelCatalog: async () => ({ models: [], providers: [] }),
  listVideoModelCatalog: async () => ({ models: [], providers: [] }),
  listModel3DCatalog: async () => ({ models: [], providers: [] }),
  listModel3DOperations: async () => [],
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const generate = vi.fn<CanvasBoardStorage["generate"]>();
const cancel = vi.fn<CanvasBoardStorage["cancel"]>();
const job = (id: string, status: ToolJob["status"]): ToolJob => ({ id, title: id, toolId: "plugin-node", status, createdAt: "2026-12-11T12:00:00Z" });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ models: [], providers: [] })));
  vi.spyOn(window, "confirm").mockReturnValue(true);
  generate.mockReset();
  cancel.mockReset().mockImplementation(async (id) => job(id, "cancelled"));
  const canvas = createAssetCanvasDocument();
  canvas.nodes = (["image", "video", "video"] as const).map((kind, index) => ({ ...createAssetGenerationNode(kind, { x: index * 500, y: 0 }), title: `Shot ${index + 1}`, id: `shot-${index + 1}` }));
  const storage: CanvasBoardStorage = {
    key: "project:board", boardId: "board", load: async () => canvas,
    save: async (value) => value, refresh: async () => undefined, reconcile: (_submitted, current) => current,
    resolveConflict: async (_version, value) => value, jobs: async () => [], generate, cancel,
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<CanvasBoardEditor project={{ id: "project", type: "asset-canvas" } as ProjectState} storage={storage}
    documents={{ documents: [] } as unknown as CanvasDocuments} tables={{ storage: new CanvasTableStorage("project"), open: vi.fn(), add: vi.fn() }} assets={[]} />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function button(label: string, scope: ParentNode = document.body) {
  return Array.from(scope.querySelectorAll("button")).find((item) => item.textContent?.trim() === label || item.getAttribute("aria-label") === label);
}

async function click(label: string, scope: ParentNode = document.body) {
  const element = button(label, scope);
  expect(element, label).toBeDefined();
  await act(async () => element!.click());
}

it("runs only selected videos in the chosen order and skips the remaining job after a failure", async () => {
  generate.mockResolvedValue({ ...job("failed", "failed"), error: "Provider rejected the prompt" });
  await click("Generation queue");
  const onlyVideos = Array.from(document.body.querySelectorAll("label")).find((item) => item.textContent?.trim() === "Videos only");
  await act(async () => onlyVideos!.querySelector("input")!.click());
  const rows = document.querySelectorAll(".canvas-job-list li");
  expect(rows).toHaveLength(2);
  await click("Move earlier", rows[1]);
  await click("Select all eligible nodes");
  await click("Run 2 selected");
  await act(async () => vi.waitFor(() => expect(document.body.textContent).toContain("Skipped")));
  expect(generate.mock.calls).toEqual([["shot-3"]]);
  expect(document.body.textContent).toContain("Provider rejected the prompt");
});

it("cancels a job acknowledged after Stop queue and leaves later jobs unsubmitted", async () => {
  let acknowledge!: (result: ToolJob) => void;
  generate.mockImplementation(() => new Promise((resolve) => { acknowledge = resolve; }));
  await click("Generation queue");
  await click("Select all eligible nodes");
  await click("Run 3 selected");
  await act(async () => vi.waitFor(() => expect(generate).toHaveBeenCalledOnce()));
  await click("Stop queue");
  await act(async () => acknowledge(job("in-flight", "running")));
  expect(cancel.mock.calls).toEqual([["in-flight"]]);
  expect(generate).toHaveBeenCalledOnce();
  expect(document.querySelectorAll(".canvas-job-list li")[1].textContent).toContain("Cancelled");
});

it("quotes submission titles and writes formula-like cell content as text", () => {
  const csv = submissionCsv([{ ...job("one", "failed"), title: '=HYPERLINK("https://test.invalid")', error: 'one, "two"' }]);
  expect(csv).toContain(`"'=HYPERLINK(""https://test.invalid"")"`);
  expect(csv).toContain('"one, ""two"""');
});

it("shows current project task records and filters them by status", async () => {
  vi.mocked(listCanvasJobs).mockResolvedValueOnce([job("Local preview", "succeeded"), job("Failed cloud render", "failed")]);
  await click("Submission history");
  expect(listCanvasJobs).toHaveBeenCalledWith("project");
  expect(document.body.textContent).toContain("Local preview");
  const status = document.querySelector<HTMLSelectElement>(".canvas-job-controls select")!;
  await act(async () => { status.value = "failed"; status.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(document.body.textContent).toContain("Failed cloud render");
  expect(document.body.textContent).not.toContain("Local preview");
});

it("shows an interrupted video under its node title and checks the saved task", async () => {
  const expired: ToolJob = {
    ...job("saved-h3", "failed"), title: "subject_definitions prompt", toolId: "generate-video", phase: "poll_interrupted", resumeAvailable: true,
    context: { projectId: "project", boardId: "board", nodeId: "shot-2" },
  };
  const running: ToolJob = { ...job(expired.id, "running"), toolId: "generate-video" };
  vi.mocked(listCanvasJobs).mockResolvedValueOnce([expired, job("ordinary-failure", "failed")]).mockResolvedValueOnce([running]);
  vi.mocked(resumeCanvasVideo).mockResolvedValueOnce(running);
  await click("Submission history");
  const row = document.querySelector(".canvas-job-history-row");
  expect(row?.textContent).toContain("Shot 2");
  expect(row?.textContent).toContain("Checking interrupted");
  expect(row?.textContent).not.toContain("subject_definitions");
  const actions = [...document.body.querySelectorAll("button")].filter((item) => item.textContent === "Check existing video task");
  expect(actions).toHaveLength(1);
  await click("Check existing video task");
  expect(resumeCanvasVideo).toHaveBeenCalledExactlyOnceWith("project", expired.id);
  expect(generate).not.toHaveBeenCalled();
  expect(button("Check existing video task")).toBeUndefined();
  expect(document.querySelector(".canvas-job-history-row")?.textContent).toContain("Running");
});
