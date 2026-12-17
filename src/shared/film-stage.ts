export const FILM_STAGE_MAX_OBJECTS = 48;
export const FILM_STAGE_MAX_CAMERA_KEYS = 32;
export const FILM_STAGE_MAX_OBJECT_KEYS = 32;
export const FILM_STAGE_COORDINATE_LIMIT = 100;
export const FILM_STAGE_FOCAL_LENGTHS = { min: 12, max: 200 } as const;
export const FILM_STAGE_SCALE = { min: 0.05, max: 20 } as const;
export const FILM_STAGE_PRIMITIVES = ["person", "block", "sphere"] as const;
export const FILM_STAGE_PERSON_POSES = [
  "standing",
  "sitting",
  "crouching",
  "walking",
  "pointing",
  "waving",
  "arms-crossed",
  "looking-back",
] as const;
export const FILM_STAGE_AXES = ["x", "y", "z"] as const;

export type StagePrimitive = typeof FILM_STAGE_PRIMITIVES[number];
export type StagePersonPose = typeof FILM_STAGE_PERSON_POSES[number];
export type StagePoint = Record<typeof FILM_STAGE_AXES[number], number>;

export interface StageObject {
  id: string;
  name: string;
  kind: StagePrimitive | "model";
  path?: string;
  position: StagePoint;
  /** Rotation around the floor's vertical axis, in degrees. */
  yaw: number;
  /** Tilt around the object's local X axis, in degrees. Defaults to zero. */
  pitch?: number;
  /** Rotation around the object's local Z axis, in degrees. Defaults to zero. */
  roll?: number;
  scale: number;
  color: string;
  /** Defaults to visible in the shared stage. */
  visible?: boolean;
  /** Bundled set geometry positions and dimensions are already measured in stage meters. */
  scaleMode?: "native";
  size?: StagePoint;
  /** Articulated mannequin pose preset for `kind: "person"`. Defaults to `"standing"`. */
  pose?: StagePersonPose;
  /** Relative head turn left/right in degrees (`-90..90`) for `kind: "person"`. */
  headYaw?: number;
  /** Relative head tilt up/down in degrees (`-45..45`) for `kind: "person"`. */
  headPitch?: number;
}

export interface FilmStage {
  version: 1;
  objects: StageObject[];
  overview?: StageCameraPose;
}

export interface StageObjectOverride {
  objectId: string;
  visible?: boolean;
  position?: StagePoint;
  /** Rotation around the floor's vertical axis, in degrees. */
  yaw?: number;
  pitch?: number;
  roll?: number;
  scale?: number;
  pose?: StagePersonPose;
  headYaw?: number;
  headPitch?: number;
}

export interface StageObjectKey {
  /** Fraction of the shot's running time (`0..1`), strictly ascending. */
  at: number;
  position: StagePoint;
  yaw: number;
  pitch?: number;
  roll?: number;
  scale?: number;
  pose?: StagePersonPose;
  headYaw?: number;
  headPitch?: number;
}

export interface StageObjectTrack {
  objectId: string;
  keys: StageObjectKey[];
}

export interface StageCameraPose {
  position: StagePoint;
  target: StagePoint;
  focalLength: number;
}

export interface StageCameraKey extends StageCameraPose {
  /** Fraction of the shot's running time. Keys remain aligned when shot duration changes. */
  at: number;
}

export const DEFAULT_STAGE_CAMERA: StageCameraPose = {
  position: { x: 6, y: 4.2, z: 7.2 }, target: { x: 0, y: 0.8, z: 0 }, focalLength: 35,
};

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const within = (value: unknown, min: number, max: number): value is number => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
const isPoint = (value: unknown): value is StagePoint => object(value) && FILM_STAGE_AXES.every((axis) => within(value[axis], -FILM_STAGE_COORDINATE_LIMIT, FILM_STAGE_COORDINATE_LIMIT));

export function isStagePersonPose(value: unknown): value is StagePersonPose {
  return typeof value === "string" && FILM_STAGE_PERSON_POSES.some((pose) => pose === value);
}

export function isStageObjectOverrides(value: unknown): value is StageObjectOverride[] {
  if (!Array.isArray(value) || value.length > FILM_STAGE_MAX_OBJECTS) return false;
  const ids = new Set<string>();
  return value.every((item: unknown) => {
    if (!object(item) || typeof item.objectId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(item.objectId) || ids.has(item.objectId)) return false;
    ids.add(item.objectId);
    const { visible, position, yaw, pitch, roll, scale, pose, headYaw, headPitch } = item;
    return [visible, position, yaw, pitch, roll, scale, pose, headYaw, headPitch].some((value) => value !== undefined) &&
      (visible === undefined || typeof visible === "boolean") &&
      (position === undefined || isPoint(position)) &&
      (yaw === undefined || within(yaw, -360, 360)) &&
      (pitch === undefined || within(pitch, -360, 360)) &&
      (roll === undefined || within(roll, -360, 360)) &&
      (scale === undefined || within(scale, FILM_STAGE_SCALE.min, FILM_STAGE_SCALE.max)) &&
      (pose === undefined || isStagePersonPose(pose)) &&
      (headYaw === undefined || within(headYaw, -90, 90)) &&
      (headPitch === undefined || within(headPitch, -45, 45));
  });
}

export function isStageObjectTracks(value: unknown): value is StageObjectTrack[] {
  if (!Array.isArray(value) || value.length > FILM_STAGE_MAX_OBJECTS) return false;
  const ids = new Set<string>();
  return value.every((track: unknown) => {
    if (!object(track) || typeof track.objectId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(track.objectId) || ids.has(track.objectId)) return false;
    ids.add(track.objectId);
    if (!Array.isArray(track.keys) || track.keys.length === 0 || track.keys.length > FILM_STAGE_MAX_OBJECT_KEYS) return false;
    let previous = -1;
    return track.keys.every((key: unknown) => {
      if (!object(key) || !within(key.at, 0, 1) || key.at <= previous || !isPoint(key.position) || !within(key.yaw, -360, 360)) return false;
      previous = key.at;
      return (key.pitch === undefined || within(key.pitch, -360, 360)) &&
        (key.roll === undefined || within(key.roll, -360, 360)) &&
        (key.scale === undefined || within(key.scale, FILM_STAGE_SCALE.min, FILM_STAGE_SCALE.max)) &&
        (key.pose === undefined || isStagePersonPose(key.pose)) &&
        (key.headYaw === undefined || within(key.headYaw, -90, 90)) &&
        (key.headPitch === undefined || within(key.headPitch, -45, 45));
    });
  });
}

/** Computes horizontal yaw (degrees, `+Z` forward) from `from` to `to`. */
export function stageLookAtYaw(from: StagePoint, to: StagePoint): number {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  if (dx * dx + dz * dz < 1e-8) return 0;
  return Math.round((Math.atan2(dx, dz) * 180 / Math.PI) * 100) / 100;
}

/** Computes horizontal yaw and clamped vertical head pitch (`-45..45` deg) from `from` to `to`. */
export function stageLookAtAngles(
  from: StagePoint,
  to: StagePoint,
  fromEyeOffset = 1.56,
  toTargetOffset = 1.56,
): { yaw: number; headPitch: number } {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const horizontal = Math.hypot(dx, dz);
  const yaw = horizontal < 1e-4 ? 0 : Math.round((Math.atan2(dx, dz) * 180 / Math.PI) * 100) / 100;
  const dy = (to.y + toTargetOffset) - (from.y + fromEyeOffset);
  // Positive local X rotation tilts the head downward in Three.js (+Z forward).
  const rawPitch = horizontal < 1e-4 ? 0 : (-Math.atan2(dy, horizontal) * 180 / Math.PI);
  const headPitch = Math.round(Math.max(-45, Math.min(45, rawPitch)) * 100) / 100;
  return { yaw, headPitch };
}

function lerpAngleDegrees(start: number, end: number, t: number): number {
  const delta = ((((end - start) % 360) + 540) % 360) - 180;
  return start + delta * t;
}

export function sampleStageObjectTrack(track: StageObjectTrack, base: StageObject, at: number): StageObject {
  const first = track.keys[0];
  if (!first) return base;
  const applyKey = (key: StageObjectKey): StageObject => ({
    ...base,
    position: { ...key.position },
    yaw: key.yaw,
    ...(key.pitch !== undefined ? { pitch: key.pitch } : {}),
    ...(key.roll !== undefined ? { roll: key.roll } : {}),
    ...(key.scale !== undefined ? { scale: key.scale } : {}),
    ...(key.pose !== undefined ? { pose: key.pose } : {}),
    ...(key.headYaw !== undefined ? { headYaw: key.headYaw } : {}),
    ...(key.headPitch !== undefined ? { headPitch: key.headPitch } : {}),
  });
  if (at <= first.at) return applyKey(first);
  const next = track.keys.findIndex((item) => item.at >= at);
  if (next < 0) return applyKey(track.keys[track.keys.length - 1]!);
  const start = track.keys[next - 1]!;
  const end = track.keys[next]!;
  const span = end.at - start.at;
  const fraction = span > 0 ? (at - start.at) / span : 0;
  const mix = (a: number, b: number) => a + (b - a) * fraction;
  const pitch = start.pitch !== undefined || end.pitch !== undefined
    ? mix(start.pitch ?? base.pitch ?? 0, end.pitch ?? base.pitch ?? 0)
    : base.pitch;
  const roll = start.roll !== undefined || end.roll !== undefined
    ? mix(start.roll ?? base.roll ?? 0, end.roll ?? base.roll ?? 0)
    : base.roll;
  const scale = mix(start.scale ?? base.scale, end.scale ?? base.scale);
  const headYaw = start.headYaw !== undefined || end.headYaw !== undefined
    ? mix(start.headYaw ?? base.headYaw ?? 0, end.headYaw ?? base.headYaw ?? 0)
    : base.headYaw;
  const headPitch = start.headPitch !== undefined || end.headPitch !== undefined
    ? mix(start.headPitch ?? base.headPitch ?? 0, end.headPitch ?? base.headPitch ?? 0)
    : base.headPitch;
  const pose = fraction >= 1 ? (end.pose ?? start.pose ?? base.pose) : (start.pose ?? base.pose);
  return {
    ...base,
    position: { x: mix(start.position.x, end.position.x), y: mix(start.position.y, end.position.y), z: mix(start.position.z, end.position.z) },
    yaw: lerpAngleDegrees(start.yaw, end.yaw, fraction),
    ...(pitch !== undefined ? { pitch } : {}),
    ...(roll !== undefined ? { roll } : {}),
    scale,
    ...(pose !== undefined ? { pose } : {}),
    ...(headYaw !== undefined ? { headYaw } : {}),
    ...(headPitch !== undefined ? { headPitch } : {}),
  };
}

export function composeShotStage(stage: FilmStage, overrides: readonly StageObjectOverride[] = []): FilmStage {
  if (!overrides.length && stage.objects.every((prop) => prop.visible !== false)) return stage;
  const byId = new Map(overrides.map(({ objectId, ...state }) => [objectId, state]));
  const objects = stage.objects.flatMap((prop) => {
    const state = byId.get(prop.id);
    if ((state?.visible ?? prop.visible) === false) return [];
    if (!state) return [prop];
    const { visible, position, yaw, pitch, roll, scale, pose, headYaw, headPitch } = state;
    return [{
      ...prop,
      ...(visible !== undefined ? { visible } : {}),
      ...(position !== undefined ? { position } : {}),
      ...(yaw !== undefined ? { yaw } : {}),
      ...(pitch !== undefined ? { pitch } : {}),
      ...(roll !== undefined ? { roll } : {}),
      ...(scale !== undefined ? { scale } : {}),
      ...(pose !== undefined ? { pose } : {}),
      ...(headYaw !== undefined ? { headYaw } : {}),
      ...(headPitch !== undefined ? { headPitch } : {}),
    }];
  });
  return { ...stage, objects };
}

/** Composes a shot's 3D stage at time fraction `at` (`0..1`), applying overrides and animated objectTracks. */
export function composeShotStageAt(
  stage: FilmStage,
  overrides: readonly StageObjectOverride[] = [],
  objectTracks: readonly StageObjectTrack[] = [],
  at = 0,
): FilmStage {
  const composed = composeShotStage(stage, overrides);
  if (!objectTracks.length) return composed;
  const tracksById = new Map(objectTracks.map((track) => [track.objectId, track]));
  return {
    ...composed,
    objects: composed.objects.map((prop) => {
      const track = tracksById.get(prop.id);
      return track ? sampleStageObjectTrack(track, prop, at) : prop;
    }),
  };
}

export function isFilmStage(value: unknown, isLocalPath: (value: unknown) => value is string): value is FilmStage {
  if (!object(value) || value.version !== 1 || !Array.isArray(value.objects) || value.objects.length > FILM_STAGE_MAX_OBJECTS ||
    value.overview !== undefined && !isStageCameraPose(value.overview)) return false;
  const ids = new Set<string>();
  return value.objects.every((prop: unknown) => {
    if (!object(prop) || typeof prop.id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(prop.id) || ids.has(prop.id) ||
      typeof prop.name !== "string" || prop.name.length > 160 || !isPoint(prop.position) || !within(prop.yaw, -360, 360) ||
      !within(prop.scale, FILM_STAGE_SCALE.min, FILM_STAGE_SCALE.max) || typeof prop.color !== "string" || !/^#[0-9a-f]{6}$/i.test(prop.color) ||
      (prop.visible !== undefined && typeof prop.visible !== "boolean") ||
      (prop.pitch !== undefined && !within(prop.pitch, -360, 360)) ||
      (prop.roll !== undefined && !within(prop.roll, -360, 360)) ||
      (prop.pose !== undefined && (prop.kind !== "person" || !isStagePersonPose(prop.pose))) ||
      (prop.headYaw !== undefined && (prop.kind !== "person" || !within(prop.headYaw, -90, 90))) ||
      (prop.headPitch !== undefined && (prop.kind !== "person" || !within(prop.headPitch, -45, 45)))) return false;
    ids.add(prop.id);
    const size = prop.size;
    if (size !== undefined && (prop.kind !== "block" || !object(size) || !FILM_STAGE_AXES.every((axis) => within(size[axis], 0.01, 200)))) return false;
    return prop.kind === "model" ? isLocalPath(prop.path) && /\.glb$/i.test(prop.path) && (prop.scaleMode === undefined || prop.scaleMode === "native")
      : FILM_STAGE_PRIMITIVES.some((kind) => kind === prop.kind) && prop.path === undefined && prop.scaleMode === undefined;
  });
}

export function isStageCameraPose(value: unknown): value is StageCameraPose {
  if (!object(value) || !isPoint(value.position) || !isPoint(value.target) || !within(value.focalLength, FILM_STAGE_FOCAL_LENGTHS.min, FILM_STAGE_FOCAL_LENGTHS.max)) return false;
  const { position, target } = value;
  return FILM_STAGE_AXES.some((axis) => position[axis] !== target[axis]);
}

export function isStageCameraTrack(value: unknown): value is StageCameraKey[] {
  if (!Array.isArray(value) || value.length > FILM_STAGE_MAX_CAMERA_KEYS) return false;
  let previous = -1;
  return value.every((key: unknown) => {
    if (!object(key) || !within(key.at, 0, 1) || key.at <= previous || !isStageCameraPose(key)) return false;
    previous = key.at;
    return true;
  });
}

export function sampleStageCamera(track: readonly StageCameraKey[], at: number): StageCameraPose {
  const first = track[0];
  if (!first || at <= first.at) return first ?? DEFAULT_STAGE_CAMERA;
  const next = track.findIndex((item) => item.at >= at);
  if (next < 0) return track[track.length - 1]!;
  const start = track[next - 1]!;
  const end = track[next]!;
  const mix = (a: number, b: number) => a + (b - a) * (at - start.at) / (end.at - start.at);
  const blend = (a: StagePoint, b: StagePoint) => ({ x: mix(a.x, b.x), y: mix(a.y, b.y), z: mix(a.z, b.z) });
  return { position: blend(start.position, end.position), target: blend(start.target, end.target), focalLength: mix(start.focalLength, end.focalLength) };
}
