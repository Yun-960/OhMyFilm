// @vitest-environment happy-dom
import path from "node:path";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Node } from "@xyflow/react";
import { ReactFlowProvider } from "@xyflow/react";
import type { EditorCanvas } from "../src/renderer/editor-canvas.js";
import type { Model3DOptions, ModelRef, ProjectState } from "../src/shared/contracts.js";
import { createAssetCanvasDocument } from "../src/shared/asset-canvas.js";
import type { CanvasBoardDetail, CanvasSyncScope, CanvasWorkspaceDetail } from "../src/shared/canvas-workspace.js";
import type { CanvasDocumentDetail } from "../src/shared/canvas-document.js";
import { createCanvasTable, type CanvasTableDetail } from "../src/shared/canvas-table.js";
import { desktopSave } from "../src/renderer/desktop-save.js";
import { MODEL_3D_MODELS } from "../src/shared/generation-config.js";
import { MODEL3D_CONNECTION_ID, tripoActions } from "../src/shared/model3d-operations.js";
import type { CanvasDocuments } from "../src/renderer/canvas-document-node.js";

type FlowNode = Node & { title?: string };
type CanvasProps = Parameters<typeof EditorCanvas<FlowNode>>[0];
const captured = { props: undefined as CanvasProps | undefined };
let canvasFlush: (() => Promise<void>) | undefined;
let canvasSync: (() => Promise<void>) | undefined;
let canvasChanged: (scopes: CanvasSyncScope[]) => void;
const changed = (scope: CanvasSyncScope) => act(async () => canvasChanged([scope]));
const syncFailed = vi.fn();
const api = {
  model3DCatalog: vi.fn(),
  model3DOperations: vi.fn(),
  animationActions: vi.fn(),
  balance: vi.fn(),
  getBoard: vi.fn<(projectId?: string, boardId?: string) => Promise<CanvasBoardDetail>>(),
  getWorkspace: vi.fn<() => Promise<CanvasWorkspaceDetail>>(),
  getTable: vi.fn<(projectId: string, tableId: string) => Promise<CanvasTableDetail>>(),
  saveDocument: vi.fn<(projectId: string, detail: CanvasDocumentDetail, id?: string) => Promise<CanvasDocumentDetail>>(),
  saveBoard:
    vi.fn<
      (
        projectId: string,
        detail: CanvasBoardDetail,
      ) => Promise<CanvasBoardDetail>
    >(),
};
vi.doMock(path.resolve("src/renderer/editor-canvas.tsx"), async (original) => ({
  ...(await original<typeof import("../src/renderer/editor-canvas.js")>()),
  EditorCanvas: (props: CanvasProps) => {
    captured.props = props;
    return <ReactFlowProvider>{props.nodes.filter((node) => node.type === "animate-3d").map((node) => {
      const Component = props.nodeTypes![node.type!];
      return <Component key={node.id} {...node} type={node.type!} selected={Boolean(node.selected)} dragging={false} draggable selectable deletable zIndex={0} isConnectable positionAbsoluteX={node.position.x} positionAbsoluteY={node.position.y} />;
    })}</ReactFlowProvider>;
  },
}));
vi.doMock(
  path.resolve("src/renderer/model-selector.tsx"),
  async (original) => ({
    ...(await original<typeof import("../src/renderer/model-selector.js")>()),
    useAgentModels: () => ({ models: [], status: "ready" }),
  }),
);
vi.doMock(path.resolve("src/renderer/api.ts"), async (original) => ({
  ...(await original<typeof import("../src/renderer/api.js")>()),
  streamSnapshots: async (_path: string, _signal: AbortSignal, notify: typeof canvasChanged) => { canvasChanged = notify; },
  listImageModelCatalog: async () => ({ models: [], providers: [] }),
  listVideoModelCatalog: async () => ({ models: [], providers: [] }),
  listModel3DCatalog: api.model3DCatalog,
  listModel3DOperations: api.model3DOperations,
  listModel3DAnimations: api.animationActions,
  model3DBalance: api.balance,
  listPlayablePresets: async () => ({ presets: [] }),
  listPlayableThumbnails: async () => ({}),
  getPlayableValidation: async () => ({ issues: [] }),
  getWorkspaceFile: async (_projectId: string, file: string) => ({
    path: file,
    content: `Source of ${file}`,
    truncated: false,
  }),
}));
vi.doMock(path.resolve("src/renderer/canvas-api.ts"), async (original) => ({
  ...(await original<typeof import("../src/renderer/canvas-api.js")>()),
  getCanvasBoard: api.getBoard,
  getCanvasWorkspace: api.getWorkspace,
  getCanvasTable: api.getTable,
  saveCanvasDocument: api.saveDocument,
  saveCanvasBoard: api.saveBoard,
  listCanvasJobs: async () => [],
}));

const { createCanvasBoardStorage } =
  await import("../src/renderer/canvas-board-storage.js");
const { CanvasTableStorage } =
  await import("../src/renderer/canvas-table-storage.js");
const { CanvasBoardEditor } =
  await import("../src/renderer/asset-canvas-workspace.js");
const { CanvasWorkspace } = await import("../src/renderer/canvas-workspace.js");
const { useCanvasDocuments } = await import("../src/renderer/use-canvas-documents.js");
let currentDocs: ReturnType<typeof useCanvasDocuments>;
function DocumentHarness() { currentDocs = useCanvasDocuments("p"); return null; }
const { useCanvasTables } = await import("../src/renderer/use-canvas-tables.js");
let currentTables: ReturnType<typeof useCanvasTables>;
function TableHarness() { const docs = useCanvasDocuments("p"); currentTables = useCanvasTables("p", docs.workspace); return null; }
const { ApiError } = await import("../src/renderer/api.js");

let boardDisk: CanvasBoardDetail;
let workspaceDisk: CanvasWorkspaceDetail;
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  captured.props = undefined;
  canvasFlush = undefined; canvasSync = undefined;
  api.model3DCatalog.mockResolvedValue({ models: [], providers: [] });
  api.model3DOperations.mockResolvedValue([]);
  api.animationActions.mockResolvedValue([{ id: 0, name: "Idle", category: "Daily", subCategory: "Idle" }]);
  api.balance.mockResolvedValue({ balance: 123 });
  const canvas = createAssetCanvasDocument();
  canvas.nodes = [
    {
      id: "n",
      type: "text",
      title: "Original",
      position: { x: 0, y: 0 },
      data: { text: "Rules", instruction: "" },
    },
  ];
  canvas.editorLayout.nodes.n = { x: 0, y: 0 };
  boardDisk = { board: { ...canvas, id: "b" }, revision: "initial" };
  workspaceDisk = { version: 1, boards: [{ id: "b", name: "Board" }], documents: [{ id: "rules", title: "Rules", markdown: "Original", revision: "initial", source: "canvas/documents/rules.md", main: false }], assets: [] };
  api.getBoard.mockImplementation(async () => structuredClone(boardDisk));
  api.getWorkspace.mockImplementation(async () => structuredClone(workspaceDisk));
  api.saveDocument.mockImplementation(async (_id, detail) => ({ ...detail, revision: "saved-document" }));
  api.saveBoard.mockImplementation(async (_projectId, detail) => {
    if (detail.revision !== boardDisk.revision)
      throw new ApiError("The board changed", 409);
    boardDisk = {
      board: structuredClone(detail.board),
      revision: `save-${api.saveBoard.mock.calls.length}`,
    };
    return structuredClone(boardDisk);
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); desktopSave.cancel(); });
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("saves through the desktop handshake before the debounce and pauses Canvas polling", async () => {
  await act(async () => root.render(<CanvasWorkspace project={{ id: "p", type: "asset-canvas" } as ProjectState} />));
  expect(captured.props?.nodes[0]?.title).toBe("Original");
  await move("n");
  await act(async () => desktopSave.prepare());
  expect(boardDisk.board.nodes[0]!.position).toEqual({ x: 400, y: 400 });
  const reads = api.getBoard.mock.calls.length, workspaces = api.getWorkspace.mock.calls.length;
  await advance(6000);
  expect(api.getBoard).toHaveBeenCalledTimes(reads);
  expect(api.getWorkspace).toHaveBeenCalledTimes(workspaces);
  await act(async () => desktopSave.cancel("Try again"));
  await advance(3000);
  expect(api.getBoard.mock.calls.length).toBeGreaterThan(reads);
});

it("pauses Canvas polling while the window is hidden and syncs as soon as it returns", async () => {
  await act(async () => root.render(<CanvasWorkspace project={{ id: "p", type: "asset-canvas" } as ProjectState} />));
  await advance(400);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const reads = api.getBoard.mock.calls.length, workspaces = api.getWorkspace.mock.calls.length;
  await changed("board");
  await changed("workspace");
  await advance(60_000);
  expect(api.getBoard).toHaveBeenCalledTimes(reads);
  expect(api.getWorkspace).toHaveBeenCalledTimes(workspaces);
  hidden.mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  await advance(0);
  expect(api.getBoard.mock.calls.length).toBeGreaterThan(reads);
  expect(api.getWorkspace.mock.calls.length).toBeGreaterThan(workspaces);
  hidden.mockRestore();
});

it("recovers a draft on a hidden window's first load, then waits until visible", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  try {
    const original = { id: "rules", title: "Rules", markdown: "Original" };
    localStorage.setItem("canvas-documents:p", JSON.stringify([{ base: { document: original, revision: "initial" }, local: { ...original, markdown: "Offline draft" } }]));
    workspaceDisk.documents[0]!.markdown = "External rewrite";
    await act(async () => root.render(<DocumentHarness />));
    expect(currentDocs.conflict?.local.markdown).toBe("Offline draft");
    expect(currentDocs.conflict?.remote.document.markdown).toBe("External rewrite");
    await changed("workspace");
    await advance(60_000);
    expect(api.getWorkspace).toHaveBeenCalledTimes(1);
  } finally { hidden.mockRestore(); }
});

it("keeps the same documents state when a poll finds nothing new", async () => {
  await act(async () => root.render(<DocumentHarness />));
  await advance(0);
  const loaded = currentDocs.workspace;
  const reads = api.getWorkspace.mock.calls.length;
  await advance(59_999);
  expect(api.getWorkspace).toHaveBeenCalledTimes(reads);
  await advance(1);
  expect(api.getWorkspace.mock.calls.length).toBeGreaterThan(reads);
  expect(currentDocs.workspace).toBe(loaded);
  workspaceDisk.documents[0]!.markdown = "Changed on disk";
  await changed("workspace");
  expect(currentDocs.workspace?.documents[0]?.markdown).toBe("Changed on disk");
});

it("reads again after a batch arrives during a workspace read without overwriting a local draft", async () => {
  await act(async () => root.render(<DocumentHarness />));
  await act(async () => currentDocs.update("rules", { markdown: "Local draft" }));
  const before = structuredClone(workspaceDisk);
  let finish!: (snapshot: CanvasWorkspaceDetail) => void;
  api.getWorkspace.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await changed("workspace");
  const reads = api.getWorkspace.mock.calls.length;
  workspaceDisk.documents[0]!.title = "Final external title";
  await act(async () => {
    for (let i = 0; i < 20; i++) canvasChanged(["workspace"]);
    expect(api.getWorkspace).toHaveBeenCalledTimes(reads);
    finish(before);
  });
  expect(api.getWorkspace).toHaveBeenCalledTimes(reads + 1);
  expect(currentDocs.workspace?.documents[0]).toMatchObject({ title: "Final external title", markdown: "Local draft" });
});

it("keeps the draft while later writes update the remote choice in an open conflict", async () => {
  await act(async () => root.render(<DocumentHarness />));
  await act(async () => currentDocs.update("rules", { markdown: "Local draft" }));
  for (const revision of ["first", "latest"]) {
    Object.assign(workspaceDisk.documents[0]!, { markdown: revision, revision });
    await changed("workspace");
    expect(currentDocs.conflict?.remote.document.markdown).toBe(revision);
    expect(currentDocs.conflict?.local.markdown).toBe("Local draft");
  }
  await act(async () => currentDocs.resolve("remote"));
  expect(currentDocs.workspace?.documents[0]?.markdown).toBe("latest");
  expect(api.saveDocument).not.toHaveBeenCalled();
});

it("applies a disk notification after a pending save and merges subsequent typing", async () => {
  await act(async () => root.render(<DocumentHarness />));
  await act(async () => currentDocs.update("rules", { markdown: "Submitted" }));
  let finish!: (saved: CanvasDocumentDetail) => void;
  api.saveDocument.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await advance(600);
  const reads = api.getWorkspace.mock.calls.length;
  await changed("workspace");
  expect(api.getWorkspace).toHaveBeenCalledTimes(reads);
  Object.assign(workspaceDisk.documents[0]!, { markdown: "Submitted", title: "External title", revision: "external" });
  // The save response describes the instant before the external rename.
  await act(async () => finish({ document: { id: "rules", title: "Rules", markdown: "Submitted" }, revision: "saved" }));
  await act(async () => currentDocs.update("rules", { markdown: "More typing" }));
  expect(currentDocs.workspace?.documents[0]).toMatchObject({ title: "External title", markdown: "More typing" });
});

it("retries a failed document save even when later polls find nothing new", async () => {
  await act(async () => root.render(<DocumentHarness />));
  await advance(0);
  api.saveDocument.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await act(async () => currentDocs.update("rules", { markdown: "Edited" }));
  await advance(600);
  expect(currentDocs.error).toBe("Failed to fetch");
  await advance(3000);
  expect(currentDocs.error).toBeUndefined();
  expect(api.saveDocument).toHaveBeenLastCalledWith("p", expect.objectContaining({ document: expect.objectContaining({ markdown: "Edited" }) }), "rules", expect.anything());
});

it("waits for a slow retried save before retrying again, and stops after unmount", async () => {
  await act(async () => root.render(<DocumentHarness />));
  await advance(0);
  api.saveDocument.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await act(async () => currentDocs.update("rules", { markdown: "Edited" }));
  await advance(600);
  let settle!: (cause: Error) => void;
  api.saveDocument.mockImplementationOnce(() => new Promise((_resolve, reject) => { settle = reject; }));
  await advance(3000);
  const pending = api.saveDocument.mock.calls.length;
  await advance(15_000);
  expect(api.saveDocument).toHaveBeenCalledTimes(pending);
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => settle(new TypeError("Failed to fetch")));
  await advance(15_000);
  expect(api.saveDocument).toHaveBeenCalledTimes(pending);
});

it("retries a table whose re-read failed even when later polls find nothing new", async () => {
  const table = createCanvasTable("Items", "items");
  workspaceDisk.tables = [{ ...table, revision: "a", source: "canvas/tables/items.json" }];
  await act(async () => root.render(<TableHarness />));
  await advance(0);
  workspaceDisk.tables = [{ ...table, title: "External edit", revision: "b", source: "canvas/tables/items.json" }];
  api.getTable.mockRejectedValueOnce(new Error("Offline"));
  await changed("workspace");
  expect(currentTables.sessions.get("items")?.issue).toBe("Offline");
  api.getTable.mockResolvedValue({ table: { ...table, title: "External edit" }, revision: "b" });
  await advance(6000);
  expect(currentTables.sessions.get("items")?.issue).toBeUndefined();
  expect(currentTables.sessions.get("items")?.local.title).toBe("External edit");
});

it("does not claim a successful flush when a document draft has lost its workspace file", async () => {
  await act(async () => root.render(<DocumentHarness />));
  await act(async () => currentDocs.update("rules", { markdown: "Unsaved rules" }));
  workspaceDisk.documents = [];
  await act(async () => currentDocs.refresh());
  await act(async () => { await expect(currentDocs.flush()).rejects.toThrow("Restore its workspace file"); });
  expect(api.saveDocument).not.toHaveBeenCalled();
  expect(localStorage.getItem("canvas-documents:p")).toContain("Unsaved rules");
});

it("keeps a paused sync in the notice stack until a retry reconnects", async () => {
  await act(async () => root.render(<CanvasWorkspace project={{ id: "p", type: "asset-canvas" } as ProjectState} />));
  await advance(400);
  api.getBoard.mockRejectedValue(new TypeError("Failed to fetch"));
  await changed("board");
  const stack = container.querySelector(".canvas-notices")!;
  expect(stack.textContent).toContain("Could not read the latest changes on disk.");
  expect(stack.querySelector('[aria-label="Dismiss notice"]')).toBeNull();
  const retry = () => [...stack.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Retry sync")!;
  await act(async () => retry().click());
  expect(stack.textContent).toContain("Retry failed");
  api.getBoard.mockImplementation(async () => structuredClone(boardDisk));
  await act(async () => retry().click());
  expect(stack.textContent).not.toContain("Could not read the latest changes on disk.");
});

it("keeps a conflict in the notice stack until the user chooses a version", async () => {
  await act(async () => root.render(<CanvasWorkspace project={{ id: "p", type: "asset-canvas" } as ProjectState} />));
  boardDisk.board.nodes[0]!.title = "Agent title"; boardDisk.revision = "agent-edit";
  await act(async () => captured.props!.onNodesChange!([{ id: "n", type: "replace", item: { ...captured.props!.nodes[0]!, title: "My title" } }]));
  await advance(400);
  const stack = container.querySelector(".canvas-notices")!;
  expect(stack.textContent).toContain("choose a version");
  expect(stack.querySelector('[aria-label="Dismiss notice"]')).toBeNull();
  const keep = [...stack.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Keep my version")!;
  await act(async () => keep.click());
  expect(boardDisk.board.nodes[0]!.title).toBe("My title");
  expect(stack.querySelector(".canvas-notice")).toBeNull();
});

it("still saves document drafts when the board cannot save during desktop close", async () => {
  boardDisk.board.nodes.push({ id: "doc", type: "document", position: { x: 600, y: 0 }, data: { documentId: "rules" } });
  boardDisk.board.editorLayout.nodes.doc = { x: 600, y: 0 };
  await act(async () => root.render(<CanvasWorkspace project={{ id: "p", type: "asset-canvas" } as ProjectState} />));
  const design = (captured.props!.nodes.find((node) => node.id === "doc")!.data.documentRuntime as { design: CanvasDocuments }).design;
  await act(async () => design.update("rules", { markdown: "Latest document draft" }));
  api.saveBoard.mockRejectedValueOnce(new Error("Board write failed"));
  await move("n");
  await act(async () => { await expect(desktopSave.prepare()).rejects.toThrow("Board write failed"); });
  expect(api.saveDocument).toHaveBeenCalledWith("p", expect.objectContaining({ document: expect.objectContaining({ markdown: "Latest document draft" }) }), "rules", "0");
  expect(localStorage.getItem("canvas-board:p:b")).toContain('"x":400');
});
const advance = (milliseconds: number) =>
  act(async () => vi.advanceTimersByTimeAsync(milliseconds));
it("loads moves only when a picker opens and retries errors using legacy native connection references", async () => {
  api.model3DOperations.mockResolvedValue([{ ...MODEL_3D_MODELS[0]!, id: MODEL3D_CONNECTION_ID, name: "Meshy", operations: ["animate"] }]);
  boardDisk.board.nodes = ["first", "second"].map((id) => ({ id, type: "animate-3d", title: "Original", position: { x: 0, y: 0 },
    data: { model: { provider: "meshy", id: "meshy-7.1" }, actionIds: [0], heightMeters: 1.7 } }));
  api.animationActions.mockRejectedValueOnce(new Error("offline"));
  await openCanvas("asset-canvas");
  expect(api.animationActions).not.toHaveBeenCalled();
  await act(async () => captured.props!.onNodesChange!(["first", "second"].map((id) => ({ id, type: "select", selected: true }))));
  expect(api.animationActions).not.toHaveBeenCalled();
  expect(container.querySelectorAll('[aria-label="Animation provider: Meshy"]')).toHaveLength(2);
  expect(api.balance).not.toHaveBeenCalled();
  const moves = [...container.querySelectorAll("button")].find((button) => button.textContent === "1 move")!;
  await act(async () => moves.click());
  expect(api.animationActions).toHaveBeenCalledTimes(1);
  expect(api.animationActions).toHaveBeenCalledWith({ provider: "meshy", id: MODEL3D_CONNECTION_ID }, undefined);
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Could not load moves");
  const retry = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Try again")!;
  await act(async () => retry.click());
  expect(api.animationActions).toHaveBeenCalledTimes(2);
  expect(dialog.textContent).toContain("Idle");
  await act(async () => (dialog.querySelector('[aria-label="Close move picker"]') as HTMLButtonElement).click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it.each(["v2.5-20260210", "v3.0-20260909"] as const)("shows Tripo %s preset names and preserves selection order", async (rigModel) => {
  const tripo = MODEL_3D_MODELS.find((model) => model.provider === "tripo")!;
  const options = { rigModel, rigType: "biped" as const };
  api.model3DOperations.mockResolvedValue([{ ...tripo, id: MODEL3D_CONNECTION_ID, name: "Tripo", operations: ["animate"] }]);
  api.animationActions.mockResolvedValue(tripoActions(options.rigModel, options.rigType));
  boardDisk.board.nodes = [{ id: "tripo", type: "animate-3d", title: "Original", position: { x: 0, y: 0 },
    data: { model: { provider: "tripo", id: MODEL3D_CONNECTION_ID }, actionIds: [], heightMeters: 1.7, options } }];
  await openCanvas("asset-canvas");
  await act(async () => captured.props!.onNodesChange!([{ id: "tripo", type: "select", selected: true }]));
  const moves = [...container.querySelectorAll("button")].find((button) => button.textContent === "0 moves")!;
  await act(async () => moves.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(api.animationActions).toHaveBeenCalledWith({ provider: "tripo", id: MODEL3D_CONNECTION_ID }, options);
  expect(dialog.textContent).toContain("without visual previews");
  expect(dialog.querySelectorAll(".canvas-animation-picker-preview")).toHaveLength(0);
  const move = (name: string) => [...dialog.querySelectorAll<HTMLButtonElement>(".canvas-animation-picker-grid > button")].find((button) => button.textContent === name)!;
  await act(async () => move("Walk").click());
  await act(async () => move("Idle").click());
  expect([...dialog.querySelectorAll(".canvas-animation-picker-selected button")].map((button) => button.textContent)).toEqual(["Walk", "Idle"]);
  expect(captured.props!.nodes[0]!.data.actionIds).toEqual(["preset:walk", "preset:idle"]);
  expect(api.balance).not.toHaveBeenCalled();
  if (rigModel === "v2.5-20260210") {
    await act(async () => (dialog.querySelector('[aria-label="Close move picker"]') as HTMLButtonElement).click());
    await act(async () => (container.querySelector('[aria-label="Rig version: Creature v2.5"]') as HTMLButtonElement).click());
    const v3 = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((button) => button.textContent === "Rig v3")!;
    expect(v3).toBeDefined();
    await act(async () => v3.click());
    expect(captured.props!.nodes[0]!.data).toMatchObject({ actionIds: [], model3DOptions: { rigModel: "v3.0-20260909", rigType: "biped" } });
    expect(container.querySelector('[aria-label="Rig version: Rig v3"]')).not.toBeNull();
  }
});

it("keeps Meshy's previews and selection stable across catalog polling and identical connection updates", async () => {
  api.model3DOperations.mockImplementation(async () => structuredClone([{ ...MODEL_3D_MODELS[0]!, id: MODEL3D_CONNECTION_ID, name: "Meshy", operations: ["animate"] }]));
  api.model3DCatalog.mockResolvedValue({ models: [], providers: [{ provider: "cloud-hyper3d", providerName: "Hyper3D", state: "ready", cloud: { availability: "ready", userId: "user" } }] });
  api.animationActions.mockResolvedValue([{ id: 0, name: "Idle", category: "Daily", subCategory: "Idle", previewUrl: "https://cdn.test/idle.gif" }]);
  boardDisk.board.nodes = [{ id: "meshy", type: "animate-3d", title: "Original", position: { x: 0, y: 0 }, data: { actionIds: [], heightMeters: 1.7 } }];
  await openCanvas("asset-canvas");
  await act(async () => captured.props!.onNodesChange!([{ id: "meshy", type: "select", selected: true }]));
  await act(async () => [...container.querySelectorAll("button")].find((button) => button.textContent === "0 moves")!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.querySelector(".canvas-animation-picker-preview img")?.getAttribute("src")).toBe("https://cdn.test/idle.gif");
  expect(dialog.textContent).not.toContain("without visual previews");
  const preview = dialog.querySelector(".canvas-animation-picker-preview img");
  await act(async () => (dialog.querySelector(".canvas-animation-picker-grid > button") as HTMLButtonElement).click());
  expect(captured.props!.nodes[0]!.data.actionIds).toEqual([0]);
  await advance(30_000);
  expect(api.model3DCatalog).toHaveBeenCalledTimes(2);
  expect(api.model3DOperations).toHaveBeenCalledTimes(1);
  expect(api.animationActions).toHaveBeenCalledTimes(1);
  await act(async () => window.dispatchEvent(new Event("ohmygame-models-changed")));
  expect(api.model3DOperations).toHaveBeenCalledTimes(2);
  expect(api.animationActions).toHaveBeenCalledTimes(1);
  expect(dialog.querySelector(".canvas-animation-picker-preview img")).toBe(preview);
  expect(captured.props!.nodes[0]!.data.actionIds).toEqual([0]);
});

it("polls cloud state only while visible and signed in, without overlapping catalog requests", async () => {
  const cloudCatalog = { models: [], providers: [{ provider: "cloud-hyper3d", providerName: "Hyper3D", state: "ready", cloud: { availability: "ready", userId: "user" } }] };
  api.model3DCatalog.mockResolvedValue(cloudCatalog);
  await openCanvas("asset-canvas");
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  try {
    await advance(60_000);
    expect(api.model3DCatalog).toHaveBeenCalledTimes(1);
    let finish!: (value: typeof cloudCatalog) => void;
    api.model3DCatalog.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    visibility.mockReturnValue("visible");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(api.model3DCatalog).toHaveBeenCalledTimes(2);
    await advance(60_000);
    expect(api.model3DCatalog).toHaveBeenCalledTimes(2);
    await act(async () => finish(cloudCatalog));
    api.model3DCatalog.mockResolvedValue({ models: [], providers: [{ ...cloudCatalog.providers[0], cloud: { availability: "sign_in_required" } }] });
    await act(async () => window.dispatchEvent(new Event("ohmygame-models-changed")));
    const calls = api.model3DCatalog.mock.calls.length;
    await advance(60_000);
    expect(api.model3DCatalog).toHaveBeenCalledTimes(calls);
  } finally {
    visibility.mockRestore();
  }
});

it("does not poll local 3D configuration without a signed-in cloud provider", async () => {
  await openCanvas("asset-canvas");
  await advance(60_000);
  expect(api.model3DCatalog).toHaveBeenCalledTimes(1);
  expect(api.model3DOperations).toHaveBeenCalledTimes(1);
  await act(async () => window.dispatchEvent(new Event("ohmygame-models-changed")));
  expect(api.model3DCatalog).toHaveBeenCalledTimes(2);
  expect(api.model3DOperations).toHaveBeenCalledTimes(2);
});

it("reloads moves for connection and rig changes, ignores stale results and keeps playback options separate", async () => {
  const tripo = { provider: "tripo", id: MODEL3D_CONNECTION_ID };
  const meshy = { provider: "meshy", id: MODEL3D_CONNECTION_ID };
  api.model3DOperations.mockResolvedValue(["tripo", "meshy"].map((provider) => ({ ...MODEL_3D_MODELS.find((model) => model.provider === provider)!, id: MODEL3D_CONNECTION_ID, operations: ["animate"] })));
  boardDisk.board.nodes = [{ id: "animation", type: "animate-3d", title: "Original", position: { x: 0, y: 0 }, data: { model: tripo, actionIds: [], heightMeters: 1.7 } }];
  let finishOld!: (value: Array<{ id: number; name: string; category: string; subCategory: string }>) => void;
  api.animationActions.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }));
  await openCanvas("asset-canvas");
  await act(async () => captured.props!.onNodesChange!([{ id: "animation", type: "select", selected: true }]));
  await act(async () => [...container.querySelectorAll("button")].find((button) => button.textContent === "0 moves")!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  const change = (model: ModelRef, options?: Model3DOptions) => act(async () => {
    const data = captured.props!.nodes[0]!.data;
    (data.animateRuntime as { onChange: (data: unknown) => void }).onChange({ ...data, animateRuntime: undefined, animationModel: model, model3DOptions: options });
  });
  const options: Model3DOptions = { rigModel: "v2.5-20260210", rigType: "quadruped" };
  await change(tripo, options);
  expect(api.animationActions).toHaveBeenCalledTimes(2);
  expect(api.animationActions).toHaveBeenLastCalledWith(tripo, options);
  await act(async () => finishOld([{ id: 99, name: "Stale move", category: "Old", subCategory: "Old" }]));
  expect(dialog.textContent).toContain("Idle");
  expect(dialog.textContent).not.toContain("Stale move");
  await change(tripo, { ...options, animateInPlace: true });
  expect(api.animationActions).toHaveBeenCalledTimes(2);
  await change(meshy);
  expect(api.animationActions).toHaveBeenCalledTimes(3);
  expect(api.animationActions).toHaveBeenLastCalledWith(meshy, undefined);
});
async function openCanvas(type: "web-game" | "asset-canvas") {
  const storage = createCanvasBoardStorage({
    projectId: "p",
    boardId: "b",
    onConflict: vi.fn(),
    flushDocuments: async () => {},
  });
  await act(async () =>
    root.render(
      <CanvasBoardEditor
        project={{ id: "p", type } as ProjectState}
        storage={storage}
        documents={{ documents: [] } as unknown as CanvasDocuments}
        tables={{
          storage: new CanvasTableStorage("p"),
          open: vi.fn(),
          add: vi.fn(),
        }}
        assets={[]}
        onSaveReady={(save) => { canvasFlush = save; }}
        onSyncReady={(sync) => { canvasSync = sync; }}
        onSyncFailedChange={syncFailed}
      />,
    ),
  );
  expect(captured.props?.nodes[0]?.title).toBe("Original");
}
async function move(id: string) {
  await act(async () =>
    captured.props!.onNodesChange!([
      { id, type: "position", position: { x: 400, y: 400 } },
    ]),
  );
}
async function undo(redo = false) {
  await act(async () =>
    container.querySelector(".canvas-surface")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "z",
        metaKey: true,
        shiftKey: redo,
        bubbles: true,
      }),
    ),
  );
}

it.each(["web-game", "asset-canvas"] as const)(
  "keeps an Agent rename when moving a stale %s board",
  async (type) => {
    await openCanvas(type);
    boardDisk.board.nodes[0]!.title = "Agent title";
    boardDisk.revision = "agent-edit";
    await move("n");
    await advance(400);
    expect(api.saveBoard).toHaveBeenCalledTimes(2);
    expect(boardDisk.board.nodes[0]).toMatchObject({
      title: "Agent title",
      position: { x: 400, y: 400 },
    });
    await undo();
    await advance(400);
    expect(boardDisk.board.nodes[0]!.title).toBe("Agent title");
  },
);

it.each(["web-game", "asset-canvas"] as const)(
  "does not undo an Agent edit synced to a %s board",
  async (type) => {
    await openCanvas(type);
    await move("n");
    await advance(400);
    boardDisk.board.nodes[0]!.title = "Agent title";
    boardDisk.revision = "agent-edit";
    await changed("board");
    expect(captured.props!.nodes[0]!.title).toBe("Agent title");
    await advance(400);
    await undo();
    await advance(400);
    expect(boardDisk.board.nodes[0]!.title).toBe("Agent title");
  },
);

it("still undoes local canvas edits when no external content changed", async () => {
  await openCanvas("web-game");
  await move("n");
  await advance(500);
  await undo();
  await advance(400);
  expect(boardDisk.board.nodes[0]!.position).toEqual({ x: 0, y: 0 });
});

it("can flush an already saved canvas after a failed background sync without showing a toast", async () => {
  await openCanvas("asset-canvas");
  await advance(400);
  const writes = api.saveBoard.mock.calls.length;
  api.getBoard.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await changed("board");
  expect(syncFailed).toHaveBeenLastCalledWith(true);
  expect(container.querySelector(".canvas-notice")).toBeNull();
  await act(async () => canvasFlush!());
  expect(api.saveBoard).toHaveBeenCalledTimes(writes);
  await act(async () => canvasSync!());
  expect(syncFailed).toHaveBeenLastCalledWith(false);
});

it("flushes an edit immediately before the autosave debounce", async () => {
  await openCanvas("asset-canvas");
  await move("n");
  await act(async () => canvasFlush!());
  expect(boardDisk.board.nodes[0]!.position).toEqual({ x: 400, y: 400 });
});

it("keeps the failed-save notice through a sync and clears it after a successful retry", async () => {
  await openCanvas("asset-canvas");
  api.saveBoard.mockRejectedValueOnce(new Error("Disk unavailable"));
  await move("n"); await advance(400);
  const saveNotice = () => container.querySelector<HTMLElement>(".canvas-notice.is-error")!;
  expect(saveNotice().textContent).toContain("Could not save canvas");
  expect(saveNotice().querySelector('[aria-label="Dismiss notice"]')).toBeNull();
  await changed("board");
  const retry = [...saveNotice().querySelectorAll("button")].find((button) => button.textContent === "Retry save")!;
  api.saveBoard.mockRejectedValueOnce(new Error("Still unavailable"));
  await act(async () => retry.click());
  expect(saveNotice().textContent).toContain("Still unavailable");
  await act(async () => retry.click());
  expect(saveNotice()).toBeNull();
  expect(boardDisk.board.nodes[0]!.position).toEqual({ x: 400, y: 400 });
});

it("keeps the Agent version when the canvas changes the same field during a save retry", async () => {
  await openCanvas("web-game");
  boardDisk.board.nodes[0]!.title = "Agent title";
  boardDisk.revision = "agent-edit";
  let rejectSave!: (cause: Error) => void;
  api.saveBoard.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectSave = reject;
      }),
  );
  await move("n");
  await advance(400);
  expect(api.saveBoard).toHaveBeenCalledTimes(1);
  await act(async () =>
    captured.props!.onNodesChange!([
      {
        id: "n",
        type: "replace",
        item: { ...captured.props!.nodes[0]!, title: "Local title" },
      },
    ]),
  );
  await act(async () => rejectSave(new ApiError("The board changed", 409)));
  await advance(400);
  expect(boardDisk.board.nodes[0]!.title).toBe("Agent title");
  expect(
    JSON.parse(localStorage.getItem("canvas-board:p:b")!).local.nodes[0].title,
  ).toBe("Local title");
});

it("waits for target board load on cross-board select, reports load errors separately, and recovers via reloadBoard", async () => {
  vi.useRealTimers();
  const board2: CanvasBoardDetail = {
    revision: "b2-0",
    board: {
      ...createAssetCanvasDocument(),
      id: "b2",
      nodes: [
        { id: "n2-a", type: "text", title: "Shot 1", position: { x: 0, y: 0 }, data: { text: "A", instruction: "" } },
        { id: "n2-b", type: "text", title: "Shot 2", position: { x: 200, y: 0 }, data: { text: "B", instruction: "" } },
        { id: "n2-c", type: "text", title: "Shot 3", position: { x: 400, y: 0 }, data: { text: "C", instruction: "" } },
      ],
      editorLayout: {
        version: 1,
        nodes: { "n2-a": { x: 0, y: 0 }, "n2-b": { x: 200, y: 0 }, "n2-c": { x: 400, y: 0 } },
        viewport: { x: 0, y: 0, zoom: 1 },
        view: "canvas",
      },
    },
  };
  workspaceDisk.boards = [{ id: "b", name: "Main" }, { id: "b2", name: "Scene 2" }];
  let resolveBoard2!: (detail: CanvasBoardDetail) => void;
  let notifyBoard2Requested!: () => void;
  const board2Requested = new Promise<void>((resolve) => { notifyBoard2Requested = resolve; });
  let board2Deferred = true;
  let failBoard2 = false;
  let board2Calls = 0;
  api.getBoard.mockImplementation(async (_projectId?: string, boardId?: string) => {
    if (boardId === "b2") {
      board2Calls += 1;
      if (board2Deferred) {
        board2Deferred = false;
        notifyBoard2Requested();
        return new Promise<CanvasBoardDetail>((resolve) => { resolveBoard2 = resolve; });
      }
      if (failBoard2) {
        throw new Error("Local canvas service timed out");
      }
      return structuredClone(board2);
    }
    return structuredClone(boardDisk);
  });

  let canvasCtrl: Parameters<NonNullable<ComponentProps<typeof CanvasWorkspace>["onControllerReady"]>>[0];
  await act(async () => root.render(
    <CanvasWorkspace
      project={{ id: "p", type: "asset-canvas" } as ProjectState}
      onControllerReady={(ctrl) => { canvasCtrl = ctrl; }}
    />,
  ));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
  expect(canvasCtrl?.getState()).toMatchObject({ activeBoardId: "b", loadStatus: "ready" });

  // Switch from board "b" -> "b2" and select all 3 nodes while board "b2" is still loading asynchronously.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  const selectPromise = canvasCtrl!.select({ boardId: "b2", nodeIds: ["n2-a", "n2-b", "n2-c"] });
  // Wait deterministically for board "b2" to request its load instead of a fixed timer.
  await board2Requested;
  expect(board2Calls).toBe(1);
  resolveBoard2(structuredClone(board2));
  const selected = await selectPromise;
  expect(selected.missingNodeIds).toBeUndefined();
  expect(selected.canvas).toMatchObject({
    activeBoardId: "b2",
    loadStatus: "ready",
    selectedNodeIds: ["n2-a", "n2-b", "n2-c"],
  });

  // Trigger a failing reload -> select must report a load error, NOT missingNodeIds.
  failBoard2 = true;
  await expect(canvasCtrl!.reloadBoard("b2")).rejects.toThrow(/timed out/i);
  expect(canvasCtrl!.getState()).toMatchObject({ activeBoardId: "b2", loadStatus: "error" });
  await expect(canvasCtrl!.select({ boardId: "b2", nodeIds: ["n2-a"] })).rejects.toThrow(/failed to load/i);

  // Calling reloadBoard recovers cleanly once the backend responds.
  failBoard2 = false;
  const recovered = await canvasCtrl!.reloadBoard("b2");
  expect(recovered).toMatchObject({ activeBoardId: "b2", loadStatus: "ready" });
  const afterRecover = await canvasCtrl!.select({ boardId: "b2", nodeIds: ["n2-a", "n2-c"] });
  expect(afterRecover.missingNodeIds).toBeUndefined();
  expect(afterRecover.canvas?.selectedNodeIds).toEqual(["n2-a", "n2-c"]);

  // Cross-board reload onto a slowly loading board with a local recovery draft must wait for initial load
  // before evaluating abort-if-dirty / save-first (never reporting ready prematurely while offline).
  await canvasCtrl!.select({ boardId: "b" });
  const { id: _b2Id, ...b2BaseDoc } = structuredClone(board2.board);
  const b2DraftDoc = structuredClone(b2BaseDoc);
  b2DraftDoc.nodes[0]!.position = { x: 610, y: 40 };
  b2DraftDoc.editorLayout.nodes["n2-a"] = { x: 610, y: 40 };
  localStorage.setItem("canvas-board:p:b2", JSON.stringify({ base: b2BaseDoc, local: b2DraftDoc }));
  const prevGetBoard = api.getBoard.getMockImplementation()!;
  api.getBoard.mockImplementation(async (_projectId?: string, boardId?: string) => {
    if (boardId === "b2") {
      await new Promise((resolve) => setTimeout(resolve, 120));
      return structuredClone(board2);
    }
    return structuredClone(boardDisk);
  });
  await expect(canvasCtrl!.reloadBoard("b2", { unsavedChanges: "abort-if-dirty" })).rejects.toThrow(/unsaved/i);
  await canvasCtrl!.select({ boardId: "b" });
  const prevSaveBoard = api.saveBoard.getMockImplementation()!;
  api.saveBoard.mockRejectedValueOnce(new Error("Offline during cross-board save-first"));
  await expect(canvasCtrl!.reloadBoard("b2", { unsavedChanges: "save-first" })).rejects.toThrow(/Offline during cross-board/i);
  api.saveBoard.mockImplementation(prevSaveBoard);
  api.getBoard.mockImplementation(prevGetBoard);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

it("protects unsaved canvas edits during reloadBoard across abort-if-dirty, save-first, and discard policies", async () => {
  vi.useRealTimers();
  let canvasCtrl: Parameters<NonNullable<ComponentProps<typeof CanvasWorkspace>["onControllerReady"]>>[0];
  await act(async () => root.render(
    <CanvasWorkspace
      project={{ id: "p", type: "asset-canvas" } as ProjectState}
      onControllerReady={(ctrl) => { canvasCtrl = ctrl; }}
    />,
  ));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
  expect(canvasCtrl?.getState()).toMatchObject({ activeBoardId: "b", loadStatus: "ready" });

  // Edit node position and title WITHOUT waiting for the 350ms autosave debounce.
  await act(async () => {
    captured.props!.onNodesChange!([
      { id: "n", type: "position", position: { x: 400, y: 120 } },
      { id: "n", type: "replace", item: { ...captured.props!.nodes[0]!, position: { x: 400, y: 120 }, title: "Edited title" } },
    ]);
  });
  expect(api.saveBoard).not.toHaveBeenCalled();

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  // 1. abort-if-dirty refuses without overwriting or saving.
  await expect(canvasCtrl!.reloadBoard("b", { unsavedChanges: "abort-if-dirty" })).rejects.toThrow(/unsaved/i);
  expect(api.saveBoard).not.toHaveBeenCalled();
  expect(captured.props!.nodes[0]!.position.x).toBe(400);

  // 2. save-first (default) flushes unsaved edits to disk BEFORE reloading, preserving X=400 & Edited title.
  const savedReload = await canvasCtrl!.reloadBoard("b");
  expect(savedReload).toMatchObject({ activeBoardId: "b", loadStatus: "ready" });
  expect(api.saveBoard).toHaveBeenCalledTimes(1);
  expect(boardDisk.board.nodes[0]!.position.x).toBe(400);
  expect(boardDisk.board.nodes[0]!.title).toBe("Edited title");
  expect(captured.props!.nodes[0]!.position.x).toBe(400);

  // 3. discard explicitly abandons pending local edits and restores disk version (X=400).
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(async () => {
    captured.props!.onNodesChange!([{ id: "n", type: "position", position: { x: 800, y: 200 } }]);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  const discarded = await canvasCtrl!.reloadBoard("b", { unsavedChanges: "discard" });
  expect(discarded).toMatchObject({ activeBoardId: "b", loadStatus: "ready" });
  expect(api.saveBoard).toHaveBeenCalledTimes(1);
  expect(captured.props!.nodes[0]!.position.x).toBe(400);

  // 4. Concurrent edits arriving WHILE save-first reload is flushing must NOT be lost.
  let resolveFirstSave!: (detail: CanvasBoardDetail) => void;
  let notifyFirstSaveStarted!: () => void;
  const firstSaveStarted = new Promise<void>((resolve) => { notifyFirstSaveStarted = resolve; });
  let saveCalls = 0;
  const originalSaveImpl = api.saveBoard.getMockImplementation()!;
  api.saveBoard.mockImplementation((projectId: string, body: { board: CanvasBoardDetail["board"]; revision: string }) => {
    saveCalls += 1;
    if (saveCalls === 1) {
      notifyFirstSaveStarted();
      return new Promise<CanvasBoardDetail>((resolve) => {
        resolveFirstSave = resolve;
      });
    }
    return originalSaveImpl(projectId, body);
  });

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(async () => {
    captured.props!.onNodesChange!([{ id: "n", type: "position", position: { x: 500, y: 120 } }]);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  const concurrentReload = canvasCtrl!.reloadBoard("b");
  await firstSaveStarted;
  // User edits node AGAIN to X=800 + "Second title" while save #1 (X=500) is still in flight.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(async () => {
    captured.props!.onNodesChange!([
      { id: "n", type: "position", position: { x: 800, y: 240 } },
      { id: "n", type: "replace", item: { ...captured.props!.nodes[0]!, position: { x: 800, y: 240 }, title: "Second title" } },
    ]);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  // Complete save #1 (disk now has X=500); reload must detect dirty X=800 and flush save #2 BEFORE reloading!
  boardDisk = { revision: "b-concurrent-1", board: { ...boardDisk.board, nodes: [{ ...boardDisk.board.nodes[0]!, position: { x: 500, y: 120 } }], editorLayout: { ...boardDisk.board.editorLayout, nodes: { n: { x: 500, y: 120 } } } } };
  resolveFirstSave(structuredClone(boardDisk));
  const afterConcurrent = await concurrentReload;
  expect(afterConcurrent).toMatchObject({ activeBoardId: "b", loadStatus: "ready" });
  expect(saveCalls).toBe(2);
  expect(boardDisk.board.nodes[0]!.position.x).toBe(800);
  expect(boardDisk.board.nodes[0]!.title).toBe("Second title");
  expect(captured.props!.nodes[0]!.position.x).toBe(800);
  api.saveBoard.mockImplementation(originalSaveImpl);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

it("marks recovered local board drafts as dirty and clears conflict state after discard reload", async () => {
  vi.useRealTimers();
  const baseCanvas = structuredClone(boardDisk.board);
  const { id: _baseId, ...baseDoc } = baseCanvas;
  const draftDoc = structuredClone(baseDoc);
  draftDoc.nodes[0]!.position = { x: 320, y: 90 };
  draftDoc.editorLayout.nodes.n = { x: 320, y: 90 };
  localStorage.setItem("canvas-board:p:b", JSON.stringify({ base: baseDoc, local: draftDoc }));

  let canvasCtrl: Parameters<NonNullable<ComponentProps<typeof CanvasWorkspace>["onControllerReady"]>>[0];
  await act(async () => root.render(
    <CanvasWorkspace
      project={{ id: "p", type: "asset-canvas" } as ProjectState}
      onControllerReady={(ctrl) => { canvasCtrl = ctrl; }}
    />,
  ));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
  expect(canvasCtrl?.getState()).toMatchObject({ activeBoardId: "b", loadStatus: "ready" });
  expect(captured.props!.nodes[0]!.position.x).toBe(320);

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  // Recovered draft must be recognized as dirty by abort-if-dirty.
  await expect(canvasCtrl!.reloadBoard("b", { unsavedChanges: "abort-if-dirty" })).rejects.toThrow(/unsaved/i);
  // Default save-first must flush the recovered draft to disk.
  await canvasCtrl!.reloadBoard("b");
  expect(boardDisk.board.nodes[0]!.position.x).toBe(320);

  // Trigger a true 409 board conflict, resolve it via discard reload, and verify a subsequent default reload succeeds without stale conflict.
  const remoteChanged = structuredClone(boardDisk);
  remoteChanged.revision = "b-remote-conflict";
  remoteChanged.board.nodes[0]!.title = "Remote title";
  boardDisk = remoteChanged;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(async () => {
    captured.props!.onNodesChange!([
      { id: "n", type: "replace", item: { ...captured.props!.nodes[0]!, title: "Conflicting local title" } },
    ]);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  await expect(canvasCtrl!.reloadBoard("b")).rejects.toThrow();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await expect(canvasCtrl!.reloadBoard("b")).rejects.toThrow(/conflict/i);
  const afterDiscard = await canvasCtrl!.reloadBoard("b", { unsavedChanges: "discard" });
  expect(afterDiscard).toMatchObject({ activeBoardId: "b", loadStatus: "ready" });
  expect(captured.props!.nodes[0]!.title).toBe("Remote title");
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Next default reload must NOT falsely report an unresolved conflict.
  const afterFollowUp = await canvasCtrl!.reloadBoard("b");
  expect(afterFollowUp).toMatchObject({ activeBoardId: "b", loadStatus: "ready" });

  // Immediate save-first retry after a transient network save failure must clear saveErrorRef synchronously and succeed.
  const normalSave = api.saveBoard.getMockImplementation()!;
  let failOnce = true;
  api.saveBoard.mockImplementation((projectId: string, body: { board: CanvasBoardDetail["board"]; revision: string }) => {
    if (failOnce) {
      failOnce = false;
      return Promise.reject(new Error("Temporary network failure"));
    }
    return normalSave(projectId, body);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(async () => {
    captured.props!.onNodesChange!([{ id: "n", type: "position", position: { x: 450, y: 120 } }]);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  await expect(canvasCtrl!.reloadBoard("b")).rejects.toThrow(/Temporary network failure/i);
  // Immediately retry within 10ms without waiting for a React render cycle.
  const retried = await canvasCtrl!.reloadBoard("b");
  expect(retried).toMatchObject({ activeBoardId: "b", loadStatus: "ready" });
  expect(boardDisk.board.nodes[0]!.position.x).toBe(450);

  // In-flight autosave followed by discard reload must NOT let the delayed 409 response overwrite external edits!
  let rejectInFlightSave!: (err: Error) => void;
  let notifyInFlightStarted!: () => void;
  const inFlightStarted = new Promise<void>((resolve) => { notifyInFlightStarted = resolve; });
  let interceptNextSave = true;
  api.saveBoard.mockImplementation((projectId: string, body: { board: CanvasBoardDetail["board"]; revision: string }) => {
    if (interceptNextSave) {
      interceptNextSave = false;
      notifyInFlightStarted();
      return new Promise<CanvasBoardDetail>((_resolve, reject) => { rejectInFlightSave = reject; });
    }
    return normalSave(projectId, body);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(async () => {
    captured.props!.onNodesChange!([
      { id: "n", type: "position", position: { x: 900, y: 300 } },
      { id: "n", type: "replace", item: { ...captured.props!.nodes[0]!, position: { x: 900, y: 300 }, title: "Stale local" } },
    ]);
  });
  // Wait for 350ms autosave debounce to start save in flight.
  await inFlightStarted;
  // External editor updates disk to "External winner" at X=0 while local save is still in flight.
  boardDisk = {
    revision: "b-external-winner",
    board: {
      ...boardDisk.board,
      nodes: [{ ...boardDisk.board.nodes[0]!, position: { x: 0, y: 0 }, title: "External winner" }],
      editorLayout: { ...boardDisk.board.editorLayout, nodes: { n: { x: 0, y: 0 } } },
    },
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  const discardPromise = canvasCtrl!.reloadBoard("b", { unsavedChanges: "discard" });
  await new Promise((resolve) => setTimeout(resolve, 25));
  rejectInFlightSave(new ApiError("The board changed", 409));
  const afterDiscardInFlight = await discardPromise;
  expect(afterDiscardInFlight).toMatchObject({ activeBoardId: "b", loadStatus: "ready" });
  expect(boardDisk.board.nodes[0]!.title).toBe("External winner");
  expect(boardDisk.board.nodes[0]!.position.x).toBe(0);
  expect(captured.props!.nodes[0]!.title).toBe("External winner");
  api.saveBoard.mockImplementation(normalSave);

  // 409 three-way merge followed by network error on retry must NOT advance shared `base` and overwrite external edits on the next save!
  const remoteRenamed = structuredClone(boardDisk);
  remoteRenamed.revision = "b-remote-renamed";
  remoteRenamed.board.nodes[0]!.title = "External preserved";
  boardDisk = remoteRenamed;
  let saveAttempt = 0;
  api.saveBoard.mockImplementation((projectId: string, body: { board: CanvasBoardDetail["board"]; revision: string }) => {
    saveAttempt += 1;
    if (saveAttempt === 1) return Promise.reject(new ApiError("The board changed", 409));
    if (saveAttempt === 2) return Promise.reject(new Error("Transient network drop after merge"));
    return normalSave(projectId, body);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(async () => {
    captured.props!.onNodesChange!([{ id: "n", type: "position", position: { x: 420, y: 80 } }]);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  await expect(canvasCtrl!.reloadBoard("b")).rejects.toThrow(/Transient network drop/i);
  // Network recovers -> retry reload must preserve BOTH local position (420) AND remote title ("External preserved").
  const afterMergeRetry = await canvasCtrl!.reloadBoard("b");
  expect(afterMergeRetry).toMatchObject({ activeBoardId: "b", loadStatus: "ready" });
  expect(boardDisk.board.nodes[0]!.position.x).toBe(420);
  expect(boardDisk.board.nodes[0]!.title).toBe("External preserved");
  api.saveBoard.mockImplementation(normalSave);

  // Immediate discard before 350ms autosave under a slow 150ms load must NOT trigger cleanup save or overwrite disk!
  const prevSaveCalls = api.saveBoard.mock.calls.length;
  const origGetBoard = api.getBoard.getMockImplementation()!;
  api.getBoard.mockImplementation(async (projectId?: string, boardId?: string) => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    return origGetBoard(projectId, boardId);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(async () => {
    captured.props!.onNodesChange!([
      { id: "n", type: "position", position: { x: 777, y: 111 } },
      { id: "n", type: "replace", item: { ...captured.props!.nodes[0]!, position: { x: 777, y: 111 }, title: "Should be discarded" } },
    ]);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  const afterSlowDiscard = await canvasCtrl!.reloadBoard("b", { unsavedChanges: "discard" });
  expect(afterSlowDiscard).toMatchObject({ activeBoardId: "b", loadStatus: "ready" });
  expect(api.saveBoard.mock.calls.length).toBe(prevSaveCalls);
  expect(boardDisk.board.nodes[0]!.position.x).toBe(420);
  expect(boardDisk.board.nodes[0]!.title).toBe("External preserved");
  expect(captured.props!.nodes[0]!.title).toBe("External preserved");
  api.getBoard.mockImplementation(origGetBoard);

  // Queued autosave #2 (X=800) behind an in-flight save #1 (X=400) followed by discard must NOT issue a second save or leave X=800 in localStorage!
  let resolveSlowSave!: (value: CanvasBoardDetail) => void;
  let notifySlowSaveStarted!: () => void;
  const slowSaveStarted = new Promise<void>((resolve) => { notifySlowSaveStarted = resolve; });
  let slowSaveCallCount = 0;
  api.saveBoard.mockImplementation((projectId: string, body: { board: CanvasBoardDetail["board"]; revision: string }) => {
    slowSaveCallCount += 1;
    if (slowSaveCallCount === 1) {
      notifySlowSaveStarted();
      return new Promise<CanvasBoardDetail>((resolve) => { resolveSlowSave = resolve; });
    }
    return normalSave(projectId, body);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(async () => {
    captured.props!.onNodesChange!([{ id: "n", type: "position", position: { x: 400, y: 80 } }]);
  });
  // Wait for save #1 (X=400) to enter network flight.
  await slowSaveStarted;
  // Move to X=800 and let autosave debounce (350ms) queue save #2 behind save #1.
  await act(async () => {
    captured.props!.onNodesChange!([{ id: "n", type: "position", position: { x: 800, y: 80 } }]);
  });
  await new Promise((resolve) => setTimeout(resolve, 420));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  const queuedDiscardPromise = canvasCtrl!.reloadBoard("b", { unsavedChanges: "discard" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Release save #1 (server accepted X=400).
  const firstAccepted = structuredClone(boardDisk);
  firstAccepted.revision = "b-first-accepted";
  firstAccepted.board.nodes[0]!.position = { x: 400, y: 80 };
  firstAccepted.board.editorLayout.nodes.n = { x: 400, y: 80 };
  boardDisk = firstAccepted;
  resolveSlowSave(firstAccepted);
  const afterQueuedDiscard = await queuedDiscardPromise;
  expect(afterQueuedDiscard).toMatchObject({ activeBoardId: "b", loadStatus: "ready" });
  expect(slowSaveCallCount).toBe(1);
  expect(boardDisk.board.nodes[0]!.position.x).toBe(400);
  expect(captured.props!.nodes[0]!.position.x).toBe(400);
  expect(localStorage.getItem("canvas-board:p:b")).toBeNull();
  api.saveBoard.mockImplementation(normalSave);

  // Queued save deduplication: X=400 (in-flight) -> X=800 (queued) -> X=1200 (submits 1200) -> move back to X=800
  // must NOT skip saving X=800 as a stale duplicate of the superseded queued JSON!
  let resolveDedupSave1!: (value: CanvasBoardDetail) => void;
  let notifyDedupSave1!: () => void;
  const dedupSave1Started = new Promise<void>((resolve) => { notifyDedupSave1 = resolve; });
  let dedupSaveCount = 0;
  api.saveBoard.mockImplementation((projectId: string, body: { board: CanvasBoardDetail["board"]; revision: string }) => {
    dedupSaveCount += 1;
    if (dedupSaveCount === 1) {
      notifyDedupSave1();
      return new Promise<CanvasBoardDetail>((resolve) => { resolveDedupSave1 = resolve; });
    }
    return normalSave(projectId, body);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(async () => {
    captured.props!.onNodesChange!([{ id: "n", type: "position", position: { x: 405, y: 80 } }]);
  });
  await dedupSave1Started;
  // Move to 800, wait for autosave #2 to enqueue with serialized=800.
  await act(async () => {
    captured.props!.onNodesChange!([{ id: "n", type: "position", position: { x: 800, y: 80 } }]);
  });
  await new Promise((resolve) => setTimeout(resolve, 420));
  // Move to 1200 before save #1 finishes so save #2 actually submits X=1200!
  await act(async () => {
    captured.props!.onNodesChange!([{ id: "n", type: "position", position: { x: 1200, y: 80 } }]);
  });
  const accepted405 = structuredClone(boardDisk);
  accepted405.revision = "b-dedup-405";
  accepted405.board.nodes[0]!.position = { x: 405, y: 80 };
  accepted405.board.editorLayout.nodes.n = { x: 405, y: 80 };
  boardDisk = accepted405;
  resolveDedupSave1(accepted405);
  await vi.waitFor(() => expect(boardDisk.board.nodes[0]!.position.x).toBe(1200));
  // Now move BACK to X=800 and save-first reload -> X=800 MUST land on disk!
  await act(async () => {
    captured.props!.onNodesChange!([{ id: "n", type: "position", position: { x: 800, y: 80 } }]);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  await canvasCtrl!.reloadBoard("b");
  expect(boardDisk.board.nodes[0]!.position.x).toBe(800);
  expect(dedupSaveCount).toBeGreaterThanOrEqual(3);
  api.saveBoard.mockImplementation(normalSave);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
