import { Type } from "typebox";
import {
  FILM_STAGE_COORDINATE_LIMIT, FILM_STAGE_FOCAL_LENGTHS, FILM_STAGE_MAX_CAMERA_KEYS, FILM_STAGE_MAX_OBJECT_KEYS,
  FILM_STAGE_MAX_OBJECTS, FILM_STAGE_PERSON_POSES, FILM_STAGE_PRIMITIVES, FILM_STAGE_SCALE,
} from "../shared/film-stage.js";
import { FILM_MAX_SHOTS } from "../shared/film.js";

const exact = { additionalProperties: false } as const;
const id = Type.String({ pattern: "^[A-Za-z0-9_-]{1,100}$" });
const coordinate = Type.Number({ minimum: -FILM_STAGE_COORDINATE_LIMIT, maximum: FILM_STAGE_COORDINATE_LIMIT });
const point = Type.Object({ x: coordinate, y: coordinate, z: coordinate }, exact);
const edge = Type.Number({ minimum: 0.01, maximum: 200 });
const personPose = Type.Union(
  FILM_STAGE_PERSON_POSES.map((pose) => Type.Literal(pose)),
  { description: "Articulated pose preset for person stand-ins." },
);
const headYaw = Type.Number({ minimum: -90, maximum: 90, description: "Relative head turn left/right in degrees (-90..90) for person stand-ins." });
const headPitch = Type.Number({ minimum: -45, maximum: 45, description: "Relative head tilt up/down in degrees (-45..45; positive tilts downward) for person stand-ins." });
export const stageLookAtInput = Type.Object({
  objectId: Type.Optional(id),
  position: Type.Optional(point),
  includeHeadPitch: Type.Optional(Type.Boolean({ description: "For person objects, also compute headPitch to look up/down at the target eye or center height." })),
}, { ...exact, description: "Automatically orient yaw (and optional headPitch) to face a target objectId or world position. Supply either objectId or position." });
const stageObject = Type.Object({
  id, name: Type.String({ maxLength: 160 }),
  kind: Type.Union([...FILM_STAGE_PRIMITIVES, "model" as const].map((kind) => Type.Literal(kind))),
  path: Type.Optional(Type.String({ maxLength: 1000, description: "Path to an existing project GLB when kind is model. Omit for primitives." })),
  position: point,
  yaw: Type.Number({ minimum: -360, maximum: 360, description: "Rotation around the vertical axis, in degrees." }),
  pitch: Type.Optional(Type.Number({ minimum: -360, maximum: 360, description: "Tilt around the local X axis, in degrees." })),
  roll: Type.Optional(Type.Number({ minimum: -360, maximum: 360, description: "Rotation around the local Z axis, in degrees." })),
  scale: Type.Number({ minimum: FILM_STAGE_SCALE.min, maximum: FILM_STAGE_SCALE.max }),
  color: Type.String({ pattern: "^#[0-9a-fA-F]{6}$" }),
  visible: Type.Optional(Type.Boolean()),
  scaleMode: Type.Optional(Type.Literal("native", { description: "Use the GLB origin and original units in meters." })),
  size: Type.Optional(Type.Object({ x: edge, y: edge, z: edge }, { ...exact, description: "Block dimensions in stage meters." })),
  pose: Type.Optional(personPose),
  headYaw: Type.Optional(headYaw),
  headPitch: Type.Optional(headPitch),
}, exact);
const focalLength = Type.Number({ minimum: FILM_STAGE_FOCAL_LENGTHS.min, maximum: FILM_STAGE_FOCAL_LENGTHS.max, description: "Focal length in millimeters." });
export const stageCameraPoseInput = Type.Object({ position: point, target: point, focalLength }, exact);
const cameraKey = Type.Object({
  at: Type.Number({ minimum: 0, maximum: 1, description: "Fraction of the shot's duration. Keys must be in ascending order without duplicates." }),
  ...stageCameraPoseInput.properties,
}, exact);

export const filmPrevisInput = Type.Object({
  revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1, description: "Current revision returned by get_film." }),
  sceneId: id,
  stage: Type.Optional(Type.Union([
    Type.Object({ version: Type.Literal(1), objects: Type.Array(stageObject, { maxItems: FILM_STAGE_MAX_OBJECTS }),
      overview: Type.Optional(stageCameraPoseInput) }, exact),
    Type.Null(),
  ], { description: "Replace the selected scene's arrangement. Omit to keep it, or pass null to clear it." })),
  shotTracks: Type.Optional(Type.Array(Type.Object({
    shotId: id,
    cameraTrack: Type.Union([Type.Array(cameraKey, { maxItems: FILM_STAGE_MAX_CAMERA_KEYS }), Type.Null()],
      { description: "Replace this shot's camera track, or pass null to clear it." }),
  }, exact), { maxItems: FILM_MAX_SHOTS, description: "Apply tracks only to the named shots in this scene. Omitted shots keep their tracks." })),
}, exact);

export const editStageObjectsInput = Type.Object({
  revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 }),
  sceneId: id,
  operations: Type.Array(Type.Union([
    Type.Object({
      action: Type.Union([Type.Literal("update"), Type.Literal("duplicate")]), objectId: id,
      name: Type.Optional(stageObject.properties.name),
      position: Type.Optional(point),
      yaw: Type.Optional(stageObject.properties.yaw),
      pitch: stageObject.properties.pitch,
      roll: stageObject.properties.roll,
      scale: Type.Optional(stageObject.properties.scale),
      visible: Type.Optional(Type.Boolean()),
      pose: Type.Optional(personPose),
      headYaw: Type.Optional(headYaw),
      headPitch: Type.Optional(headPitch),
      lookAt: Type.Optional(stageLookAtInput),
    }, exact),
    Type.Object({ action: Type.Literal("delete"), objectId: id }, exact),
  ]), { minItems: 1, maxItems: FILM_STAGE_MAX_OBJECTS }),
}, exact);

export const filmStageTemplateInput = Type.Object({
  revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 }),
  templateId: id,
  mode: Type.Union([Type.Literal("replace"), Type.Literal("merge"), Type.Literal("preview"), Type.Literal("new")]),
  sceneId: Type.Optional(id),
  shotId: Type.Optional(id),
  shotTitle: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  locale: Type.Optional(Type.Union([Type.Literal("en"), Type.Literal("zh")])),
  preserveCameraTracks: Type.Optional(Type.Boolean()),
}, exact);

export const placeLibraryModelInput = Type.Object({
  revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1, description: "Current revision returned by get_film." }),
  sceneId: id,
  assetId: Type.String({ pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$", maxLength: 44, description: "Built-in model ID returned by search_3d_library." }),
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 160 })),
  position: Type.Optional(Type.Object(point.properties, { ...exact, description: "Position in stage meters. Defaults to the origin on the floor." })),
  yaw: Type.Optional(Type.Number({ minimum: -360, maximum: 360, description: "Rotation around the vertical axis in degrees. Defaults to 0." })),
  scale: Type.Optional(Type.Number({ minimum: FILM_STAGE_SCALE.min, maximum: FILM_STAGE_SCALE.max,
    description: "Multiplier of the catalog placement size. 1 keeps the catalog size." })),
  locale: Type.Optional(Type.Union([Type.Literal("en"), Type.Literal("zh")])),
}, exact);

export const shotObjectOverridesInput = Type.Object({
  revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1, description: "Current revision returned by get_film." }),
  shotId: id,
  overrides: Type.Array(Type.Object({
    objectId: id,
    visible: Type.Optional(Type.Boolean()),
    position: Type.Optional(Type.Object(point.properties, { ...exact, description: "Absolute position in stage meters." })),
    yaw: Type.Optional(stageObject.properties.yaw),
    pitch: stageObject.properties.pitch,
    roll: stageObject.properties.roll,
    scale: Type.Optional(stageObject.properties.scale),
    pose: Type.Optional(personPose),
    headYaw: Type.Optional(headYaw),
    headPitch: Type.Optional(headPitch),
    lookAt: Type.Optional(stageLookAtInput),
  }, exact), { maxItems: FILM_STAGE_MAX_OBJECTS, description: "Update these scene objects in the selected shot. An entry with only objectId restores that object to its shared scene state." }),
  replace: Type.Optional(Type.Boolean({ description: "Replace the shot's complete override list. Pass an empty array with replace=true to restore the shared state of all objects." })),
}, exact);

const stageObjectKeyInput = Type.Object({
  at: Type.Number({ minimum: 0, maximum: 1, description: "Fraction of the shot's running time (0..1), strictly ascending." }),
  position: point,
  yaw: Type.Optional(stageObject.properties.yaw),
  lookAt: Type.Optional(stageLookAtInput),
  pitch: stageObject.properties.pitch,
  roll: stageObject.properties.roll,
  scale: Type.Optional(stageObject.properties.scale),
  pose: Type.Optional(personPose),
  headYaw: Type.Optional(headYaw),
  headPitch: Type.Optional(headPitch),
}, exact);

export const shotObjectTracksInput = Type.Object({
  revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1, description: "Current revision returned by get_film." }),
  shotId: id,
  tracks: Type.Array(Type.Object({
    objectId: id,
    keys: Type.Array(stageObjectKeyInput, { maxItems: FILM_STAGE_MAX_OBJECT_KEYS, description: "Ascending keyframes (0..1). Pass an empty array to clear this object's animation track." }),
  }, exact), { maxItems: FILM_STAGE_MAX_OBJECTS, description: "Per-object animated movement/pose tracks for this shot." }),
  replace: Type.Optional(Type.Boolean({ description: "Replace all objectTracks on this shot. Pass tracks=[] with replace=true to clear all object animations." })),
}, exact);
