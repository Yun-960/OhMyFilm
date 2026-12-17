import { canvasNodeSourceIds } from "./canvas-chains.js";
import { canvasNodeLayout, isResizableCanvasNodeType, RESIZABLE_CANVAS_NODE_SIZES } from "./canvas-node-layout.js";
import { fitCanvasLayout, type CanvasBoard } from "./canvas-workspace.js";
import type { AssetCanvasEdge, AssetCanvasNode } from "./contracts.js";

const CONTENT_NODE_ESTIMATED_SIZES: Record<string, { width: number; height: number }> = {
  image: { width: 340, height: 340 },
  video: { width: 360, height: 360 },
  asset: { width: 300, height: 300 },
  "model-3d": { width: 340, height: 340 },
  "animate-3d": { width: 340, height: 340 },
  audio: { width: 320, height: 220 },
  file: { width: 300, height: 180 },
  plugin: { width: 340, height: 300 },
};

export interface CanvasBoardNodeAddition {
  id: string;
  type: string;
  position?: { x: number; y: number };
  width?: number;
  height?: number;
  title?: string;
  description?: string;
  parentId?: string;
  data: Record<string, unknown>;
}

export interface CanvasBoardNodeUpdate {
  id: string;
  position?: { x: number; y: number };
  width?: number | null;
  height?: number | null;
  title?: string | null;
  description?: string | null;
  parentId?: string | null;
  data?: Record<string, unknown>;
  /** Shallow-merges `data` into the existing node's `data` when true (default). Set false to replace `data`. */
  mergeData?: boolean;
}

export interface CanvasBoardPatch {
  addNodes?: readonly CanvasBoardNodeAddition[];
  updateNodes?: readonly CanvasBoardNodeUpdate[];
  removeNodes?: readonly string[];
  addEdges?: readonly AssetCanvasEdge[];
  removeEdges?: readonly string[];
  viewport?: { x: number; y: number; zoom: number };
}

export interface CanvasAutoLayoutOptions {
  direction?: "horizontal" | "vertical";
  nodeIds?: readonly string[];
  gapX?: number;
  gapY?: number;
  originX?: number;
  originY?: number;
}

/**
 * Applies incremental node, edge, and viewport updates to a Canvas board without
 * requiring callers to re-serialize untouched nodes.
 */
export function applyCanvasBoardPatch(board: CanvasBoard, patch: CanvasBoardPatch): {
  board: CanvasBoard;
  addedNodes: number;
  updatedNodes: number;
  removedNodes: number;
  addedEdges: number;
  removedEdges: number;
} {
  const removeSet = new Set(patch.removeNodes ?? []);
  const nodesById = new Map(board.nodes.map((node) => [node.id, node]));
  let removedNodes = 0;
  for (const id of removeSet) {
    if (nodesById.delete(id)) removedNodes += 1;
  }

  let updatedNodes = 0;
  for (const update of patch.updateNodes ?? []) {
    const existing = nodesById.get(update.id);
    if (!existing) throw new Error(`Canvas node not found: ${update.id}`);
    const next = { ...existing } as Record<string, unknown>;
    if (update.position !== undefined) next.position = { x: update.position.x, y: update.position.y };
    if (update.title !== undefined) {
      if (update.title === null) delete next.title;
      else next.title = update.title;
    }
    if (update.description !== undefined) {
      if (update.description === null) delete next.description;
      else next.description = update.description;
    }
    if (update.parentId !== undefined) {
      if (update.parentId === null) delete next.parentId;
      else next.parentId = update.parentId;
    }
    if (update.width !== undefined) {
      if (update.width === null) delete next.width;
      else if (isResizableCanvasNodeType(existing.type)) next.width = update.width;
      else throw new Error(`Node ${existing.id}: ${existing.type} nodes size to their content and cannot set width`);
    }
    if (update.height !== undefined) {
      if (update.height === null) delete next.height;
      else if (isResizableCanvasNodeType(existing.type)) next.height = update.height;
      else throw new Error(`Node ${existing.id}: ${existing.type} nodes size to their content and cannot set height`);
    }
    if (update.data !== undefined) {
      next.data = update.mergeData === false
        ? { ...update.data }
        : { ...(existing.data as Record<string, unknown>), ...update.data };
    }
    nodesById.set(update.id, next as unknown as AssetCanvasNode);
    updatedNodes += 1;
  }

  const additions = patch.addNodes ?? [];
  const autoPlacedIds = new Set<string>();
  let addedNodes = 0;
  for (const addition of additions) {
    if (nodesById.has(addition.id)) throw new Error(`Canvas node already exists: ${addition.id}`);
    const node: Record<string, unknown> = {
      id: addition.id,
      type: addition.type,
      position: addition.position ? { x: addition.position.x, y: addition.position.y } : { x: 0, y: 0 },
      data: { ...addition.data },
      ...(addition.title !== undefined ? { title: addition.title } : {}),
      ...(addition.description !== undefined ? { description: addition.description } : {}),
      ...(addition.parentId !== undefined ? { parentId: addition.parentId } : {}),
      ...(addition.width !== undefined ? { width: addition.width } : {}),
      ...(addition.height !== undefined ? { height: addition.height } : {}),
    };
    if (!addition.position) autoPlacedIds.add(addition.id);
    nodesById.set(addition.id, node as unknown as AssetCanvasNode);
    addedNodes += 1;
  }

  const survivingIds = new Set(nodesById.keys());
  let nodes = [...nodesById.values()].map((node) => cleanRemovedNodeReferences(node, survivingIds, removeSet));

  // Auto-place newly added nodes that omitted explicit positions using fitCanvasLayout.
  const baseLayoutNodes: CanvasBoard["editorLayout"]["nodes"] = Object.assign(Object.create(null));
  for (const node of nodes) {
    if (autoPlacedIds.has(node.id)) continue;
    baseLayoutNodes[node.id] = canvasNodeLayout(node);
  }
  const fittedLayout = fitCanvasLayout(nodes, {
    ...board.editorLayout,
    ...(patch.viewport ? { viewport: patch.viewport } : {}),
    nodes: baseLayoutNodes,
  });
  if (autoPlacedIds.size > 0) {
    nodes = nodes.map((node) => {
      if (!autoPlacedIds.has(node.id)) return node;
      const placed = fittedLayout.nodes[node.id]!;
      return {
        ...node,
        position: { x: placed.x, y: placed.y },
      };
    });
  }
  const finalLayoutNodes: CanvasBoard["editorLayout"]["nodes"] = Object.assign(Object.create(null));
  for (const node of nodes) finalLayoutNodes[node.id] = canvasNodeLayout(node);

  const removeEdgeSet = new Set(patch.removeEdges ?? []);
  const edgesById = new Map<string, AssetCanvasEdge>();
  let removedEdges = 0;
  for (const edge of board.edges) {
    if (removeEdgeSet.has(edge.id) || !survivingIds.has(edge.source) || !survivingIds.has(edge.target)) {
      removedEdges += 1;
      continue;
    }
    edgesById.set(edge.id, edge);
  }
  let addedEdges = 0;
  for (const edge of patch.addEdges ?? []) {
    if (!survivingIds.has(edge.source) || !survivingIds.has(edge.target)) {
      throw new Error(`Canvas edge ${edge.id} references an unknown node`);
    }
    if (!edgesById.has(edge.id)) addedEdges += 1;
    edgesById.set(edge.id, edge);
  }

  const editorViewport = patch.viewport ?? board.editorLayout.viewport;
  const nextBoard: CanvasBoard = {
    ...board,
    nodes,
    edges: [...edgesById.values()],
    editorLayout: {
      ...fittedLayout,
      viewport: editorViewport,
      nodes: finalLayoutNodes,
    },
  };
  return { board: nextBoard, addedNodes, updatedNodes, removedNodes, addedEdges, removedEdges };
}

function cleanRemovedNodeReferences(
  node: AssetCanvasNode,
  survivingIds: ReadonlySet<string>,
  removedIds: ReadonlySet<string>,
): AssetCanvasNode {
  if (removedIds.size === 0) return node;
  let updated = node;
  if (updated.parentId && !survivingIds.has(updated.parentId)) {
    const { parentId: _parent, ...rest } = updated;
    updated = rest as AssetCanvasNode;
  }
  const data = { ...(updated.data as Record<string, unknown>) };
  let dataChanged = false;
  if (Array.isArray(data.images)) {
    const filtered = (data.images as Array<{ type?: string; nodeId?: string }>).filter((ref) => ref.type === "library" || !ref.nodeId || survivingIds.has(ref.nodeId));
    if (filtered.length !== data.images.length) { data.images = filtered; dataChanged = true; }
  }
  if (Array.isArray(data.references)) {
    const filtered = (data.references as Array<{ type?: string; nodeId?: string }>).filter((ref) => ref.type === "library" || !ref.nodeId || survivingIds.has(ref.nodeId));
    if (filtered.length !== data.references.length) { data.references = filtered; dataChanged = true; }
  }
  if (data.source && typeof data.source === "object" && (data.source as { type?: string; nodeId?: string }).type === "node") {
    const sourceId = (data.source as { nodeId?: string }).nodeId;
    if (sourceId && !survivingIds.has(sourceId)) { delete data.source; dataChanged = true; }
  }
  if (data.promptSource && typeof data.promptSource === "object") {
    const promptId = (data.promptSource as { nodeId?: string }).nodeId;
    if (promptId && !survivingIds.has(promptId)) { delete data.promptSource; dataChanged = true; }
  }
  if (updated.type === "plugin" && data.inputs && typeof data.inputs === "object") {
    const nextInputs: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data.inputs as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        const filtered = (value as Array<{ type?: string; nodeId?: string }>).filter((ref) => ref.type === "library" || !ref.nodeId || survivingIds.has(ref.nodeId));
        if (filtered.length !== value.length) dataChanged = true;
        nextInputs[key] = filtered;
      } else {
        nextInputs[key] = value;
      }
    }
    if (dataChanged) data.inputs = nextInputs;
  }
  return dataChanged ? ({ ...updated, data } as AssetCanvasNode) : updated;
}

function estimatedNodeSize(node: AssetCanvasNode): { width: number; height: number } {
  const defaultSize = isResizableCanvasNodeType(node.type)
    ? RESIZABLE_CANVAS_NODE_SIZES[node.type]
    : (CONTENT_NODE_ESTIMATED_SIZES[node.type] ?? { width: 320, height: 260 });
  return {
    width: typeof node.width === "number" && node.width > 0 ? node.width : defaultSize.width,
    height: typeof node.height === "number" && node.height > 0 ? node.height : defaultSize.height,
  };
}

/**
 * Arranges Canvas board nodes into a clean layered DAG using both explicit edges
 * and derived node references (`images`, `references`, `promptSource`, `source`, `inputs`).
 * Top-level nodes are laid out by default while preserving grouped children's relative offsets.
 */
export function layoutCanvasBoard(board: CanvasBoard, options: CanvasAutoLayoutOptions = {}): {
  board: CanvasBoard;
  laidOutIds: string[];
  layerCount: number;
} {
  const direction = options.direction ?? "horizontal";
  const gapX = Math.max(24, Math.min(400, Math.round(options.gapX ?? 96)));
  const gapY = Math.max(24, Math.min(400, Math.round(options.gapY ?? 64)));
  const targetNodes = options.nodeIds?.length
    ? options.nodeIds.map((nodeId) => {
        const found = board.nodes.find((node) => node.id === nodeId);
        if (!found) throw new Error(`Canvas node not found: ${nodeId}`);
        return found;
      })
    : board.nodes.filter((node) => !node.parentId);

  if (!targetNodes.length) {
    return { board, laidOutIds: [], layerCount: 0 };
  }

  const targetIds = new Set(targetNodes.map((node) => node.id));
  const byId = new Map(targetNodes.map((node) => [node.id, node]));
  const parents = new Map<string, Set<string>>();
  const children = new Map<string, Set<string>>();
  for (const id of targetIds) {
    parents.set(id, new Set());
    children.set(id, new Set());
  }

  // Combine derived dependency references and explicit edges among the target nodes.
  const link = (from: string, to: string) => {
    if (from === to || !targetIds.has(from) || !targetIds.has(to)) return;
    children.get(from)!.add(to);
    parents.get(to)!.add(from);
  };
  for (const node of targetNodes) {
    for (const sourceId of canvasNodeSourceIds(node)) link(sourceId, node.id);
  }
  for (const edge of board.edges) {
    link(edge.source, edge.target);
  }

  // Assign topological layers (longest path from sources), breaking any cycles deterministically.
  const inDegree = new Map<string, number>();
  for (const id of targetIds) inDegree.set(id, parents.get(id)!.size);
  const layerOf = new Map<string, number>();
  const remaining = new Set(targetIds);
  const stableOrder = (ids: Iterable<string>) =>
    [...ids].sort((a, b) => {
      const na = byId.get(a)!;
      const nb = byId.get(b)!;
      return na.position.y - nb.position.y || na.position.x - nb.position.x || a.localeCompare(b);
    });

  const queue = stableOrder([...remaining].filter((id) => (inDegree.get(id) ?? 0) === 0));
  for (const id of queue) layerOf.set(id, 0);

  while (remaining.size > 0) {
    if (queue.length === 0) {
      // Break cycle by picking the remaining node with lowest in-degree.
      const next = stableOrder(remaining).sort((a, b) => (inDegree.get(a) ?? 0) - (inDegree.get(b) ?? 0))[0]!;
      layerOf.set(next, Math.max(0, ...[...parents.get(next)!].map((p) => (layerOf.get(p) ?? -1) + 1)));
      queue.push(next);
    }
    const current = queue.shift()!;
    if (!remaining.has(current)) continue;
    remaining.delete(current);
    const currentLayer = layerOf.get(current) ?? 0;
    for (const child of stableOrder(children.get(current)!)) {
      if (!remaining.has(child)) continue;
      layerOf.set(child, Math.max(layerOf.get(child) ?? 0, currentLayer + 1));
      const nextDegree = (inDegree.get(child) ?? 1) - 1;
      inDegree.set(child, nextDegree);
      if (nextDegree <= 0) queue.push(child);
    }
  }

  const maxLayer = Math.max(0, ...layerOf.values());
  const layers: string[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const id of targetIds) layers[layerOf.get(id) ?? 0]!.push(id);

  // Order nodes within each layer using upstream barycenter to minimize crossings.
  const rankInLayer = new Map<string, number>();
  layers[0] = stableOrder(layers[0]!);
  layers[0].forEach((id, idx) => rankInLayer.set(id, idx));
  for (let layer = 1; layer < layers.length; layer++) {
    layers[layer]!.sort((a, b) => {
      const score = (id: string) => {
        const up = [...parents.get(id)!].map((p) => rankInLayer.get(p)).filter((v): v is number => v !== undefined);
        return up.length ? up.reduce((sum, v) => sum + v, 0) / up.length : Number.POSITIVE_INFINITY;
      };
      const sa = score(a);
      const sb = score(b);
      if (sa !== sb) return sa - sb;
      const na = byId.get(a)!;
      const nb = byId.get(b)!;
      return na.position.y - nb.position.y || na.position.x - nb.position.x || a.localeCompare(b);
    });
    layers[layer]!.forEach((id, idx) => rankInLayer.set(id, idx));
  }

  const originX = options.originX ?? Math.min(...targetNodes.map((node) => node.position.x), 80);
  const originY = options.originY ?? Math.min(...targetNodes.map((node) => node.position.y), 80);
  const nextPositions = new Map<string, { x: number; y: number }>();

  if (direction === "horizontal") {
    let cursorX = Math.round(originX);
    for (const layer of layers) {
      let cursorY = Math.round(originY);
      let columnWidth = 0;
      for (const id of layer) {
        const size = estimatedNodeSize(byId.get(id)!);
        nextPositions.set(id, { x: cursorX, y: cursorY });
        cursorY += size.height + gapY;
        if (size.width > columnWidth) columnWidth = size.width;
      }
      cursorX += columnWidth + gapX;
    }
  } else {
    let cursorY = Math.round(originY);
    for (const layer of layers) {
      let cursorX = Math.round(originX);
      let rowHeight = 0;
      for (const id of layer) {
        const size = estimatedNodeSize(byId.get(id)!);
        nextPositions.set(id, { x: cursorX, y: cursorY });
        cursorX += size.width + gapX;
        if (size.height > rowHeight) rowHeight = size.height;
      }
      cursorY += rowHeight + gapY;
    }
  }

  const nextNodes = board.nodes.map((node) => {
    const placed = nextPositions.get(node.id);
    return placed ? { ...node, position: placed } : node;
  });
  const nextLayoutNodes: CanvasBoard["editorLayout"]["nodes"] = Object.assign(Object.create(null));
  for (const node of nextNodes) nextLayoutNodes[node.id] = canvasNodeLayout(node);

  return {
    board: {
      ...board,
      nodes: nextNodes,
      editorLayout: {
        ...board.editorLayout,
        nodes: nextLayoutNodes,
      },
    },
    laidOutIds: [...nextPositions.keys()],
    layerCount: layers.length,
  };
}
