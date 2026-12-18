import {
  boxLocalTriangles,
  buildTriangleBvh,
  bvhMeshIntersectionSummary,
  bvhMinDistance,
  bvhRayIntersect,
  type MeshIntersectionSummary,
  type TriangleMeshBvh,
} from "./film-stage-mesh.js";
import {
  stageLookAtAngles,
  type FilmStage,
  type StageCameraPose,
  type StageObject,
  type StagePoint,
} from "./film-stage.js";

export type StageSpatialPrecision = "bounds" | "mesh";

export interface StageAabb {
  min: StagePoint;
  max: StagePoint;
  center: StagePoint;
  size: StagePoint;
  volume: number;
}

export interface StageModelBounds {
  min: StagePoint;
  max: StagePoint;
}

export interface StageModelGeometry {
  bounds: StageModelBounds;
  /** Packed local-space triangles (`9` floats per triangle) for mesh-level collision and ray checks. */
  triangles?: Float32Array;
}

export interface StageObjectBoundsSummary {
  objectId: string;
  name: string;
  kind: StageObject["kind"];
  bounds: StageAabb;
  eyePoint?: StagePoint;
  boundsEstimated: boolean;
}

export interface StageMeshContactSummary {
  intersectingTrianglePairs: number;
  pairLimitReached?: boolean;
  contactBounds: { min: StagePoint; max: StagePoint };
  contactExtentMeters: StagePoint;
  minAxisExtentMeters: number;
  maxAxisExtentMeters: number;
}

export interface StageOverlapIssue {
  objectA: { objectId: string; name: string; kind: StageObject["kind"] };
  objectB: { objectId: string; name: string; kind: StageObject["kind"] };
  /** Minimum axis overlap of the two objects' world-space bounding boxes (`overlapDepthBasis: "bounds"`). */
  overlapDepthMeters: number;
  /** Explicit alias of `overlapDepthMeters` clarifying that it is measured from bounding boxes, not true SDF penetration depth. */
  boundsOverlapDepthMeters: number;
  overlapDepthBasis: "bounds";
  overlapVolume: number;
  overlapRatio: number;
  meshVerified?: boolean;
  meshContact?: StageMeshContactSummary;
}

export interface StageClearedOverlap {
  objectA: { objectId: string; name: string; kind: StageObject["kind"] };
  objectB: { objectId: string; name: string; kind: StageObject["kind"] };
  boundsOverlapDepthMeters: number;
  meshClearanceMeters: number;
}

export interface StageContainmentRelation {
  container: { objectId: string; name: string };
  inside: { objectId: string; name: string };
  overlapRatio: number;
}

export interface StageOccluder {
  objectId: string;
  name: string;
  distanceMeters: number;
}

export interface StageCameraVisibilityReport {
  objectId: string;
  name: string;
  kind: StageObject["kind"];
  distanceMeters: number;
  inFront: boolean;
  inFrame: boolean;
  ndcX: number;
  ndcY: number;
  occludedBy: StageOccluder[];
}

export interface StageSightlineReport {
  from: { objectId: string; name: string };
  to: { objectId: string; name: string };
  distanceMeters: number;
  angleErrorDegrees: number;
  lookingAtTarget: boolean;
  recommendedYaw: number;
  recommendedHeadPitch: number;
  occludedBy: StageOccluder[];
}

export interface StageSpatialInspection {
  precision: StageSpatialPrecision;
  objectCount: number;
  overlaps: StageOverlapIssue[];
  clearedOverlaps?: StageClearedOverlap[];
  containments: StageContainmentRelation[];
  cameraVisibility?: StageCameraVisibilityReport[];
  sightlines: StageSightlineReport[];
  objects: StageObjectBoundsSummary[];
}

export interface InspectStageSpatialOptions {
  precision?: StageSpatialPrecision;
  camera?: StageCameraPose;
  aspectRatio?: number;
  focusObjectIds?: readonly string[];
  sightlinePairs?: ReadonlyArray<readonly [string, string]>;
  overlapToleranceMeters?: number;
  /** Real GLB local-space mesh bounds keyed by stage object `path`. */
  modelBoundsByPath?: ReadonlyMap<string, StageModelBounds>;
  /** Real GLB local-space bounds + triangle meshes keyed by stage object `path` (used when `precision: "mesh"`). */
  modelGeometriesByPath?: ReadonlyMap<string, StageModelGeometry>;
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const DEFAULT_ASPECT_RATIO = 16 / 9;
const DEFAULT_OVERLAP_TOLERANCE = 0.02;
const MAX_AUTO_SIGHTLINES = 30;

function round(value: number, places = 3): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function roundPoint(point: StagePoint): StagePoint {
  return { x: round(point.x), y: round(point.y), z: round(point.z) };
}

/** Applies Three.js YXZ Euler rotation to a local point. */
function rotateYXZ(point: StagePoint, pitchDeg: number, yawDeg: number, rollDeg: number): StagePoint {
  const rx = pitchDeg * DEG_TO_RAD;
  const ry = yawDeg * DEG_TO_RAD;
  const rz = rollDeg * DEG_TO_RAD;
  // Local Z first (roll), then X (pitch), then Y (yaw), matching Three.js Euler order "YXZ" (M = Ry * Rx * Rz).
  const cz = Math.cos(rz), sz = Math.sin(rz);
  const x1 = point.x * cz - point.y * sz;
  const y1 = point.x * sz + point.y * cz;
  const z1 = point.z;

  const cx = Math.cos(rx), sx = Math.sin(rx);
  const x2 = x1;
  const y2 = y1 * cx - z1 * sx;
  const z2 = y1 * sx + z1 * cx;

  const cy = Math.cos(ry), sy = Math.sin(ry);
  return {
    x: x2 * cy + z2 * sy,
    y: y2,
    z: -x2 * sy + z2 * cy,
  };
}

function transformLocalPoint(prop: StageObject, local: StagePoint): StagePoint {
  const scaled: StagePoint = { x: local.x * prop.scale, y: local.y * prop.scale, z: local.z * prop.scale };
  const rotated = rotateYXZ(scaled, prop.pitch ?? 0, prop.yaw, prop.roll ?? 0);
  return {
    x: prop.position.x + rotated.x,
    y: prop.position.y + rotated.y,
    z: prop.position.z + rotated.z,
  };
}

function personLocalExtents(pose: StageObject["pose"]): { halfW: number; halfD: number; height: number; eyeY: number } {
  switch (pose) {
    case "sitting":
      return { halfW: 0.28, halfD: 0.34, height: 1.32, eyeY: 1.14 };
    case "crouching":
      return { halfW: 0.28, halfD: 0.32, height: 1.24, eyeY: 1.06 };
    default:
      return { halfW: 0.28, halfD: 0.22, height: 1.74, eyeY: 1.56 };
  }
}

export function estimateStageObjectBounds(
  prop: StageObject,
  modelBoundsByPath?: ReadonlyMap<string, StageModelBounds>,
): StageObjectBoundsSummary {
  let localMin: StagePoint;
  let localMax: StagePoint;
  let eyeLocal: StagePoint | undefined;
  let boundsEstimated = false;

  if (prop.kind === "person") {
    const ext = personLocalExtents(prop.pose);
    localMin = { x: -ext.halfW, y: 0, z: -ext.halfD };
    localMax = { x: ext.halfW, y: ext.height, z: ext.halfD };
    eyeLocal = { x: 0, y: ext.eyeY, z: 0 };
  } else if (prop.kind === "block") {
    const size = prop.size ?? { x: 1, y: 1, z: 1 };
    localMin = { x: -size.x / 2, y: 0, z: -size.z / 2 };
    localMax = { x: size.x / 2, y: size.y, z: size.z / 2 };
  } else if (prop.kind === "sphere") {
    const center = transformLocalPoint(prop, { x: 0, y: 0.55, z: 0 });
    const radius = 0.55 * prop.scale;
    const min = { x: center.x - radius, y: center.y - radius, z: center.z - radius };
    const max = { x: center.x + radius, y: center.y + radius, z: center.z + radius };
    const diameter = radius * 2;
    return {
      objectId: prop.id,
      name: prop.name,
      kind: prop.kind,
      bounds: {
        min: roundPoint(min),
        max: roundPoint(max),
        center: roundPoint(center),
        size: roundPoint({ x: diameter, y: diameter, z: diameter }),
        volume: round(diameter ** 3, 4),
      },
      boundsEstimated: false,
    };
  } else {
    const rawBounds = prop.path ? modelBoundsByPath?.get(prop.path) : undefined;
    if (rawBounds) {
      boundsEstimated = false;
      if (prop.scaleMode === "native") {
        localMin = rawBounds.min;
        localMax = rawBounds.max;
      } else {
        // Matches film-stage-webgl.js loadModel normalization: centered in X/Z, grounded at y=0, fitted into 1.8m.
        const ex = Math.max(0, rawBounds.max.x - rawBounds.min.x);
        const ey = Math.max(0, rawBounds.max.y - rawBounds.min.y);
        const ez = Math.max(0, rawBounds.max.z - rawBounds.min.z);
        const maxExtent = Math.max(ex, ey, ez);
        const unitScale = maxExtent > 1e-6 ? 1.8 / maxExtent : 1;
        localMin = { x: -(ex / 2) * unitScale, y: 0, z: -(ez / 2) * unitScale };
        localMax = { x: (ex / 2) * unitScale, y: ey * unitScale, z: (ez / 2) * unitScale };
      }
    } else {
      boundsEstimated = true;
      const extent = prop.scaleMode === "native" ? 1.0 : 1.8;
      localMin = { x: -extent / 2, y: 0, z: -extent / 2 };
      localMax = { x: extent / 2, y: extent, z: extent / 2 };
    }
  }

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const x of [localMin.x, localMax.x]) {
    for (const y of [localMin.y, localMax.y]) {
      for (const z of [localMin.z, localMax.z]) {
        const world = transformLocalPoint(prop, { x, y, z });
        if (world.x < minX) minX = world.x;
        if (world.y < minY) minY = world.y;
        if (world.z < minZ) minZ = world.z;
        if (world.x > maxX) maxX = world.x;
        if (world.y > maxY) maxY = world.y;
        if (world.z > maxZ) maxZ = world.z;
      }
    }
  }
  const size = { x: maxX - minX, y: maxY - minY, z: maxZ - minZ };
  const center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 };
  const eyePoint = eyeLocal ? roundPoint(transformLocalPoint(prop, eyeLocal)) : undefined;
  return {
    objectId: prop.id,
    name: prop.name,
    kind: prop.kind,
    bounds: {
      min: roundPoint({ x: minX, y: minY, z: minZ }),
      max: roundPoint({ x: maxX, y: maxY, z: maxZ }),
      center: roundPoint(center),
      size: roundPoint(size),
      volume: round(Math.max(0, size.x * size.y * size.z), 4),
    },
    ...(eyePoint ? { eyePoint } : {}),
    boundsEstimated,
  };
}

function aabbContainsPoint(box: StageAabb, point: StagePoint, margin = 0.01): boolean {
  return point.x >= box.min.x - margin && point.x <= box.max.x + margin &&
    point.y >= box.min.y - margin && point.y <= box.max.y + margin &&
    point.z >= box.min.z - margin && point.z <= box.max.z + margin;
}

/** Ray-AABB slab intersection on segment `origin + t * dir`, returning earliest hit `t` inside `(tMin, tMax)` or `undefined`. */
function raySegmentIntersectsAabb(
  origin: StagePoint,
  dir: StagePoint,
  box: StageAabb,
  tMin: number,
  tMax: number,
): number | undefined {
  let low = tMin;
  let high = tMax;
  const axes = ["x", "y", "z"] as const;
  for (const axis of axes) {
    const o = origin[axis];
    const d = dir[axis];
    const bMin = box.min[axis];
    const bMax = box.max[axis];
    if (Math.abs(d) < 1e-8) {
      if (o < bMin || o > bMax) return undefined;
      continue;
    }
    let t1 = (bMin - o) / d;
    let t2 = (bMax - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    if (t1 > low) low = t1;
    if (t2 < high) high = t2;
    if (low > high) return undefined;
  }
  return low;
}

function sub(a: StagePoint, b: StagePoint): StagePoint {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function dot(a: StagePoint, b: StagePoint): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: StagePoint, b: StagePoint): StagePoint {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function length(v: StagePoint): number {
  return Math.hypot(v.x, v.y, v.z);
}

function normalize(v: StagePoint): StagePoint {
  const len = length(v);
  if (len < 1e-8) return { x: 0, y: 0, z: 1 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function personGazeDirection(prop: StageObject): StagePoint {
  const torsoYaw = prop.pose === "looking-back" ? 24 : 0;
  const baseHeadYaw = prop.pose === "looking-back" ? 48 : 0;
  const localYaw = torsoYaw + Math.max(-95, Math.min(95, baseHeadYaw + (prop.headYaw ?? 0)));
  const localPitch = Math.max(-45, Math.min(45, prop.headPitch ?? 0));
  const localForward = rotateYXZ({ x: 0, y: 0, z: 1 }, localPitch, localYaw, 0);
  return normalize(rotateYXZ(localForward, prop.pitch ?? 0, prop.yaw, prop.roll ?? 0));
}

function buildObjectWorldBvh(
  prop: StageObject,
  modelGeometriesByPath?: ReadonlyMap<string, StageModelGeometry>,
): TriangleMeshBvh | undefined {
  let localTriangles: Float32Array;
  let normalizeCenterX = 0;
  let normalizeMinY = 0;
  let normalizeCenterZ = 0;
  let normalizeUnitScale = 1;
  let applyNormalization = false;

  if (prop.kind === "model") {
    const geom = prop.path ? modelGeometriesByPath?.get(prop.path) : undefined;
    if (!geom?.triangles?.length) return undefined;
    localTriangles = geom.triangles;
    if (prop.scaleMode !== "native") {
      const { min, max } = geom.bounds;
      const ex = Math.max(0, max.x - min.x);
      const ey = Math.max(0, max.y - min.y);
      const ez = Math.max(0, max.z - min.z);
      const maxExtent = Math.max(ex, ey, ez);
      normalizeUnitScale = maxExtent > 1e-6 ? 1.8 / maxExtent : 1;
      normalizeCenterX = (min.x + max.x) * 0.5;
      normalizeMinY = min.y;
      normalizeCenterZ = (min.z + max.z) * 0.5;
      applyNormalization = true;
    }
  } else if (prop.kind === "person") {
    const ext = personLocalExtents(prop.pose);
    localTriangles = boxLocalTriangles(
      { x: -ext.halfW, y: 0, z: -ext.halfD },
      { x: ext.halfW, y: ext.height, z: ext.halfD },
    );
  } else if (prop.kind === "block") {
    const size = prop.size ?? { x: 1, y: 1, z: 1 };
    localTriangles = boxLocalTriangles(
      { x: -size.x / 2, y: 0, z: -size.z / 2 },
      { x: size.x / 2, y: size.y, z: size.z / 2 },
    );
  } else {
    localTriangles = boxLocalTriangles(
      { x: -0.55, y: 0, z: -0.55 },
      { x: 0.55, y: 1.1, z: 0.55 },
    );
  }

  const world = new Float32Array(localTriangles.length);
  for (let i = 0; i < localTriangles.length; i += 3) {
    const lx = applyNormalization ? (localTriangles[i]! - normalizeCenterX) * normalizeUnitScale : localTriangles[i]!;
    const ly = applyNormalization ? (localTriangles[i + 1]! - normalizeMinY) * normalizeUnitScale : localTriangles[i + 1]!;
    const lz = applyNormalization ? (localTriangles[i + 2]! - normalizeCenterZ) * normalizeUnitScale : localTriangles[i + 2]!;
    const pt = transformLocalPoint(prop, { x: lx, y: ly, z: lz });
    world[i] = pt.x;
    world[i + 1] = pt.y;
    world[i + 2] = pt.z;
  }
  return buildTriangleBvh(world);
}

function findSegmentOccluders(
  from: StagePoint,
  to: StagePoint,
  allBounds: readonly StageObjectBoundsSummary[],
  ignoreIds: ReadonlySet<string>,
  bvhById?: ReadonlyMap<string, TriangleMeshBvh>,
): StageOccluder[] {
  const delta = sub(to, from);
  const totalDistance = length(delta);
  if (totalDistance < 1e-4) return [];
  const dir = { x: delta.x / totalDistance, y: delta.y / totalDistance, z: delta.z / totalDistance };
  const occluders: StageOccluder[] = [];
  for (const item of allBounds) {
    if (ignoreIds.has(item.objectId)) continue;
    const bvh = bvhById?.get(item.objectId);
    if (bvh) {
      // With triangle mesh precision, test actual geometry even when the camera/observer stands inside an architectural AABB (e.g., doorway or eave).
      const hit = bvhRayIntersect(bvh, from, dir, 0.05, totalDistance - 0.05);
      if (hit !== undefined) {
        occluders.push({ objectId: item.objectId, name: item.name, distanceMeters: round(hit, 2) });
      }
      continue;
    }
    // In bounds mode, do not treat an enclosing shell (e.g. a room box containing the camera/observer) as an occluder.
    if (aabbContainsPoint(item.bounds, from) || aabbContainsPoint(item.bounds, to)) continue;
    const hit = raySegmentIntersectsAabb(from, dir, item.bounds, 0.05, totalDistance - 0.05);
    if (hit !== undefined) {
      occluders.push({ objectId: item.objectId, name: item.name, distanceMeters: round(hit, 2) });
    }
  }
  occluders.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return occluders;
}

/** Runs pure-geometry spatial checks (overlaps, camera framing/occlusion, and character sightlines) on a composed 3D stage. */
export function inspectStageSpatial(
  stage: FilmStage,
  options: InspectStageSpatialOptions = {},
): StageSpatialInspection {
  const precision: StageSpatialPrecision = options.precision ?? "bounds";
  const modelBoundsByPath = options.modelBoundsByPath ?? (
    options.modelGeometriesByPath
      ? new Map([...options.modelGeometriesByPath.entries()].map(([modelPath, geom]) => [modelPath, geom.bounds]))
      : undefined
  );
  const visible = stage.objects.filter((prop) => prop.visible !== false);
  const summaries = visible.map((prop) => estimateStageObjectBounds(prop, modelBoundsByPath));
  const byId = new Map(visible.map((prop) => [prop.id, prop]));
  const summaryById = new Map(summaries.map((item) => [item.objectId, item]));
  const tolerance = options.overlapToleranceMeters ?? DEFAULT_OVERLAP_TOLERANCE;

  // Lazily build world-space BVHs only when precision === "mesh".
  const bvhCache = new Map<string, TriangleMeshBvh | undefined>();
  const getBvh = (objectId: string): TriangleMeshBvh | undefined => {
    if (precision !== "mesh") return undefined;
    if (bvhCache.has(objectId)) return bvhCache.get(objectId);
    const prop = byId.get(objectId);
    const bvh = prop ? buildObjectWorldBvh(prop, options.modelGeometriesByPath) : undefined;
    bvhCache.set(objectId, bvh);
    return bvh;
  };

  const overlaps: StageOverlapIssue[] = [];
  const clearedOverlaps: StageClearedOverlap[] = [];
  const containments: StageContainmentRelation[] = [];
  for (let i = 0; i < summaries.length; i += 1) {
    const a = summaries[i]!;
    for (let j = i + 1; j < summaries.length; j += 1) {
      const b = summaries[j]!;
      const ox = Math.min(a.bounds.max.x, b.bounds.max.x) - Math.max(a.bounds.min.x, b.bounds.min.x);
      if (ox <= tolerance) continue;
      const oy = Math.min(a.bounds.max.y, b.bounds.max.y) - Math.max(a.bounds.min.y, b.bounds.min.y);
      if (oy <= tolerance) continue;
      const oz = Math.min(a.bounds.max.z, b.bounds.max.z) - Math.max(a.bounds.min.z, b.bounds.min.z);
      if (oz <= tolerance) continue;
      const overlapVolume = ox * oy * oz;
      const smallerVolume = Math.min(a.bounds.volume, b.bounds.volume);
      const largerVolume = Math.max(a.bounds.volume, b.bounds.volume);
      const overlapRatio = smallerVolume > 1e-6 ? Math.min(1, overlapVolume / smallerVolume) : 1;
      const boundsOverlapDepth = round(Math.min(ox, oy, oz), 3);
      if (largerVolume > smallerVolume * 8 && overlapRatio >= 0.85) {
        const [container, inside] = a.bounds.volume >= b.bounds.volume ? [a, b] : [b, a];
        containments.push({
          container: { objectId: container.objectId, name: container.name },
          inside: { objectId: inside.objectId, name: inside.name },
          overlapRatio: round(overlapRatio, 3),
        });
      } else {
        let meshVerified: boolean | undefined;
        let meshSummary: MeshIntersectionSummary | undefined;
        if (precision === "mesh") {
          const bvhA = getBvh(a.objectId);
          const bvhB = getBvh(b.objectId);
          if (bvhA && bvhB) {
            meshSummary = bvhMeshIntersectionSummary(bvhA, bvhB);
            if (!meshSummary) {
              const clearance = bvhMinDistance(bvhA, bvhB);
              clearedOverlaps.push({
                objectA: { objectId: a.objectId, name: a.name, kind: a.kind },
                objectB: { objectId: b.objectId, name: b.name, kind: b.kind },
                boundsOverlapDepthMeters: boundsOverlapDepth,
                meshClearanceMeters: round(clearance, 3),
              });
              continue;
            }
            meshVerified = true;
          }
        }
        overlaps.push({
          objectA: { objectId: a.objectId, name: a.name, kind: a.kind },
          objectB: { objectId: b.objectId, name: b.name, kind: b.kind },
          overlapDepthMeters: boundsOverlapDepth,
          boundsOverlapDepthMeters: boundsOverlapDepth,
          overlapDepthBasis: "bounds",
          overlapVolume: round(overlapVolume, 4),
          overlapRatio: round(overlapRatio, 3),
          ...(meshVerified ? { meshVerified: true } : {}),
          ...(meshSummary ? {
            meshContact: {
              intersectingTrianglePairs: meshSummary.intersectingTrianglePairs,
              ...(meshSummary.pairLimitReached ? { pairLimitReached: true } : {}),
              contactBounds: {
                min: roundPoint(meshSummary.contactMin),
                max: roundPoint(meshSummary.contactMax),
              },
              contactExtentMeters: roundPoint(meshSummary.contactSize),
              minAxisExtentMeters: round(Math.min(meshSummary.contactSize.x, meshSummary.contactSize.y, meshSummary.contactSize.z), 3),
              maxAxisExtentMeters: round(Math.max(meshSummary.contactSize.x, meshSummary.contactSize.y, meshSummary.contactSize.z), 3),
            },
          } : {}),
        });
      }
    }
  }
  overlaps.sort((a, b) => b.overlapDepthMeters - a.overlapDepthMeters);

  // Build BVH map for ray occlusion checks in mesh mode.
  let meshRayBvhs: Map<string, TriangleMeshBvh> | undefined;
  if (precision === "mesh") {
    meshRayBvhs = new Map<string, TriangleMeshBvh>();
    for (const item of summaries) {
      const bvh = getBvh(item.objectId);
      if (bvh) meshRayBvhs.set(item.objectId, bvh);
    }
  }

  let cameraVisibility: StageCameraVisibilityReport[] | undefined;
  if (options.camera) {
    const { position: camPos, target: camTarget, focalLength } = options.camera;
    const aspect = options.aspectRatio && options.aspectRatio > 0 ? options.aspectRatio : DEFAULT_ASPECT_RATIO;
    // Matches Three.js PerspectiveCamera.setFocalLength (35mm film gauge).
    const filmHeight = 35 / Math.max(aspect, 1);
    const tanHalfFovY = filmHeight / (2 * focalLength);
    const tanHalfFovX = tanHalfFovY * aspect;
    const forward = normalize(sub(camTarget, camPos));
    const worldUp: StagePoint = Math.abs(forward.y) > 0.99 ? { x: 0, y: 0, z: -1 } : { x: 0, y: 1, z: 0 };
    const right = normalize(cross(forward, worldUp));
    const up = normalize(cross(right, forward));
    const focusSet = options.focusObjectIds?.length ? new Set(options.focusObjectIds) : undefined;
    cameraVisibility = summaries
      .filter((item) => !focusSet || focusSet.has(item.objectId))
      .map((item) => {
        const targetPoint = item.eyePoint ?? item.bounds.center;
        const rel = sub(targetPoint, camPos);
        const distanceMeters = length(rel);
        const camZ = dot(rel, forward);
        const camX = dot(rel, right);
        const camY = dot(rel, up);
        const inFront = camZ > 0.05;
        const ndcX = inFront ? camX / (camZ * tanHalfFovX) : 0;
        const ndcY = inFront ? camY / (camZ * tanHalfFovY) : 0;
        const inFrame = inFront && Math.abs(ndcX) <= 1 && Math.abs(ndcY) <= 1;
        const occludedBy = inFront
          ? findSegmentOccluders(camPos, targetPoint, summaries, new Set([item.objectId]), meshRayBvhs)
          : [];
        return {
          objectId: item.objectId,
          name: item.name,
          kind: item.kind,
          distanceMeters: round(distanceMeters, 2),
          inFront,
          inFrame,
          ndcX: round(ndcX, 3),
          ndcY: round(ndcY, 3),
          occludedBy,
        };
      });
  }

  const pairs: Array<readonly [string, string]> = [];
  if (options.sightlinePairs?.length) {
    pairs.push(...options.sightlinePairs);
  } else {
    const people = visible.filter((prop) => prop.kind === "person");
    for (const from of people) {
      for (const to of people) {
        if (from.id === to.id) continue;
        if (pairs.length >= MAX_AUTO_SIGHTLINES) break;
        pairs.push([from.id, to.id]);
      }
      if (pairs.length >= MAX_AUTO_SIGHTLINES) break;
    }
  }

  const sightlines: StageSightlineReport[] = [];
  for (const [fromId, toId] of pairs) {
    if (fromId === toId) continue;
    const fromProp = byId.get(fromId);
    const toProp = byId.get(toId);
    const fromSummary = summaryById.get(fromId);
    const toSummary = summaryById.get(toId);
    if (!fromProp || !toProp || !fromSummary || !toSummary) continue;
    const fromPoint = fromSummary.eyePoint ?? fromSummary.bounds.center;
    const toPoint = toSummary.eyePoint ?? toSummary.bounds.center;
    const delta = sub(toPoint, fromPoint);
    const distanceMeters = length(delta);
    const toTargetDir = normalize(delta);
    const gazeDir = fromProp.kind === "person"
      ? personGazeDirection(fromProp)
      : normalize(rotateYXZ({ x: 0, y: 0, z: 1 }, fromProp.pitch ?? 0, fromProp.yaw, fromProp.roll ?? 0));
    const cosAngle = Math.max(-1, Math.min(1, dot(gazeDir, toTargetDir)));
    const angleErrorDegrees = Math.acos(cosAngle) * RAD_TO_DEG;
    const recommended = stageLookAtAngles(fromPoint, toPoint, 0, 0);
    const occludedBy = findSegmentOccluders(fromPoint, toPoint, summaries, new Set([fromId, toId]), meshRayBvhs);
    sightlines.push({
      from: { objectId: fromProp.id, name: fromProp.name },
      to: { objectId: toProp.id, name: toProp.name },
      distanceMeters: round(distanceMeters, 2),
      angleErrorDegrees: round(angleErrorDegrees, 1),
      lookingAtTarget: angleErrorDegrees <= 20,
      recommendedYaw: recommended.yaw,
      recommendedHeadPitch: recommended.headPitch,
      occludedBy,
    });
  }

  return {
    precision,
    objectCount: summaries.length,
    overlaps,
    ...(precision === "mesh" ? { clearedOverlaps } : {}),
    containments,
    ...(cameraVisibility ? { cameraVisibility } : {}),
    sightlines,
    objects: summaries,
  };
}
