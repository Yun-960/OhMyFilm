import { createHash } from "node:crypto";
import { NodeIO, type GLTF, type Mesh, type Node, type vec3 } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MAX_STAGE_MESH_TRIANGLES } from "../shared/film-stage-mesh.js";
import type { StageObject, StagePoint } from "../shared/film-stage.js";

export const STAGE_GLB_MAX_BYTES = 64 * 1024 * 1024;
export const STAGE_GLB_MAX_NODES = 8192;
const MAX_OUTPUT_BYTES = 128 * 1024 * 1024;
const MAX_ACCESSOR_ELEMENTS = 24_000_000;
const MAX_DEPTH = 96;
const ACCESSOR_WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 } as const;

export class StageModelError extends Error {
  constructor(message: string, readonly statusCode = 400) { super(message); }
}

type Bounds = { min: vec3; max: vec3 };
type NodeInfo = { id: number; parentId: number | null; children: number[]; name: string; hasMesh: boolean; bounds?: Bounds };

function union(first: Bounds | undefined, second: Bounds | undefined): Bounds | undefined {
  if (!first || !second) return first ?? second;
  return {
    min: [Math.min(first.min[0], second.min[0]), Math.min(first.min[1], second.min[1]), Math.min(first.min[2], second.min[2])],
    max: [Math.max(first.max[0], second.max[0]), Math.max(first.max[1], second.max[1]), Math.max(first.max[2], second.max[2])],
  };
}

const dimensions = ({ min, max }: Bounds): StagePoint => ({ x: max[0] - min[0], y: max[1] - min[1], z: max[2] - min[2] });
const boundsPivot = ({ min, max }: Bounds): vec3 => [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2];

function meshBounds(mesh: Mesh): Bounds[] {
  return mesh.listPrimitives().flatMap((primitive) => {
    const position = primitive.getAttribute("POSITION");
    if (!position?.getCount()) return [];
    return [{ min: position.getMinNormalized([0, 0, 0]) as vec3, max: position.getMaxNormalized([0, 0, 0]) as vec3 }];
  });
}

function nodeBounds(node: Node, caches: Map<Mesh, Bounds[]>): Bounds | undefined {
  const mesh = node.getMesh();
  if (!mesh) return undefined;
  if (!caches.has(mesh)) caches.set(mesh, meshBounds(mesh));
  const m = node.getWorldMatrix();
  return caches.get(mesh)!.reduce<Bounds | undefined>((bounds, { min, max }) => {
    for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) {
      const point: vec3 = [
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
      ];
      if (!point.every(Number.isFinite)) throw new StageModelError("The model's mesh bounds are invalid.");
      bounds = union(bounds, { min: point, max: point });
    }
    return bounds;
  }, undefined);
}

function validateModelBudget(json: GLTF.IGLTF): void {
  const nodes = json.nodes ?? [];
  const accessors = json.accessors ?? [];
  if (nodes.length > STAGE_GLB_MAX_NODES || accessors.length > STAGE_GLB_MAX_NODES * 8 ||
      accessors.some(({ count, type }) => !Number.isSafeInteger(count) || count < 0 || !Object.hasOwn(ACCESSOR_WIDTH, type)) ||
      accessors.reduce((sum, { count, type }) => sum + count * ACCESSOR_WIDTH[type], 0) > MAX_ACCESSOR_ELEMENTS) {
    throw new StageModelError("The GLB exceeds the stage-node inspection budget.", 413);
  }
  const parents = new Uint8Array(nodes.length);
  const visited = new Uint8Array(nodes.length);
  for (const node of nodes) for (const child of node.children ?? []) {
    if (!Number.isSafeInteger(child) || child < 0 || child >= nodes.length || parents[child]++) {
      throw new StageModelError("The GLB node hierarchy contains an invalid or shared child.");
    }
  }
  const visit = (index: number, depth: number) => {
    if (depth > MAX_DEPTH) throw new StageModelError("The GLB hierarchy is too deep for stage editing.", 413);
    visited[index] = 1;
    for (const child of nodes[index]?.children ?? []) visit(child, depth + 1);
  };
  nodes.forEach((_node, index) => { if (!parents[index]) visit(index, 0); });
  if (visited.some((value) => !value)) throw new StageModelError("The GLB node hierarchy contains a cycle.");
  for (const scene of json.scenes ?? []) for (const index of scene.nodes ?? []) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= nodes.length || parents[index])
      throw new StageModelError("The GLB scene contains an invalid root node.");
  }
}

export async function readStageModel(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > STAGE_GLB_MAX_BYTES) throw new StageModelError("The stage GLB must be at most 64 MiB.", 413);
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  try {
    const jsonDocument = await io.binaryToJSON(bytes);
    validateModelBudget(jsonDocument.json);
    const source = await io.readJSON(jsonDocument);
    const root = source.getRoot();
    const scene = root.getDefaultScene() ?? root.listScenes()[0];
    if (!scene) throw new StageModelError("The GLB does not contain a scene.");
    const ids = new Map(root.listNodes().map((node, id) => [node, id]));
    const infos = new Map<number, NodeInfo>();
    const caches = new Map<Mesh, Bounds[]>();
    const add = (node: Node, parentId: number | null): Bounds | undefined => {
      const id = ids.get(node)!;
      const children = node.listChildren();
      const ownBounds = nodeBounds(node, caches);
      const info: NodeInfo = { id, parentId, children: children.map((child) => ids.get(child)!),
        name: node.getName().slice(0, 160), hasMesh: !!ownBounds };
      infos.set(id, info);
      const bounds = children.reduce<Bounds | undefined>((result, child) => union(result, add(child, id)), ownBounds);
      if (bounds) info.bounds = bounds;
      return bounds;
    };
    const bounds = scene.listChildren().reduce<Bounds | undefined>((result, child) => union(result, add(child, null)), undefined);
    if (!bounds || Math.max(...Object.values(dimensions(bounds))) <= 0) throw new StageModelError("The GLB has no finite mesh geometry in its default scene.");
    const hasMotion = root.listSkins().length || root.listAnimations().length ||
      root.listMeshes().some((mesh) => mesh.listPrimitives().some((primitive) => primitive.listTargets().length));
    const hasSceneEffects = (jsonDocument.json.extensionsUsed ?? []).some((extension) =>
      extension === "EXT_mesh_gpu_instancing" || extension === "KHR_lights_punctual");
    const splitUnavailable = hasMotion ? "Split supports static GLB nodes. Skins, animation, and morph targets require their original model."
      : hasSceneEffects ? "GLB node splitting does not support instancing or embedded lights." : undefined;
    return { io, jsonDocument, source, scene, infos, bounds, splitUnavailable, sourceHash: createHash("sha256").update(bytes).digest("hex") };
  } catch (cause) {
    if (cause instanceof StageModelError) throw cause;
    throw new StageModelError(`The stage GLB could not be opened: ${cause instanceof Error ? cause.message.slice(0, 240) : "Invalid GLB."}`);
  }
}

type StageModel = Awaited<ReturnType<typeof readStageModel>>;

/**
 * Extracts all triangle-mesh primitives of a parsed GLB in its default scene's root coordinate space
 * as a packed `Float32Array` (`9` floats per triangle). Returns `undefined` if triangle budget is exceeded.
 */
export function extractStageModelTriangles(model: StageModel): Float32Array | undefined {
  let totalTriangles = 0;
  const countNode = (node: Node): void => {
    const mesh = node.getMesh();
    if (mesh) {
      for (const primitive of mesh.listPrimitives()) {
        const position = primitive.getAttribute("POSITION");
        if (!position?.getCount()) continue;
        const mode = primitive.getMode();
        const count = primitive.getIndices()?.getCount() ?? position.getCount();
        if (mode === 4) totalTriangles += Math.floor(count / 3);
        else if (mode === 5 || mode === 6) totalTriangles += Math.max(0, count - 2);
      }
    }
    for (const child of node.listChildren()) countNode(child);
  };
  for (const child of model.scene.listChildren()) countNode(child);
  if (totalTriangles <= 0 || totalTriangles > MAX_STAGE_MESH_TRIANGLES) return undefined;

  const out = new Float32Array(totalTriangles * 9);
  let cursor = 0;
  const tmp: [number, number, number] = [0, 0, 0];
  const pushVertex = (m: number[], position: NonNullable<ReturnType<ReturnType<Mesh["listPrimitives"]>[number]["getAttribute"]>>, index: number) => {
    position.getElement(index, tmp);
    const x = tmp[0], y = tmp[1], z = tmp[2];
    out[cursor++] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    out[cursor++] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    out[cursor++] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
  };

  const emitNode = (node: Node): void => {
    const mesh = node.getMesh();
    if (mesh) {
      const m = node.getWorldMatrix();
      for (const primitive of mesh.listPrimitives()) {
        const position = primitive.getAttribute("POSITION");
        if (!position?.getCount()) continue;
        const mode = primitive.getMode();
        const indices = primitive.getIndices();
        const count = indices?.getCount() ?? position.getCount();
        const indexAt = (i: number) => (indices ? indices.getScalar(i) : i);
        if (mode === 4) {
          for (let i = 0; i + 2 < count; i += 3) {
            pushVertex(m, position, indexAt(i));
            pushVertex(m, position, indexAt(i + 1));
            pushVertex(m, position, indexAt(i + 2));
          }
        } else if (mode === 5) {
          for (let i = 0; i + 2 < count; i += 1) {
            if (i % 2 === 0) {
              pushVertex(m, position, indexAt(i));
              pushVertex(m, position, indexAt(i + 1));
              pushVertex(m, position, indexAt(i + 2));
            } else {
              pushVertex(m, position, indexAt(i + 1));
              pushVertex(m, position, indexAt(i));
              pushVertex(m, position, indexAt(i + 2));
            }
          }
        } else if (mode === 6) {
          const v0 = indexAt(0);
          for (let i = 1; i + 1 < count; i += 1) {
            pushVertex(m, position, v0);
            pushVertex(m, position, indexAt(i));
            pushVertex(m, position, indexAt(i + 1));
          }
        }
      }
    }
    for (const child of node.listChildren()) emitNode(child);
  };
  for (const child of model.scene.listChildren()) emitNode(child);
  return cursor === out.length ? out : out.subarray(0, cursor);
}

export function inspectStageModel(model: StageModel, object: StageObject, offset = 0, limit = 60) {
  const nodes = [...model.infos.values()].sort((left, right) => left.id - right.id);
  const size = dimensions(model.bounds);
  const scale = modelUnitScale(model, object);
  return {
    sourceHash: model.sourceHash, dimensions: size, stageDimensions: { x: size.x * scale * object.scale, y: size.y * scale * object.scale, z: size.z * scale * object.scale },
    nodeCount: nodes.length, meshNodeCount: nodes.filter(({ hasMesh }) => hasMesh).length, offset,
    nextOffset: offset + limit < nodes.length ? offset + limit : null, splitUnavailable: model.splitUnavailable,
    nodes: nodes.slice(offset, offset + limit).map(({ bounds, children, ...node }) => ({
      ...node, childCount: children.length, children: children.slice(0, 60), ...(bounds ? { bounds, dimensions: dimensions(bounds) } : {}),
    })),
  };
}

export interface StageModelTopologyReport {
  triangleCount: number;
  weldedVertexCount: number;
  degenerateTriangles: number;
  openBoundaryEdges: number;
  manifoldInteriorEdges: number;
  nonManifoldEdges: number;
  isWatertight: boolean;
  truncated?: boolean;
  recommendedSpatialChecks: Array<"bounds" | "mesh" | "solid-sdf">;
}

/** Welds coincident vertices (0.1mm grid) and reports boundary/non-manifold edge counts to determine watertightness. */
export function inspectStageModelTopology(model: StageModel): StageModelTopologyReport {
  const triangles = extractStageModelTriangles(model);
  if (!triangles || triangles.length === 0) {
    return {
      triangleCount: 0,
      weldedVertexCount: 0,
      degenerateTriangles: 0,
      openBoundaryEdges: 0,
      manifoldInteriorEdges: 0,
      nonManifoldEdges: 0,
      isWatertight: false,
      recommendedSpatialChecks: ["bounds"],
    };
  }
  const triangleCount = Math.floor(triangles.length / 9);
  const vertexIds = new Map<string, number>();
  let nextVertexId = 0;
  const weld = (x: number, y: number, z: number): number => {
    const key = `${Math.round(x * 10_000)},${Math.round(y * 10_000)},${Math.round(z * 10_000)}`;
    const existing = vertexIds.get(key);
    if (existing !== undefined) return existing;
    const assigned = nextVertexId++;
    vertexIds.set(key, assigned);
    return assigned;
  };
  const edgeCounts = new Map<string, number>();
  let degenerateTriangles = 0;
  const addEdge = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
  };
  for (let i = 0; i < triangleCount * 9; i += 9) {
    const v0 = weld(triangles[i]!, triangles[i + 1]!, triangles[i + 2]!);
    const v1 = weld(triangles[i + 3]!, triangles[i + 4]!, triangles[i + 5]!);
    const v2 = weld(triangles[i + 6]!, triangles[i + 7]!, triangles[i + 8]!);
    if (v0 === v1 || v1 === v2 || v2 === v0) {
      degenerateTriangles += 1;
      continue;
    }
    addEdge(v0, v1);
    addEdge(v1, v2);
    addEdge(v2, v0);
  }
  let openBoundaryEdges = 0;
  let manifoldInteriorEdges = 0;
  let nonManifoldEdges = 0;
  for (const count of edgeCounts.values()) {
    if (count === 1) openBoundaryEdges += 1;
    else if (count === 2) manifoldInteriorEdges += 1;
    else nonManifoldEdges += 1;
  }
  const truncated = triangleCount >= MAX_STAGE_MESH_TRIANGLES;
  const isWatertight = !truncated && triangleCount > degenerateTriangles && openBoundaryEdges === 0 && nonManifoldEdges === 0;
  return {
    triangleCount,
    weldedVertexCount: nextVertexId,
    degenerateTriangles,
    openBoundaryEdges,
    manifoldInteriorEdges,
    nonManifoldEdges,
    isWatertight,
    ...(truncated ? { truncated: true } : {}),
    recommendedSpatialChecks: isWatertight ? ["bounds", "mesh", "solid-sdf"] : ["bounds", "mesh"],
  };
}

function modelUnitScale({ bounds }: StageModel, object: StageObject): number {
  return object.scaleMode === "native" ? 1 : 1.8 / Math.max(...Object.values(dimensions(bounds)));
}

type StageModelPart = { nodeId?: number; name: string; offset: StagePoint };

export function planStageModelSplit(model: StageModel, object: StageObject, nodeIds: number[]) {
  if (model.splitUnavailable) throw new StageModelError(model.splitUnavailable);
  const removed = new Set<number>();
  const collect = (id: number, target: Set<number>) => {
    if (target.has(id)) throw new StageModelError("Choose distinct nodes that are not inside another selected node.");
    target.add(id);
    for (const child of model.infos.get(id)!.children) collect(child, target);
  };
  const scale = modelUnitScale(model, object);
  const center = object.scaleMode === "native" ? [0, 0, 0] : boundsPivot(model.bounds);
  const pieces = nodeIds.map((nodeId) => {
    const node = model.infos.get(nodeId);
    if (!node?.bounds) throw new StageModelError(`Node ${nodeId} has no mesh geometry in the default scene.`);
    const included = new Set<number>();
    collect(nodeId, included);
    if ([...included].some((id) => removed.has(id))) throw new StageModelError("Choose distinct nodes that are not inside another selected node.");
    for (const id of included) removed.add(id);
    const pivot = boundsPivot(node.bounds);
    const offset = { x: (pivot[0] - center[0]!) * scale, y: (pivot[1] - center[1]!) * scale, z: (pivot[2] - center[2]!) * scale };
    return { nodeId, name: node.name || `Node ${nodeId}`, offset, pivot, included };
  });
  const remaining = new Set([...model.infos.keys()].filter((id) => !removed.has(id)));
  const hasRemainder = [...remaining].some((id) => model.infos.get(id)!.hasMesh);
  if (!hasRemainder && pieces.length === 1) throw new StageModelError("Select individual parts of the model instead of its entire mesh hierarchy.");
  const parts: StageModelPart[] = hasRemainder ? [{ name: object.name, offset: { x: 0, y: 0, z: 0 } }, ...pieces] : pieces;
  return { parts, pieces, remaining, hasRemainder, scale, center: center as vec3 };
}

export async function writeStageModelSplit(model: StageModel, split: ReturnType<typeof planStageModelSplit>, signal?: AbortSignal): Promise<Uint8Array[]> {
  let totalBytes = 0;
  const outputs: Uint8Array[] = [];
  const subsets = split.hasRemainder
    ? [{ included: split.remaining, pivot: split.center, nodeId: undefined }, ...split.pieces]
    : split.pieces;
  for (const { included, pivot, nodeId } of subsets) {
    signal?.throwIfAborted();
    const document = await model.io.readJSON(model.jsonDocument);
    const root = document.getRoot();
    const scene = root.getDefaultScene() ?? root.listScenes()[0]!;
    const ancestors = new Set<number>();
    for (let id = nodeId === undefined ? null : model.infos.get(nodeId)!.parentId; id !== null; id = model.infos.get(id)!.parentId) ancestors.add(id);
    for (const other of root.listScenes()) if (other !== scene) other.dispose();
    root.listNodes().forEach((node, id) => {
      if (ancestors.has(id)) node.setMesh(null).setCamera(null);
      else if (!included.has(id)) node.dispose();
    });
    for (const mesh of root.listMeshes()) {
      if (mesh.listParents().some((parent) => parent !== root)) continue;
      for (const primitive of mesh.listPrimitives()) primitive.dispose();
      mesh.dispose();
    }
    // Dispose properties without a remaining owner, following the GLB dependency order.
    for (const properties of [root.listCameras(), root.listMaterials(), root.listTextures(), root.listAccessors(), root.listBuffers()]) {
      for (const property of properties) if (property.listParents().every((parent) => parent === root)) property.dispose();
    }
    const { scale } = split;
    const wrapper = document.createNode("Stage pivot").setScale([scale, scale, scale])
      .setTranslation([-pivot[0] * scale, -pivot[1] * scale, -pivot[2] * scale]);
    for (const child of scene.listChildren()) wrapper.addChild(child);
    scene.addChild(wrapper);
    root.setDefaultScene(scene);
    const bytes = await model.io.writeBinary(document);
    totalBytes += bytes.length;
    if (totalBytes > MAX_OUTPUT_BYTES) throw new StageModelError("The split exceeds 128 MiB of output.", 413);
    outputs.push(bytes);
  }
  return outputs;
}

export function stagePartPosition(position: StagePoint, yaw: number, scale: number, offset: StagePoint, pitch = 0, roll = 0): StagePoint {
  const radians = Math.PI / 180;
  // Match the stage renderer's YXZ Euler rotation. Apply roll, pitch, then yaw to the offset.
  const rollCosine = Math.cos(roll * radians);
  const rollSine = Math.sin(roll * radians);
  const rolledX = offset.x * rollCosine - offset.y * rollSine;
  const rolledY = offset.x * rollSine + offset.y * rollCosine;
  const pitchCosine = Math.cos(pitch * radians);
  const pitchSine = Math.sin(pitch * radians);
  const pitchedY = rolledY * pitchCosine - offset.z * pitchSine;
  const pitchedZ = rolledY * pitchSine + offset.z * pitchCosine;
  const yawCosine = Math.cos(yaw * radians);
  const yawSine = Math.sin(yaw * radians);
  return {
    x: position.x + (rolledX * yawCosine + pitchedZ * yawSine) * scale,
    y: position.y + pitchedY * scale,
    z: position.z + (pitchedZ * yawCosine - rolledX * yawSine) * scale,
  };
}
