import {
  stageLookAtAngles,
  type FilmStage,
  type StageCameraPose,
  type StageObject,
  type StagePoint,
} from "./film-stage.js";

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

export interface StageObjectBoundsSummary {
  objectId: string;
  name: string;
  kind: StageObject["kind"];
  bounds: StageAabb;
  eyePoint?: StagePoint;
  boundsEstimated: boolean;
}

export interface StageOverlapIssue {
  objectA: { objectId: string; name: string; kind: StageObject["kind"] };
  objectB: { objectId: string; name: string; kind: StageObject["kind"] };
  overlapDepthMeters: number;
  overlapVolume: number;
  overlapRatio: number;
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
  objectCount: number;
  overlaps: StageOverlapIssue[];
  containments: StageContainmentRelation[];
  cameraVisibility?: StageCameraVisibilityReport[];
  sightlines: StageSightlineReport[];
  objects: StageObjectBoundsSummary[];
}

export interface InspectStageSpatialOptions {
  camera?: StageCameraPose;
  aspectRatio?: number;
  focusObjectIds?: readonly string[];
  sightlinePairs?: ReadonlyArray<readonly [string, string]>;
  overlapToleranceMeters?: number;
  /** Real GLB local-space mesh bounds keyed by stage object `path`. */
  modelBoundsByPath?: ReadonlyMap<string, StageModelBounds>;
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

function findSegmentOccluders(
  from: StagePoint,
  to: StagePoint,
  allBounds: readonly StageObjectBoundsSummary[],
  ignoreIds: ReadonlySet<string>,
): StageOccluder[] {
  const delta = sub(to, from);
  const totalDistance = length(delta);
  if (totalDistance < 1e-4) return [];
  const dir = { x: delta.x / totalDistance, y: delta.y / totalDistance, z: delta.z / totalDistance };
  const occluders: StageOccluder[] = [];
  for (const item of allBounds) {
    if (ignoreIds.has(item.objectId)) continue;
    // Do not treat an enclosing shell (e.g. a room box containing the camera/observer) as an occluder.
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
  const visible = stage.objects.filter((prop) => prop.visible !== false);
  const summaries = visible.map((prop) => estimateStageObjectBounds(prop, options.modelBoundsByPath));
  const byId = new Map(visible.map((prop) => [prop.id, prop]));
  const summaryById = new Map(summaries.map((item) => [item.objectId, item]));
  const tolerance = options.overlapToleranceMeters ?? DEFAULT_OVERLAP_TOLERANCE;

  const overlaps: StageOverlapIssue[] = [];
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
      if (largerVolume > smallerVolume * 8 && overlapRatio >= 0.85) {
        const [container, inside] = a.bounds.volume >= b.bounds.volume ? [a, b] : [b, a];
        containments.push({
          container: { objectId: container.objectId, name: container.name },
          inside: { objectId: inside.objectId, name: inside.name },
          overlapRatio: round(overlapRatio, 3),
        });
      } else {
        overlaps.push({
          objectA: { objectId: a.objectId, name: a.name, kind: a.kind },
          objectB: { objectId: b.objectId, name: b.name, kind: b.kind },
          overlapDepthMeters: round(Math.min(ox, oy, oz), 3),
          overlapVolume: round(overlapVolume, 4),
          overlapRatio: round(overlapRatio, 3),
        });
      }
    }
  }
  overlaps.sort((a, b) => b.overlapDepthMeters - a.overlapDepthMeters);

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
          ? findSegmentOccluders(camPos, targetPoint, summaries, new Set([item.objectId]))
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
    const occludedBy = findSegmentOccluders(fromPoint, toPoint, summaries, new Set([fromId, toId]));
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
    objectCount: summaries.length,
    overlaps,
    containments,
    ...(cameraVisibility ? { cameraVisibility } : {}),
    sightlines,
    objects: summaries,
  };
}
