export const FILM_STAGE_MAX_OBJECTS = 48;
export const FILM_STAGE_MAX_CAMERA_KEYS = 32;
export const FILM_STAGE_COORDINATE_LIMIT = 100;
export const FILM_STAGE_FOCAL_LENGTHS = { min: 12, max: 200 } as const;
export const FILM_STAGE_SCALE = { min: 0.05, max: 20 } as const;
export const FILM_STAGE_PRIMITIVES = ["person", "block", "sphere"] as const;
export const FILM_STAGE_AXES = ["x", "y", "z"] as const;

export type StagePrimitive = typeof FILM_STAGE_PRIMITIVES[number];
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

export function isStageObjectOverrides(value: unknown): value is StageObjectOverride[] {
  if (!Array.isArray(value) || value.length > FILM_STAGE_MAX_OBJECTS) return false;
  const ids = new Set<string>();
  return value.every((item: unknown) => {
    if (!object(item) || typeof item.objectId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(item.objectId) || ids.has(item.objectId)) return false;
    ids.add(item.objectId);
    const { visible, position, yaw, pitch, roll, scale } = item;
    return [visible, position, yaw, pitch, roll, scale].some((value) => value !== undefined) &&
      (visible === undefined || typeof visible === "boolean") &&
      (position === undefined || isPoint(position)) &&
      (yaw === undefined || within(yaw, -360, 360)) &&
      (pitch === undefined || within(pitch, -360, 360)) &&
      (roll === undefined || within(roll, -360, 360)) &&
      (scale === undefined || within(scale, FILM_STAGE_SCALE.min, FILM_STAGE_SCALE.max));
  });
}

export function composeShotStage(stage: FilmStage, overrides: readonly StageObjectOverride[] = []): FilmStage {
  if (!overrides.length && stage.objects.every((prop) => prop.visible !== false)) return stage;
  const byId = new Map(overrides.map(({ objectId, ...state }) => [objectId, state]));
  const objects = stage.objects.flatMap((prop) => {
    const state = byId.get(prop.id);
    if ((state?.visible ?? prop.visible) === false) return [];
    if (!state) return [prop];
    const { visible, position, yaw, pitch, roll, scale } = state;
    return [{
      ...prop,
      ...(visible !== undefined ? { visible } : {}),
      ...(position !== undefined ? { position } : {}),
      ...(yaw !== undefined ? { yaw } : {}),
      ...(pitch !== undefined ? { pitch } : {}),
      ...(roll !== undefined ? { roll } : {}),
      ...(scale !== undefined ? { scale } : {}),
    }];
  });
  return { ...stage, objects };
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
      (prop.roll !== undefined && !within(prop.roll, -360, 360))) return false;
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
