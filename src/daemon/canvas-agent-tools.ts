import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { ASSET_CANVAS_SCHEMA, MAX_ASSET_CANVAS_NODES } from "../shared/asset-canvas-schema.js";
import { applyCanvasBoardPatch, layoutCanvasBoard } from "../shared/canvas-auto-layout.js";
import { GAME_DESIGN_SCHEMA } from "../shared/canvas-document-schema.js";
import { CANVAS_TABLE_SCHEMA } from "../shared/canvas-table.js";
import { isCanvasBoard } from "../shared/canvas-workspace.js";
import { AGENT_REASONING_LEVELS, type AssetCanvasEdge, type AssetCanvasTextGenerationRequest } from "../shared/contracts.js";
import { CanvasError, type CanvasStore } from "./canvas-workspace.js";
import type { ProjectWrites } from "./project-writes.js";

const exact = { additionalProperties: false };
const id = Type.String({ pattern: "^[a-zA-Z0-9_-]{1,100}$" });
const nodeId = Type.String({ minLength: 1, maxLength: 120 });
const title = Type.String({ maxLength: 200 });
const boardName = Type.String({ minLength: 1, maxLength: 120 });
const revision = Type.String({ pattern: "^[a-f0-9]{64}$", description: "The current revision returned by the corresponding get tool." });
const boardInput = Type.Object({
  id,
  version: Type.Literal(1),
  viewport: Type.Unsafe(ASSET_CANVAS_SCHEMA.properties.viewport),
  nodes: Type.Array(Type.Object({
    id: nodeId,
    type: Type.String({ minLength: 1, maxLength: 100 }),
    position: Type.Object({ x: Type.Number(), y: Type.Number() }, exact),
    data: Type.Record(Type.String(), Type.Unknown()),
  }, { additionalProperties: true }), { maxItems: MAX_ASSET_CANVAS_NODES }),
  edges: Type.Unsafe(ASSET_CANVAS_SCHEMA.properties.edges),
  editorLayout: Type.Record(Type.String(), Type.Unknown(), { description: "Keep the editor layout from get_canvas_board, including node positions." }),
}, { ...exact, description: "The hydrated board returned by get_canvas_board. The Canvas service validates all node and reference rules." });
const result = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: {} });

export type CanvasDraftGenerator = (input: AssetCanvasTextGenerationRequest & {
  target?: { type: "document" | "table"; id: string; revision: string };
}, signal?: AbortSignal) => Promise<unknown>;

export function createCanvasAgentTools(projectId: string, store: CanvasStore, writes?: Pick<ProjectWrites, "write">, generateDraft?: CanvasDraftGenerator): ToolDefinition[] {
  const save = async <T>(signal: AbortSignal | undefined, operation: () => Promise<T>) => {
    signal?.throwIfAborted();
    return result(await (writes ? writes.write(projectId, operation, signal) : operation()));
  };

  return [
    defineTool({
      name: "get_canvas_workspace",
      label: "List Canvas workspace contents",
      description: "List the current project's boards, documents and tables with their IDs and order. Use the corresponding get tools for contents and revisions. Set includeAssets to list registered Canvas asset IDs and project-relative paths. An uninitialized project returns initialized false; use canvas_initialize to create its Canvas.",
      parameters: Type.Object({ includeAssets: Type.Optional(Type.Boolean()) }, exact),
      execute: async (_id, { includeAssets }) => result(await store.overview(projectId, includeAssets)),
    }),
    defineTool({
      name: "get_canvas_board",
      label: "Read Canvas board",
      description: "Read one board with its node settings, connections, positions and revision. Find board IDs with get_canvas_workspace.",
      parameters: Type.Object({ boardId: id }, exact),
      execute: async (_id, { boardId }) => result(await store.board(projectId, boardId, { migrateMedia: false })),
    }),
    defineTool({
      name: "save_canvas_board",
      label: "Save Canvas board edits",
      description: "Save the edited board at its current revision. Keep existing IDs and omitted-from-the-task nodes, links and editor layout. Use register_canvas_asset for project media and update any dependencies when removing a node. A concurrent edit requires reading the board again.",
      parameters: Type.Object({ board: boardInput, revision }, exact),
      execute: async (_id, input, signal) => {
        if (!isCanvasBoard(input.board)) throw new CanvasError("Invalid Canvas board. Start from the board returned by get_canvas_board and preserve the required node and layout fields.");
        const board = input.board;
        return save(signal, () => store.saveBoard(projectId, board, input.revision));
      },
    }),
    defineTool({
      name: "patch_canvas_board",
      label: "Patch Canvas board",
      description: "Apply incremental edits to a Canvas board at its current revision: add, update, or remove specific nodes and edges without sending the full board JSON. Newly added nodes without a position are placed automatically; updateNodes shallow-merges data by default (set mergeData: false to replace data).",
      parameters: Type.Object({
        boardId: id,
        revision,
        addNodes: Type.Optional(Type.Array(Type.Object({
          id: nodeId,
          type: Type.String({ minLength: 1, maxLength: 100 }),
          position: Type.Optional(Type.Object({ x: Type.Number(), y: Type.Number() }, exact)),
          width: Type.Optional(Type.Number({ minimum: 40, maximum: 4000 })),
          height: Type.Optional(Type.Number({ minimum: 40, maximum: 4000 })),
          title: Type.Optional(Type.String({ maxLength: 200 })),
          description: Type.Optional(Type.String({ maxLength: 2000 })),
          parentId: Type.Optional(nodeId),
          data: Type.Record(Type.String(), Type.Unknown()),
        }, exact), { maxItems: MAX_ASSET_CANVAS_NODES })),
        updateNodes: Type.Optional(Type.Array(Type.Object({
          id: nodeId,
          position: Type.Optional(Type.Object({ x: Type.Number(), y: Type.Number() }, exact)),
          width: Type.Optional(Type.Union([Type.Number({ minimum: 40, maximum: 4000 }), Type.Null()])),
          height: Type.Optional(Type.Union([Type.Number({ minimum: 40, maximum: 4000 }), Type.Null()])),
          title: Type.Optional(Type.Union([Type.String({ maxLength: 200 }), Type.Null()])),
          description: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
          parentId: Type.Optional(Type.Union([nodeId, Type.Null()])),
          data: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
          mergeData: Type.Optional(Type.Boolean()),
        }, exact), { maxItems: MAX_ASSET_CANVAS_NODES })),
        removeNodes: Type.Optional(Type.Array(nodeId, { maxItems: MAX_ASSET_CANVAS_NODES })),
        addEdges: Type.Optional(Type.Array(Type.Object({
          id: nodeId,
          source: nodeId,
          target: nodeId,
          sourceHandle: Type.Optional(Type.String({ maxLength: 100 })),
          targetHandle: Type.Optional(Type.String({ maxLength: 100 })),
          label: Type.Optional(Type.String({ maxLength: 200 })),
        }, { additionalProperties: true }), { maxItems: 500 })),
        removeEdges: Type.Optional(Type.Array(nodeId, { maxItems: 500 })),
        viewport: Type.Optional(Type.Object({ x: Type.Number(), y: Type.Number(), zoom: Type.Number({ exclusiveMinimum: 0 }) }, exact)),
      }, exact),
      execute: async (_id, input, signal) => save(signal, async () => {
        const current = await store.board(projectId, input.boardId, { migrateMedia: false });
        if (current.revision !== input.revision) {
          throw new CanvasError("Canvas board changed since it was read. Call get_canvas_board and retry.", 409);
        }
        let patched: ReturnType<typeof applyCanvasBoardPatch>;
        try {
          patched = applyCanvasBoardPatch(current.board, {
            addNodes: input.addNodes,
            updateNodes: input.updateNodes,
            removeNodes: input.removeNodes,
            addEdges: input.addEdges as AssetCanvasEdge[] | undefined,
            removeEdges: input.removeEdges,
            viewport: input.viewport,
          });
        } catch (cause) {
          throw new CanvasError(cause instanceof Error ? cause.message : String(cause));
        }
        if (!isCanvasBoard(patched.board)) {
          throw new CanvasError("Patched Canvas board failed schema validation. Verify node types, required data fields, and asset references.");
        }
        const saved = await store.saveBoard(projectId, patched.board, input.revision);
        return {
          boardId: input.boardId,
          revision: saved.revision,
          addedNodes: patched.addedNodes,
          updatedNodes: patched.updatedNodes,
          removedNodes: patched.removedNodes,
          addedEdges: patched.addedEdges,
          removedEdges: patched.removedEdges,
          nodeCount: saved.board.nodes.length,
          edgeCount: saved.board.edges.length,
        };
      }),
    }),
    defineTool({
      name: "layout_canvas_board",
      label: "Auto-layout Canvas board",
      description: "Automatically arrange nodes on a Canvas board into a clean non-overlapping layered graph following node references and explicit edges. Omit nodeIds to arrange all top-level nodes.",
      parameters: Type.Object({
        boardId: id,
        revision,
        direction: Type.Optional(Type.Union([Type.Literal("horizontal"), Type.Literal("vertical")])),
        nodeIds: Type.Optional(Type.Array(nodeId, { minItems: 1, maxItems: MAX_ASSET_CANVAS_NODES })),
        gapX: Type.Optional(Type.Integer({ minimum: 24, maximum: 400 })),
        gapY: Type.Optional(Type.Integer({ minimum: 24, maximum: 400 })),
      }, exact),
      execute: async (_id, input, signal) => save(signal, async () => {
        const current = await store.board(projectId, input.boardId, { migrateMedia: false });
        if (current.revision !== input.revision) {
          throw new CanvasError("Canvas board changed since it was read. Call get_canvas_board and retry.", 409);
        }
        let laidOut: ReturnType<typeof layoutCanvasBoard>;
        try {
          laidOut = layoutCanvasBoard(current.board, {
            direction: input.direction,
            nodeIds: input.nodeIds,
            gapX: input.gapX,
            gapY: input.gapY,
          });
        } catch (cause) {
          throw new CanvasError(cause instanceof Error ? cause.message : String(cause));
        }
        const saved = await store.saveBoard(projectId, laidOut.board, input.revision);
        return {
          boardId: input.boardId,
          revision: saved.revision,
          laidOutCount: laidOut.laidOutIds.length,
          layerCount: laidOut.layerCount,
        };
      }),
    }),
    defineTool({
      name: "manage_canvas_boards",
      label: "Manage Canvas boards",
      description: "Create, rename, move or delete a board. A move of -1 or 1 moves it one place earlier or later. Delete only the board the user asked to remove, using its current revision from get_canvas_board. One board must remain. Returns the updated Canvas index.",
      parameters: Type.Object({ change: Type.Union([
        Type.Object({ type: Type.Literal("create"), name: boardName }, exact),
        Type.Object({ type: Type.Literal("rename"), boardId: id, name: boardName }, exact),
        Type.Object({ type: Type.Literal("move"), boardId: id, direction: Type.Union([Type.Literal(-1), Type.Literal(1)]) }, exact),
        Type.Object({ type: Type.Literal("delete"), boardId: id, revision }, exact),
      ]) }, exact),
      execute: async (_id, { change }, signal) => save(signal, () => store.changeBoards(projectId, change)),
    }),
    defineTool({
      name: "get_canvas_document",
      label: "Read Canvas document",
      description: "Read one document's title, Markdown and revision by ID. For the main document use the mainDocumentId returned by get_canvas_workspace.",
      parameters: Type.Object({ documentId: id }, exact),
      execute: async (_id, { documentId }) => {
        const detail = await store.read(projectId, documentId);
        if (!detail) throw new CanvasError("Document not found", 404);
        return result(detail);
      },
    }),
    defineTool({
      name: "create_canvas_document",
      label: "Create Canvas document",
      description: "Create a Markdown document and return its ID and revision. Add a document node using that ID to place it on a board.",
      parameters: Type.Object({ title }, exact),
      execute: async (_id, input, signal) => save(signal, () => store.createDocument(projectId, input.title)),
    }),
    defineTool({
      name: "save_canvas_document",
      label: "Save Canvas document",
      description: "Update a document's title and Markdown. Keep the ID and use the current revision from get_canvas_document.",
      parameters: Type.Object({ document: GAME_DESIGN_SCHEMA, revision }, exact),
      execute: async (_id, { document, revision }, signal) => save(signal, () => store.save(projectId, document, revision, document.id)),
    }),
    defineTool({
      name: "set_canvas_main_document",
      label: "Set the main design document",
      description: "Select a Canvas document as the main design document in a game project. Standalone Canvas projects use individual document nodes.",
      parameters: Type.Object({ documentId: id }, exact),
      execute: async (_id, { documentId }, signal) => save(signal, async () => {
        await store.setMainDocument(projectId, documentId);
        return { mainDocumentId: documentId };
      }),
    }),
    defineTool({
      name: "get_canvas_table",
      label: "Read Canvas table",
      description: "Read one Canvas table, including column definitions, row IDs, typed cell values and its revision.",
      parameters: Type.Object({ tableId: id }, exact),
      execute: async (_id, { tableId }) => result(await store.table(projectId, tableId)),
    }),
    defineTool({
      name: "create_canvas_table",
      label: "Create Canvas table",
      description: "Create a table with initial columns and return its ID and revision. Add a table node using that ID to place it on a board.",
      parameters: Type.Object({ title }, exact),
      execute: async (_id, input, signal) => save(signal, () => store.createTable(projectId, input.title)),
    }),
    defineTool({
      name: "save_canvas_table",
      label: "Save Canvas table",
      description: "Save a table's title, columns, rows and cells at its current revision. Keep the table ID. Reuse unchanged column and row IDs, and match cell values to their column types.",
      parameters: Type.Object({ table: CANVAS_TABLE_SCHEMA, revision }, exact),
      execute: async (_id, { table, revision }, signal) => save(signal, () => store.saveTable(projectId, table, revision)),
    }),
    ...(generateDraft ? [defineTool({
      name: "generate_canvas_text",
      label: "Generate a Canvas text draft",
      description: "Generate plain text or a candidate edit to a Canvas Markdown document or table using the project's language models. A target requires the current document or table revision. Review the result and use save_canvas_document or save_canvas_table to adopt it.",
      parameters: Type.Object({
        instruction: Type.String({ minLength: 1, maxLength: 12_000 }),
        target: Type.Optional(Type.Object({
          type: Type.Union([Type.Literal("document"), Type.Literal("table")]),
          id,
          revision: Type.String({ minLength: 1, maxLength: 100, description: "The current document or table revision." }),
        }, exact)),
        referenceSource: Type.Optional(Type.Object({ boardId: id, nodeId }, exact)),
        model: Type.Optional(Type.Object({
          provider: Type.String({ minLength: 1, maxLength: 100 }),
          id: Type.String({ minLength: 1, maxLength: 200 }),
        }, exact)),
        reasoningLevel: Type.Optional(Type.Union(AGENT_REASONING_LEVELS.map((level) => Type.Literal(level)))),
        nativeReasoningLevel: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
      }, exact),
      execute: async (_id, input, signal) => {
        signal?.throwIfAborted();
        const draft = await generateDraft(input, signal);
        signal?.throwIfAborted();
        return result(draft);
      },
    })] : []),
    defineTool({
      name: "register_canvas_asset",
      label: "Register project media on Canvas",
      description: "Register an existing project media file by its project-relative path. Returns the Canvas asset ID for an asset node or generation reference. A previously registered path keeps its ID.",
      parameters: Type.Object({ path: Type.String({ minLength: 1, maxLength: 4096 }) }, exact),
      execute: async (_id, input, signal) => save(signal, () => store.registerAsset(projectId, input.path)),
    }),
    defineTool({
      name: "insert_canvas_image",
      label: "Insert image into Canvas document",
      description: "Append a Markdown image reference for a registered Canvas image asset to the specified document. Returns the updated document and revision.",
      parameters: Type.Object({ documentId: id, assetId: nodeId }, exact),
      execute: async (_id, { documentId, assetId }, signal) => save(signal, () => store.insertAsset(projectId, documentId, assetId)),
    }),
    defineTool({
      name: "regenerate_canvas_from",
      label: "Regenerate a Canvas chain",
      description: "Start a new media generation from the specified board node, then run dependent media nodes whose inputs change. Use when the user asks for regeneration. Returns the first job and planned node IDs. Use list_canvas_jobs and get_canvas_job to monitor progress. For a chain that also generates text, generate its text with generate_canvas_text and save that result to the node before running downstream media nodes.",
      parameters: Type.Object({ boardId: id, nodeId }, exact),
      execute: async (_id, { boardId, nodeId }, signal) => save(signal, () => store.regenerateFrom(projectId, boardId, nodeId)),
    }),
  ];
}
