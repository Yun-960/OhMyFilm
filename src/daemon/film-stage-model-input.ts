import { Type } from "typebox";
import { FILM_STAGE_MAX_OBJECTS } from "../shared/film-stage.js";
import { STAGE_GLB_MAX_NODES } from "./film-stage-model.js";

const exact = { additionalProperties: false };
const id = Type.String({ pattern: "^[A-Za-z0-9_-]{1,100}$" });
const stageModel = { sceneId: id, objectId: id };

export const inspectStageModelInput = Type.Object({
  ...stageModel,
  offset: Type.Optional(Type.Integer({ minimum: 0, maximum: STAGE_GLB_MAX_NODES, description: "Pass nextOffset to read the next page of nodes." })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: "Number of nodes to return. Defaults to 60." })),
}, exact);

export const splitStageModelInput = Type.Object({
  ...stageModel,
  revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1, description: "Current revision returned by get_film." }),
  sourceHash: Type.String({ pattern: "^[0-9a-f]{64}$", description: "Source fingerprint returned by inspect_stage_model." }),
  nodeIds: Type.Array(Type.Integer({ minimum: 0, maximum: STAGE_GLB_MAX_NODES - 1 }), { minItems: 1, maxItems: FILM_STAGE_MAX_OBJECTS, uniqueItems: true,
    description: "Default-scene GLB node IDs from inspection. Selected subtrees must not overlap." }),
}, exact);
