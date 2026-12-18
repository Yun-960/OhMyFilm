import type { StagePoint } from "./film-stage.js";

/** Maximum triangles indexed per object in mesh-precision spatial checks. */
export const MAX_STAGE_MESH_TRIANGLES = 150_000;

interface BvhNode {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  left?: BvhNode;
  right?: BvhNode;
  start: number;
  count: number;
}

export interface TriangleMeshBvh {
  /** Packed world-space vertices: 9 floats per triangle `[ax,ay,az, bx,by,bz, cx,cy,cz]`. */
  readonly triangles: Float32Array;
  readonly indices: Int32Array;
  readonly root?: BvhNode;
  readonly triangleCount: number;
}

const LEAF_SIZE = 8;
const EPS = 1e-6;

/** Builds a compact AABB-BVH over packed world-space triangles (`9` floats per triangle). */
export function buildTriangleBvh(triangles: Float32Array): TriangleMeshBvh {
  const triangleCount = Math.floor(triangles.length / 9);
  const indices = new Int32Array(triangleCount);
  if (triangleCount === 0) return { triangles, indices, triangleCount: 0 };

  const centroids = new Float32Array(triangleCount * 3);
  const triMin = new Float32Array(triangleCount * 3);
  const triMax = new Float32Array(triangleCount * 3);
  for (let t = 0; t < triangleCount; t += 1) {
    indices[t] = t;
    const o = t * 9;
    const ax = triangles[o]!, ay = triangles[o + 1]!, az = triangles[o + 2]!;
    const bx = triangles[o + 3]!, by = triangles[o + 4]!, bz = triangles[o + 5]!;
    const cx = triangles[o + 6]!, cy = triangles[o + 7]!, cz = triangles[o + 8]!;
    const t3 = t * 3;
    triMin[t3] = Math.min(ax, bx, cx);
    triMin[t3 + 1] = Math.min(ay, by, cy);
    triMin[t3 + 2] = Math.min(az, bz, cz);
    triMax[t3] = Math.max(ax, bx, cx);
    triMax[t3 + 1] = Math.max(ay, by, cy);
    triMax[t3 + 2] = Math.max(az, bz, cz);
    centroids[t3] = (ax + bx + cx) / 3;
    centroids[t3 + 1] = (ay + by + cy) / 3;
    centroids[t3 + 2] = (az + bz + cz) / 3;
  }

  const buildNode = (start: number, count: number, depth: number): BvhNode => {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;
    for (let i = start; i < start + count; i += 1) {
      const t3 = indices[i]! * 3;
      const x0 = triMin[t3]!, y0 = triMin[t3 + 1]!, z0 = triMin[t3 + 2]!;
      const x1 = triMax[t3]!, y1 = triMax[t3 + 1]!, z1 = triMax[t3 + 2]!;
      if (x0 < minX) minX = x0;
      if (y0 < minY) minY = y0;
      if (z0 < minZ) minZ = z0;
      if (x1 > maxX) maxX = x1;
      if (y1 > maxY) maxY = y1;
      if (z1 > maxZ) maxZ = z1;
      const cx = centroids[t3]!, cy = centroids[t3 + 1]!, cz = centroids[t3 + 2]!;
      if (cx < cMinX) cMinX = cx;
      if (cy < cMinY) cMinY = cy;
      if (cz < cMinZ) cMinZ = cz;
      if (cx > cMaxX) cMaxX = cx;
      if (cy > cMaxY) cMaxY = cy;
      if (cz > cMaxZ) cMaxZ = cz;
    }

    if (count <= LEAF_SIZE || depth >= 32) {
      return { minX, minY, minZ, maxX, maxY, maxZ, start, count };
    }

    const ex = cMaxX - cMinX;
    const ey = cMaxY - cMinY;
    const ez = cMaxZ - cMinZ;
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const axisExtent = axis === 0 ? ex : axis === 1 ? ey : ez;
    if (axisExtent < 1e-7) {
      return { minX, minY, minZ, maxX, maxY, maxZ, start, count };
    }
    const splitPos = (axis === 0 ? cMinX + cMaxX : axis === 1 ? cMinY + cMaxY : cMinZ + cMaxZ) * 0.5;
    let leftIdx = start;
    let rightIdx = start + count - 1;
    while (leftIdx <= rightIdx) {
      const value = centroids[indices[leftIdx]! * 3 + axis]!;
      if (value < splitPos) {
        leftIdx += 1;
      } else {
        const tmp = indices[leftIdx]!;
        indices[leftIdx] = indices[rightIdx]!;
        indices[rightIdx] = tmp;
        rightIdx -= 1;
      }
    }
    let leftCount = leftIdx - start;
    if (leftCount === 0 || leftCount === count) {
      leftCount = count >> 1;
    }
    return {
      minX, minY, minZ, maxX, maxY, maxZ,
      start, count: 0,
      left: buildNode(start, leftCount, depth + 1),
      right: buildNode(start + leftCount, count - leftCount, depth + 1),
    };
  };

  return { triangles, indices, root: buildNode(0, triangleCount, 0), triangleCount };
}

function nodesOverlap(a: BvhNode, b: BvhNode): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX
    && a.minY <= b.maxY && a.maxY >= b.minY
    && a.minZ <= b.maxZ && a.maxZ >= b.minZ;
}

function nodeDistanceSq(a: BvhNode, b: BvhNode): number {
  const dx = a.maxX < b.minX ? b.minX - a.maxX : b.maxX < a.minX ? a.minX - b.maxX : 0;
  const dy = a.maxY < b.minY ? b.minY - a.maxY : b.maxY < a.minY ? a.minY - b.maxY : 0;
  const dz = a.maxZ < b.minZ ? b.minZ - a.maxZ : b.maxZ < a.minZ ? a.minZ - b.maxZ : 0;
  return dx * dx + dy * dy + dz * dz;
}

export interface MeshIntersectionSummary {
  intersectingTrianglePairs: number;
  pairLimitReached: boolean;
  contactMin: StagePoint;
  contactMax: StagePoint;
  contactSize: StagePoint;
}

/** Tests whether two BVH-indexed triangle meshes intersect in 3D space. */
export function bvhMeshesIntersect(a: TriangleMeshBvh, b: TriangleMeshBvh): boolean {
  return bvhMeshIntersectionSummary(a, b, 1) !== undefined;
}

/**
 * Finds intersecting triangle pairs between two BVH meshes and bounds the 3D contact region
 * formed by overlapping intersecting-triangle AABBs. Returns `undefined` when meshes do not intersect.
 */
export function bvhMeshIntersectionSummary(
  a: TriangleMeshBvh,
  b: TriangleMeshBvh,
  maxPairs = 4096,
): MeshIntersectionSummary | undefined {
  if (!a.root || !b.root || maxPairs < 1) return undefined;
  let intersectingTrianglePairs = 0;
  let pairLimitReached = false;
  let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
  let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;
  const stackA: BvhNode[] = [a.root];
  const stackB: BvhNode[] = [b.root];
  while (stackA.length > 0 && !pairLimitReached) {
    const na = stackA.pop()!;
    const nb = stackB.pop()!;
    if (!nodesOverlap(na, nb)) continue;
    const leafA = na.count > 0;
    const leafB = nb.count > 0;
    if (leafA && leafB) {
      for (let i = na.start; i < na.start + na.count && !pairLimitReached; i += 1) {
        const oa = a.indices[i]! * 9;
        const ta = a.triangles;
        const aMinX = Math.min(ta[oa]!, ta[oa + 3]!, ta[oa + 6]!);
        const aMaxX = Math.max(ta[oa]!, ta[oa + 3]!, ta[oa + 6]!);
        const aMinY = Math.min(ta[oa + 1]!, ta[oa + 4]!, ta[oa + 7]!);
        const aMaxY = Math.max(ta[oa + 1]!, ta[oa + 4]!, ta[oa + 7]!);
        const aMinZ = Math.min(ta[oa + 2]!, ta[oa + 5]!, ta[oa + 8]!);
        const aMaxZ = Math.max(ta[oa + 2]!, ta[oa + 5]!, ta[oa + 8]!);
        for (let j = nb.start; j < nb.start + nb.count; j += 1) {
          const ob = b.indices[j]! * 9;
          const tb = b.triangles;
          const bMinX = Math.min(tb[ob]!, tb[ob + 3]!, tb[ob + 6]!);
          const bMaxX = Math.max(tb[ob]!, tb[ob + 3]!, tb[ob + 6]!);
          if (aMaxX < bMinX - EPS || aMinX > bMaxX + EPS) continue;
          const bMinY = Math.min(tb[ob + 1]!, tb[ob + 4]!, tb[ob + 7]!);
          const bMaxY = Math.max(tb[ob + 1]!, tb[ob + 4]!, tb[ob + 7]!);
          if (aMaxY < bMinY - EPS || aMinY > bMaxY + EPS) continue;
          const bMinZ = Math.min(tb[ob + 2]!, tb[ob + 5]!, tb[ob + 8]!);
          const bMaxZ = Math.max(tb[ob + 2]!, tb[ob + 5]!, tb[ob + 8]!);
          if (aMaxZ < bMinZ - EPS || aMinZ > bMaxZ + EPS) continue;
          if (!trianglesIntersect(ta, oa, tb, ob)) continue;
          intersectingTrianglePairs += 1;
          const ix0 = Math.max(aMinX, bMinX);
          const ix1 = Math.min(aMaxX, bMaxX);
          const iy0 = Math.max(aMinY, bMinY);
          const iy1 = Math.min(aMaxY, bMaxY);
          const iz0 = Math.max(aMinZ, bMinZ);
          const iz1 = Math.min(aMaxZ, bMaxZ);
          if (ix0 < cMinX) cMinX = ix0;
          if (ix1 > cMaxX) cMaxX = ix1;
          if (iy0 < cMinY) cMinY = iy0;
          if (iy1 > cMaxY) cMaxY = iy1;
          if (iz0 < cMinZ) cMinZ = iz0;
          if (iz1 > cMaxZ) cMaxZ = iz1;
          if (intersectingTrianglePairs >= maxPairs) {
            pairLimitReached = true;
            break;
          }
        }
      }
    } else if (leafA || (!leafB && nodeVolume(nb) > nodeVolume(na))) {
      stackA.push(na, na);
      stackB.push(nb.right!, nb.left!);
    } else {
      stackA.push(na.right!, na.left!);
      stackB.push(nb, nb);
    }
  }
  if (intersectingTrianglePairs === 0) return undefined;
  const contactMin = { x: cMinX, y: cMinY, z: cMinZ };
  const contactMax = { x: Math.max(cMinX, cMaxX), y: Math.max(cMinY, cMaxY), z: Math.max(cMinZ, cMaxZ) };
  return {
    intersectingTrianglePairs,
    pairLimitReached,
    contactMin,
    contactMax,
    contactSize: {
      x: contactMax.x - contactMin.x,
      y: contactMax.y - contactMin.y,
      z: contactMax.z - contactMin.z,
    },
  };
}

/** Computes exact minimum Euclidean distance between two non-intersecting BVH triangle meshes. */
export function bvhMinDistance(a: TriangleMeshBvh, b: TriangleMeshBvh, maxDistance = Infinity): number {
  if (!a.root || !b.root) return Infinity;
  let bestSq = Number.isFinite(maxDistance) ? maxDistance * maxDistance : Infinity;
  const search = (na: BvhNode, nb: BvhNode) => {
    if (nodeDistanceSq(na, nb) >= bestSq) return;
    const leafA = na.count > 0;
    const leafB = nb.count > 0;
    if (leafA && leafB) {
      for (let i = na.start; i < na.start + na.count; i += 1) {
        const oa = a.indices[i]! * 9;
        for (let j = nb.start; j < nb.start + nb.count; j += 1) {
          const ob = b.indices[j]! * 9;
          const dSq = triangleToTriangleDistSq(a.triangles, oa, b.triangles, ob);
          if (dSq < bestSq) {
            bestSq = dSq;
            if (bestSq <= 1e-12) return;
          }
        }
      }
      return;
    }
    const splitB = leafA || (!leafB && nodeVolume(nb) > nodeVolume(na));
    if (splitB) {
      const l = nb.left!;
      const r = nb.right!;
      const dl = nodeDistanceSq(na, l);
      const dr = nodeDistanceSq(na, r);
      if (dl <= dr) {
        if (dl < bestSq) search(na, l);
        if (dr < bestSq) search(na, r);
      } else {
        if (dr < bestSq) search(na, r);
        if (dl < bestSq) search(na, l);
      }
    } else {
      const l = na.left!;
      const r = na.right!;
      const dl = nodeDistanceSq(l, nb);
      const dr = nodeDistanceSq(r, nb);
      if (dl <= dr) {
        if (dl < bestSq) search(l, nb);
        if (dr < bestSq) search(r, nb);
      } else {
        if (dr < bestSq) search(r, nb);
        if (dl < bestSq) search(l, nb);
      }
    }
  };
  search(a.root, b.root);
  return Math.sqrt(Math.max(0, bestSq));
}

/** Ray-mesh intersection returning the earliest hit distance `t` in `(tMin, tMax)` or `undefined`. */
export function bvhRayIntersect(
  bvh: TriangleMeshBvh,
  origin: StagePoint,
  dir: StagePoint,
  tMin: number,
  tMax: number,
): number | undefined {
  if (!bvh.root) return undefined;
  let closest = tMax;
  let hitFound = false;
  const stack: BvhNode[] = [bvh.root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!rayIntersectsNode(origin, dir, node, tMin, closest)) continue;
    if (node.count > 0) {
      for (let i = node.start; i < node.start + node.count; i += 1) {
        const o = bvh.indices[i]! * 9;
        const t = rayTriangleHit(origin, dir, bvh.triangles, o, tMin, closest);
        if (t !== undefined && t < closest) {
          closest = t;
          hitFound = true;
        }
      }
    } else {
      stack.push(node.right!, node.left!);
    }
  }
  return hitFound ? closest : undefined;
}

function nodeVolume(n: BvhNode): number {
  return (n.maxX - n.minX) * (n.maxY - n.minY) * (n.maxZ - n.minZ);
}

function rayIntersectsNode(o: StagePoint, d: StagePoint, n: BvhNode, tMin: number, tMax: number): boolean {
  let low = tMin;
  let high = tMax;
  const test = (origin: number, dir: number, min: number, max: number): boolean => {
    if (Math.abs(dir) < 1e-8) return origin >= min && origin <= max;
    let t1 = (min - origin) / dir;
    let t2 = (max - origin) / dir;
    if (t1 > t2) [t1, t2] = [t2, t1];
    if (t1 > low) low = t1;
    if (t2 < high) high = t2;
    return low <= high;
  };
  return test(o.x, d.x, n.minX, n.maxX)
    && test(o.y, d.y, n.minY, n.maxY)
    && test(o.z, d.z, n.minZ, n.maxZ);
}

/** Möller-Trumbore ray-triangle intersection (double-sided). */
function rayTriangleHit(
  o: StagePoint,
  d: StagePoint,
  buf: Float32Array,
  off: number,
  tMin: number,
  tMax: number,
): number | undefined {
  const ax = buf[off]!, ay = buf[off + 1]!, az = buf[off + 2]!;
  const e1x = buf[off + 3]! - ax, e1y = buf[off + 4]! - ay, e1z = buf[off + 5]! - az;
  const e2x = buf[off + 6]! - ax, e2y = buf[off + 7]! - ay, e2z = buf[off + 8]! - az;
  const hx = d.y * e2z - d.z * e2y;
  const hy = d.z * e2x - d.x * e2z;
  const hz = d.x * e2y - d.y * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(det) < 1e-9) return undefined;
  const invDet = 1 / det;
  const sx = o.x - ax, sy = o.y - ay, sz = o.z - az;
  const u = (sx * hx + sy * hy + sz * hz) * invDet;
  if (u < -EPS || u > 1 + EPS) return undefined;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (d.x * qx + d.y * qy + d.z * qz) * invDet;
  if (v < -EPS || u + v > 1 + EPS) return undefined;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t >= tMin && t <= tMax ? t : undefined;
}

function segmentHitsTriangle(
  p0x: number, p0y: number, p0z: number,
  p1x: number, p1y: number, p1z: number,
  buf: Float32Array, off: number,
): boolean {
  const dx = p1x - p0x, dy = p1y - p0y, dz = p1z - p0z;
  const ax = buf[off]!, ay = buf[off + 1]!, az = buf[off + 2]!;
  const e1x = buf[off + 3]! - ax, e1y = buf[off + 4]! - ay, e1z = buf[off + 5]! - az;
  const e2x = buf[off + 6]! - ax, e2y = buf[off + 7]! - ay, e2z = buf[off + 8]! - az;
  const hx = dy * e2z - dz * e2y;
  const hy = dz * e2x - dx * e2z;
  const hz = dx * e2y - dy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(det) < 1e-9) return false;
  const invDet = 1 / det;
  const sx = p0x - ax, sy = p0y - ay, sz = p0z - az;
  const u = (sx * hx + sy * hy + sz * hz) * invDet;
  if (u < -EPS || u > 1 + EPS) return false;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < -EPS || u + v > 1 + EPS) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t >= -EPS && t <= 1 + EPS;
}

function pointInTri2D(px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean {
  const s1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const s2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const s3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  return (s1 >= -EPS && s2 >= -EPS && s3 >= -EPS) || (s1 <= EPS && s2 <= EPS && s3 <= EPS);
}

function segmentsIntersect2D(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
): boolean {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS))
    && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS));
}

function coplanarTrianglesIntersect(
  a: Float32Array, oa: number,
  b: Float32Array, ob: number,
  nx: number, ny: number, nz: number,
): boolean {
  const anx = Math.abs(nx), any = Math.abs(ny), anz = Math.abs(nz);
  const i0 = anx >= any && anx >= anz ? 1 : 0;
  const i1 = anx >= any && anx >= anz ? 2 : any >= anz ? 2 : 1;
  const a0x = a[oa + i0]!, a0y = a[oa + i1]!;
  const a1x = a[oa + 3 + i0]!, a1y = a[oa + 3 + i1]!;
  const a2x = a[oa + 6 + i0]!, a2y = a[oa + 6 + i1]!;
  const b0x = b[ob + i0]!, b0y = b[ob + i1]!;
  const b1x = b[ob + 3 + i0]!, b1y = b[ob + 3 + i1]!;
  const b2x = b[ob + 6 + i0]!, b2y = b[ob + 6 + i1]!;
  if (pointInTri2D(a0x, a0y, b0x, b0y, b1x, b1y, b2x, b2y)
    || pointInTri2D(b0x, b0y, a0x, a0y, a1x, a1y, a2x, a2y)) return true;
  const ea = [[a0x, a0y, a1x, a1y], [a1x, a1y, a2x, a2y], [a2x, a2y, a0x, a0y]] as const;
  const eb = [[b0x, b0y, b1x, b1y], [b1x, b1y, b2x, b2y], [b2x, b2y, b0x, b0y]] as const;
  for (const [x1, y1, x2, y2] of ea) {
    for (const [x3, y3, x4, y4] of eb) {
      if (segmentsIntersect2D(x1, y1, x2, y2, x3, y3, x4, y4)) return true;
    }
  }
  return false;
}

/** Exact 3D triangle-triangle intersection test (handles skew, edge-piercing, and coplanar overlap). */
export function trianglesIntersect(a: Float32Array, oa: number, b: Float32Array, ob: number): boolean {
  const a0x = a[oa]!, a0y = a[oa + 1]!, a0z = a[oa + 2]!;
  const a1x = a[oa + 3]!, a1y = a[oa + 4]!, a1z = a[oa + 5]!;
  const a2x = a[oa + 6]!, a2y = a[oa + 7]!, a2z = a[oa + 8]!;
  const b0x = b[ob]!, b0y = b[ob + 1]!, b0z = b[ob + 2]!;
  const b1x = b[ob + 3]!, b1y = b[ob + 4]!, b1z = b[ob + 5]!;
  const b2x = b[ob + 6]!, b2y = b[ob + 7]!, b2z = b[ob + 8]!;

  // Fast triangle AABB reject.
  if (Math.max(a0x, a1x, a2x) < Math.min(b0x, b1x, b2x) - EPS
    || Math.min(a0x, a1x, a2x) > Math.max(b0x, b1x, b2x) + EPS
    || Math.max(a0y, a1y, a2y) < Math.min(b0y, b1y, b2y) - EPS
    || Math.min(a0y, a1y, a2y) > Math.max(b0y, b1y, b2y) + EPS
    || Math.max(a0z, a1z, a2z) < Math.min(b0z, b1z, b2z) - EPS
    || Math.min(a0z, a1z, a2z) > Math.max(b0z, b1z, b2z) + EPS) {
    return false;
  }

  // Plane of triangle A: reject if all 3 vertices of B lie strictly on one side.
  const e1x = a1x - a0x, e1y = a1y - a0y, e1z = a1z - a0z;
  const e2x = a2x - a0x, e2y = a2y - a0y, e2z = a2z - a0z;
  const nax = e1y * e2z - e1z * e2y;
  const nay = e1z * e2x - e1x * e2z;
  const naz = e1x * e2y - e1y * e2x;
  const naLen = Math.hypot(nax, nay, naz);
  if (naLen < 1e-10) return false;
  const db0 = ((b0x - a0x) * nax + (b0y - a0y) * nay + (b0z - a0z) * naz) / naLen;
  const db1 = ((b1x - a0x) * nax + (b1y - a0y) * nay + (b1z - a0z) * naz) / naLen;
  const db2 = ((b2x - a0x) * nax + (b2y - a0y) * nay + (b2z - a0z) * naz) / naLen;
  if ((db0 > EPS && db1 > EPS && db2 > EPS) || (db0 < -EPS && db1 < -EPS && db2 < -EPS)) return false;

  // Coplanar case.
  if (Math.abs(db0) <= EPS && Math.abs(db1) <= EPS && Math.abs(db2) <= EPS) {
    return coplanarTrianglesIntersect(a, oa, b, ob, nax, nay, naz);
  }

  // Plane of triangle B: reject if all 3 vertices of A lie strictly on one side.
  const f1x = b1x - b0x, f1y = b1y - b0y, f1z = b1z - b0z;
  const f2x = b2x - b0x, f2y = b2y - b0y, f2z = b2z - b0z;
  const nbx = f1y * f2z - f1z * f2y;
  const nby = f1z * f2x - f1x * f2z;
  const nbz = f1x * f2y - f1y * f2x;
  const nbLen = Math.hypot(nbx, nby, nbz);
  if (nbLen < 1e-10) return false;
  const da0 = ((a0x - b0x) * nbx + (a0y - b0y) * nby + (a0z - b0z) * nbz) / nbLen;
  const da1 = ((a1x - b0x) * nbx + (a1y - b0y) * nby + (a1z - b0z) * nbz) / nbLen;
  const da2 = ((a2x - b0x) * nbx + (a2y - b0y) * nby + (a2z - b0z) * nbz) / nbLen;
  if ((da0 > EPS && da1 > EPS && da2 > EPS) || (da0 < -EPS && da1 < -EPS && da2 < -EPS)) return false;

  // Non-coplanar triangles intersect iff an edge of one pierces the other.
  return segmentHitsTriangle(a0x, a0y, a0z, a1x, a1y, a1z, b, ob)
    || segmentHitsTriangle(a1x, a1y, a1z, a2x, a2y, a2z, b, ob)
    || segmentHitsTriangle(a2x, a2y, a2z, a0x, a0y, a0z, b, ob)
    || segmentHitsTriangle(b0x, b0y, b0z, b1x, b1y, b1z, a, oa)
    || segmentHitsTriangle(b1x, b1y, b1z, b2x, b2y, b2z, a, oa)
    || segmentHitsTriangle(b2x, b2y, b2z, b0x, b0y, b0z, a, oa);
}

/** Squared distance from point `P` to triangle `(A, B, C)` via Voronoi regions (Ericson, RTCD). */
function pointToTriangleDistSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = px - (ax + v * abx), dy = py - (ay + v * aby), dz = pz - (az + v * abz);
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = px - (ax + w * acx), dy = py - (ay + w * acy), dz = pz - (az + w * acz);
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const dx = px - (bx + w * (cx - bx)), dy = py - (by + w * (cy - by)), dz = pz - (bz + w * (cz - bz));
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const qx = ax + abx * v + acx * w;
  const qy = ay + aby * v + acy * w;
  const qz = az + abz * v + acz * w;
  const dx = px - qx, dy = py - qy, dz = pz - qz;
  return dx * dx + dy * dy + dz * dz;
}

/** Squared distance between segments `(p1, q1)` and `(p2, q2)` (Ericson, RTCD). */
function segmentToSegmentDistSq(
  p1x: number, p1y: number, p1z: number,
  q1x: number, q1y: number, q1z: number,
  p2x: number, p2y: number, p2z: number,
  q2x: number, q2y: number, q2z: number,
): number {
  const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z;
  const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z;
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0;
  let t = 0;
  if (a <= 1e-12 && e <= 1e-12) return rx * rx + ry * ry + rz * rz;
  if (a <= 1e-12) {
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-12) {
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      if (denom > 1e-12) {
        s = Math.max(0, Math.min(1, (b * f - c * e) / denom));
      }
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }
  const c1x = p1x + d1x * s, c1y = p1y + d1y * s, c1z = p1z + d1z * s;
  const c2x = p2x + d2x * t, c2y = p2y + d2y * t, c2z = p2z + d2z * t;
  const dx = c1x - c2x, dy = c1y - c2y, dz = c1z - c2z;
  return dx * dx + dy * dy + dz * dz;
}

/** Exact squared Euclidean distance between two non-intersecting triangles in 3D. */
function triangleToTriangleDistSq(a: Float32Array, oa: number, b: Float32Array, ob: number): number {
  const a0x = a[oa]!, a0y = a[oa + 1]!, a0z = a[oa + 2]!;
  const a1x = a[oa + 3]!, a1y = a[oa + 4]!, a1z = a[oa + 5]!;
  const a2x = a[oa + 6]!, a2y = a[oa + 7]!, a2z = a[oa + 8]!;
  const b0x = b[ob]!, b0y = b[ob + 1]!, b0z = b[ob + 2]!;
  const b1x = b[ob + 3]!, b1y = b[ob + 4]!, b1z = b[ob + 5]!;
  const b2x = b[ob + 6]!, b2y = b[ob + 7]!, b2z = b[ob + 8]!;

  let minSq = pointToTriangleDistSq(a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z);
  minSq = Math.min(minSq, pointToTriangleDistSq(a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z));
  minSq = Math.min(minSq, pointToTriangleDistSq(a2x, a2y, a2z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z));
  minSq = Math.min(minSq, pointToTriangleDistSq(b0x, b0y, b0z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z));
  minSq = Math.min(minSq, pointToTriangleDistSq(b1x, b1y, b1z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z));
  minSq = Math.min(minSq, pointToTriangleDistSq(b2x, b2y, b2z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z));
  if (minSq <= 1e-12) return 0;

  const edgesA = [
    [a0x, a0y, a0z, a1x, a1y, a1z],
    [a1x, a1y, a1z, a2x, a2y, a2z],
    [a2x, a2y, a2z, a0x, a0y, a0z],
  ] as const;
  const edgesB = [
    [b0x, b0y, b0z, b1x, b1y, b1z],
    [b1x, b1y, b1z, b2x, b2y, b2z],
    [b2x, b2y, b2z, b0x, b0y, b0z],
  ] as const;
  for (const [p1x, p1y, p1z, q1x, q1y, q1z] of edgesA) {
    for (const [p2x, p2y, p2z, q2x, q2y, q2z] of edgesB) {
      const dSq = segmentToSegmentDistSq(p1x, p1y, p1z, q1x, q1y, q1z, p2x, p2y, p2z, q2x, q2y, q2z);
      if (dSq < minSq) minSq = dSq;
    }
  }
  return minSq;
}

/** Generates 12 local-space triangles for an axis-aligned box `(min, max)`. */
export function boxLocalTriangles(min: StagePoint, max: StagePoint): Float32Array {
  const x0 = min.x, y0 = min.y, z0 = min.z;
  const x1 = max.x, y1 = max.y, z1 = max.z;
  return new Float32Array([
    // -Z
    x0, y0, z0, x1, y1, z0, x1, y0, z0,
    x0, y0, z0, x0, y1, z0, x1, y1, z0,
    // +Z
    x0, y0, z1, x1, y0, z1, x1, y1, z1,
    x0, y0, z1, x1, y1, z1, x0, y1, z1,
    // -X
    x0, y0, z0, x0, y0, z1, x0, y1, z1,
    x0, y0, z0, x0, y1, z1, x0, y1, z0,
    // +X
    x1, y0, z0, x1, y1, z1, x1, y0, z1,
    x1, y0, z0, x1, y1, z0, x1, y1, z1,
    // -Y
    x0, y0, z0, x1, y0, z0, x1, y0, z1,
    x0, y0, z0, x1, y0, z1, x0, y0, z1,
    // +Y
    x0, y1, z0, x1, y1, z1, x1, y1, z0,
    x0, y1, z0, x0, y1, z1, x1, y1, z1,
  ]);
}
