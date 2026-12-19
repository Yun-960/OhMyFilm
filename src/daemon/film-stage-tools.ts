import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { inspectStageSpatial } from "../shared/film-stage-spatial.js";
import { stageTemplateModelIds } from "../shared/film-stage-templates.js";
import { composeShotStageAt, FILM_STAGE_MAX_OBJECTS, isStageCameraPose, sampleStageCamera, type FilmStage, type StageCameraPose } from "../shared/film-stage.js";
import { PREVIS_RENDER_MAX_HEIGHT, PREVIS_RENDER_MAX_PIXELS, PREVIS_RENDER_MAX_VIEWS, PREVIS_RENDER_MAX_WIDTH,
  type PrevisRender, type PrevisRenderView } from "../shared/previs-render.js";
import { editStageObjectsInput, filmStageTemplateInput, placeLibraryModelInput, shotObjectTracksInput, stageCameraPoseInput } from "./film-previs-input.js";
import { STAGE_LIBRARY_SEARCH_LIMIT, type FilmStageLibrary } from "./film-stage-library.js";
import { inspectStageModelInput, splitStageModelInput } from "./film-stage-model-input.js";
import { FilmError, type FilmStore } from "./film-store.js";

const exact = { additionalProperties: false };
const keyword = Type.String({ maxLength: 400 });
const id = Type.String({ pattern: "^[A-Za-z0-9_-]{1,100}$" });
const viewKind = Type.Union([Type.Literal("overview"), Type.Literal("top"), Type.Literal("shot")]);
const previewCameraInputs = {
  hidePeople: Type.Optional(Type.Boolean({ description: "Hide person stand-ins in these rendered images." })),
  camera: Type.Optional(Type.Object(stageCameraPoseInput.properties, {
    ...exact, description: "A temporary camera position, look-at target and focal length. It is never added to a camera track.",
  })),
};
const text = (value: unknown) => ({ type: "text" as const, text: JSON.stringify(value) });
const image = (data: string, mimeType = "image/jpeg") => ({ type: "image" as const, data, mimeType });

function eyeLevelPose(overview: StageCameraPose, distance: number): StageCameraPose {
  const { position, target } = overview;
  const heading = Math.atan2(position.x - target.x, position.z - target.z);
  return {
    position: { x: target.x + Math.sin(heading) * distance, y: 1.65, z: target.z + Math.cos(heading) * distance },
    target: { x: target.x, y: 1.4, z: target.z },
    focalLength: 24,
  };
}

function visibleStage(stage: FilmStage, hidePeople = false, hiddenObjectIds: readonly string[] = []): FilmStage {
  if (!hidePeople && !hiddenObjectIds.length) return stage;
  const hidden = new Set(hiddenObjectIds);
  for (const id of hidden) {
    if (!stage.objects.some((object) => object.id === id)) throw new FilmError(`Stage object ${id} was not found in this scene.`, 404);
  }
  return { ...stage, objects: stage.objects.filter(({ id, kind }) => !hidden.has(id) && !(hidePeople && kind === "person")) };
}

export function createFilmStageTools(projectId: string, film: FilmStore, library: FilmStageLibrary | undefined, render?: PrevisRender): ToolDefinition[] {
  const tools: ToolDefinition[] = [];
  tools.push(defineTool({
    name: "edit_stage_objects",
    label: "Edit shared scene objects",
    description: "Apply an ordered batch of object updates, duplicates and deletions to one shared scene. Supports visibility, transform, person pose/headYaw/headPitch, and automatic lookAt orientation toward another objectId or world position. Copies share the same GLB. Pass the current revision from get_film. Use set_shot_object_overrides or set_shot_object_tracks to change only one shot.",
    parameters: editStageObjectsInput,
    execute: async (_callId, input, signal) => {
      const { document, createdObjectIds } = await film.editStageObjects(projectId, input, signal);
      return { content: [text({ revision: document.revision, sceneId: input.sceneId, createdObjectIds })], details: {} };
    },
  }), defineTool({
    name: "set_shot_object_tracks",
    label: "Animate shot stage objects",
    description: "Save time-interpolated walking/movement and pose keyframes (objectTracks) for stage objects in one shot (0..1 fraction of shot duration). Supports lookAt per keyframe to keep characters facing targets as they move. Animated tracks play in the 3D preview, render_previs_preview (at frame), and export_previs_clip.",
    parameters: shotObjectTracksInput,
    execute: async (_callId, input, signal) => {
      const document = await film.setShotObjectTracks(projectId, input, signal);
      const shot = document.shots.find(({ id }) => id === input.shotId);
      return { content: [text({ revision: document.revision, shotId: input.shotId, objectTracks: shot?.objectTracks ?? [] })], details: {} };
    },
  }), defineTool({
    name: "inspect_stage_spatial",
    label: "Inspect 3D stage collisions, framing, and sightlines",
    description: "Pure-geometry 3D spatial check (no renderer window required). Detects object overlaps/interpenetrations vs room containments, camera framing/occlusion for the shot or temporary camera, and character eye-line angles/occlusion with recommendedYaw and recommendedHeadPitch. Use precision=\"bounds\" (default) for fast AABB screening or precision=\"mesh\" for BVH triangle-mesh verification that eliminates false overlaps on concave architecture (such as roof eaves or doorways) and reports exact mesh clearance.",
    parameters: Type.Object({
      sceneId: id,
      shotId: Type.Optional(id),
      frame: Type.Optional(Type.Number({ minimum: 0, maximum: 1, description: "Fraction (0..1) of the shot to evaluate cameraTrack and objectTracks. Defaults to 0." })),
      precision: Type.Optional(Type.Union([Type.Literal("bounds"), Type.Literal("mesh")], {
        description: "Detection precision: \"bounds\" (fast real-GLB AABB bounds, default) or \"mesh\" (BVH triangle-mesh intersection, clearance distance, and ray-triangle occlusion).",
      })),
      camera: Type.Optional(Type.Object(stageCameraPoseInput.properties, {
        ...exact, description: "Optional temporary camera pose to evaluate framing and occlusion instead of the shot camera.",
      })),
      focusObjectIds: Type.Optional(Type.Array(id, { maxItems: FILM_STAGE_MAX_OBJECTS, uniqueItems: true })),
      sightlinePairs: Type.Optional(Type.Array(Type.Array(id, { minItems: 2, maxItems: 2 }), { maxItems: 30, description: "Explicit [fromObjectId, toObjectId] sightline pairs to check. Defaults to all visible person pairs." })),
      overlapToleranceMeters: Type.Optional(Type.Number({ minimum: 0, maximum: 1, description: "Minimum penetration depth in meters to flag as an overlap. Defaults to 0.02." })),
    }, exact),
    execute: async (_callId, input, signal) => {
      if (input.camera && !isStageCameraPose(input.camera)) throw new FilmError("Choose a camera position and a different look-at target.");
      const sightlinePairs = input.sightlinePairs?.map((pair): readonly [string, string] => {
        if (pair.length !== 2) throw new FilmError("Each sightlinePairs entry must contain exactly [fromObjectId, toObjectId].");
        return [pair[0]!, pair[1]!];
      });
      const document = await film.read(projectId);
      const scene = document.scenes.find(({ id }) => id === input.sceneId);
      if (!scene?.stage?.objects.length) throw new FilmError("Choose a scene with a saved 3D stage.", 404);
      const shot = input.shotId ? document.shots.find(({ id }) => id === input.shotId) : undefined;
      if (input.shotId && (!shot || shot.sceneId !== scene.id)) throw new FilmError(`Shot ${input.shotId} does not belong to this scene.`, 404);
      const fraction = input.frame ?? 0;
      const precision = input.precision ?? "bounds";
      const composed = shot
        ? composeShotStageAt(scene.stage, shot.objectOverrides, shot.objectTracks, fraction)
        : scene.stage;
      const camera = input.camera
        ?? (shot?.cameraTrack?.length ? sampleStageCamera(shot.cameraTrack, fraction) : scene.stage.overview);
      const modelGeometriesByPath = precision === "mesh"
        ? await film.resolveStageModelGeometries(projectId, composed, signal)
        : undefined;
      const modelBoundsByPath = precision === "bounds"
        ? await film.resolveStageModelBounds(projectId, composed, signal)
        : undefined;
      const inspection = inspectStageSpatial(composed, {
        precision,
        camera,
        focusObjectIds: input.focusObjectIds,
        sightlinePairs,
        overlapToleranceMeters: input.overlapToleranceMeters,
        ...(modelBoundsByPath ? { modelBoundsByPath } : {}),
        ...(modelGeometriesByPath ? { modelGeometriesByPath } : {}),
      });
      return {
        content: [text({
          revision: document.revision,
          sceneId: scene.id,
          ...(shot ? { shotId: shot.id, frame: fraction } : {}),
          ...inspection,
        })],
        details: {},
      };
    },
  }));
  if (library) tools.push(
    defineTool({
      name: "search_3d_library",
      label: "Search built-in 3D models",
      description: "Find built-in GLB models by Chinese or English query, category, or style. Returns source and license metadata, and optionally a numbered contact sheet of actual thumbnails.",
      parameters: Type.Object({
        query: Type.Optional(keyword),
        category: Type.Optional(Type.Union([Type.Literal("architecture"), Type.Literal("furniture"), Type.Literal("props"), Type.Literal("nature"), Type.Literal("transport"), Type.Literal("people")])),
        style: Type.Optional(keyword),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: STAGE_LIBRARY_SEARCH_LIMIT })),
        includeThumbnails: Type.Optional(Type.Boolean()),
      }, exact),
      execute: async (_callId, input) => {
        const { items, preview } = await library.searchModels(input);
        return { content: [text({ items }), ...(preview ? [image(preview.data, preview.mimeType)] : [])], details: {} };
      },
    }),
    defineTool({
      name: "search_stage_templates",
      label: "Search built-in set templates",
      description: "Find complete Film sets by Chinese or English query, category, era, space and requirements. Use the returned template ID in apply_stage_template. Inspect matchType and matchedRequirements to distinguish related suggestions from direct matches. Optional contact sheet shows each numbered set.",
      parameters: Type.Object({
        query: Type.Optional(keyword),
        category: Type.Optional(Type.Union([Type.Literal("modern"), Type.Literal("period"), Type.Literal("exterior")])),
        genre: Type.Optional(keyword),
        space: Type.Optional(Type.Union([Type.Literal("interior"), Type.Literal("exterior")])),
        requirements: Type.Optional(Type.Array(keyword, { maxItems: 12 })),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: STAGE_LIBRARY_SEARCH_LIMIT })),
        includePreviews: Type.Optional(Type.Boolean()),
      }, exact),
      execute: async (_callId, input) => {
        const { items, preview } = await library.searchTemplates(input);
        return { content: [text({ items }), ...(preview ? [image(preview.data, preview.mimeType)] : [])], details: {} };
      },
    }),
    defineTool({
      name: "place_library_model",
      label: "Place a built-in 3D model in a film scene",
      description: "Import and place a GLB from search_3d_library by assetId. Use the target sceneId and current revision from get_film. The saved model is a portable project asset, and identical imports reuse its file.",
      parameters: placeLibraryModelInput,
      execute: async (_callId, input, signal) => {
        const { document, sceneId, object, reusedAsset } = await film.placeLibraryModel(projectId, input, signal);
        return { content: [text({ revision: document.revision, sceneId, object, reusedAsset })], details: {} };
      },
    }),
    defineTool({
      name: "apply_stage_template",
      label: "Preview or apply a built-in scene template",
      description: "Use a template ID from search_stage_templates and the current revision from get_film. Preview is read-only and renders overview, top and eye-level views in the desktop app. Preview accepts hidePeople and a camera override for the eye-level view. Replace or merge targets sceneId. New creates a scene and an opening shot. Camera tracks are kept unless preserveCameraTracks is explicitly false.",
      parameters: Type.Object({ ...filmStageTemplateInput.properties, ...previewCameraInputs }, exact),
      execute: async (_callId, input, signal) => {
        const { camera, hidePeople, ...operation } = input;
        if (input.mode !== "preview") {
          if (camera !== undefined || hidePeople !== undefined) throw new FilmError("Temporary cameras and visibility apply to previews only.");
          const { document, sceneId, shotId } = await film.applyStageTemplate(projectId, operation, signal);
          return { content: [text({ revision: document.revision, sceneId, shotId, stage: document.scenes.find(({ id }) => id === sceneId)?.stage })], details: {} };
        }
        if (camera && !isStageCameraPose(camera)) throw new FilmError("Choose a camera position and a different look-at target.");
        const document = await film.read(projectId);
        if (input.revision !== document.revision) throw new FilmError("The film changed. Read get_film for the current revision.", 409);
        if (input.sceneId && !document.scenes.some(({ id }) => id === input.sceneId)) throw new FilmError("Film scene not found.", 404);
        const template = await library.getTemplate(input.templateId);
        if (!template) throw new FilmError("Stage template not found.", 404);
        const builtinModelIds = stageTemplateModelIds(template);
        const stage = await library.assembleTemplate(template, new Map(builtinModelIds.map((id) => [id, `previs-library/${id}.glb`])), input.locale ?? "en");
        const views: PrevisRenderView[] = [
          { kind: "overview" }, { kind: "top" },
          camera ? { kind: "shot", pose: camera }
            : { kind: "shot", pose: eyeLevelPose(template.overview, template.tags.space === "exterior" ? 5 : 2.8), avoidNearOcclusion: true },
        ];
        const preview = await render?.({ projectId, stage: visibleStage(stage, hidePeople), builtinModelIds, views, width: 960, height: 540, showGrid: false }, signal);
        return {
          content: [text({ revision: document.revision, templateId: template.id, sceneId: input.sceneId, objects: stage.objects,
            views: preview ? ["overview", "top", camera ? "custom" : "eye-level"] : [], renderingAvailable: Boolean(render) }),
          ...(preview?.images.map((data) => image(data)) ?? [])],
          details: {},
        };
      },
    }),
  );
  if (render) tools.push(defineTool({
    name: "render_previs_preview",
    label: "Render whitebox views and shot frames",
    description: "Return rendered stills of a saved Film scene. Use shotIds and frame (0 to 1) to sample saved cameras with each shot's object overrides, or camera for a temporary view of the shared scene. Hide person stand-ins or specified stage object IDs for these images. Results are temporary by default. For saveToProject, pass the latest revision.",
    parameters: Type.Object({
      sceneId: id,
      ...previewCameraInputs,
      hiddenObjectIds: Type.Optional(Type.Array(id, { maxItems: FILM_STAGE_MAX_OBJECTS, uniqueItems: true,
        description: "Stage object IDs to hide in this render. A single grouped GLB is one stage object." })),
      shotIds: Type.Optional(Type.Array(id, { maxItems: PREVIS_RENDER_MAX_VIEWS, uniqueItems: true })),
      views: Type.Optional(Type.Array(viewKind, { minItems: 1, maxItems: 3, uniqueItems: true })),
      frame: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
      resolution: Type.Optional(Type.String({ pattern: "^[0-9]{2,4}x[0-9]{2,3}$", description: "Defaults to 960x540. Maximum 1280x720." })),
      showGrid: Type.Optional(Type.Boolean()),
      saveToProject: Type.Optional(Type.Boolean()),
      revision: Type.Optional(Type.Integer({ minimum: 0 })),
    }, exact),
    execute: async (_callId, input, signal) => {
      if (input.camera && !isStageCameraPose(input.camera)) throw new FilmError("Choose a camera position and a different look-at target.");
      const document = await film.read(projectId);
      if ((input.saveToProject || input.revision !== undefined) && input.revision !== document.revision) {
        throw new FilmError("Read get_film for the current revision before saving or verifying a preview.", 409);
      }
      const scene = document.scenes.find(({ id }) => id === input.sceneId);
      if (!scene?.stage?.objects.length) throw new FilmError("Choose a scene with a saved 3D stage.", 404);
      const sceneShots = document.shots.filter(({ sceneId }) => sceneId === scene.id);
      const shots = input.shotIds?.map((id) => {
        const shot = sceneShots.find((item) => item.id === id);
        if (!shot) throw new FilmError(`Shot ${id} does not belong to this scene.`, 404);
        return shot;
      }) ?? sceneShots.filter(({ cameraTrack }) => cameraTrack?.length);
      const kinds = input.views ?? (input.shotIds?.length ? ["shot"] : input.camera ? [] : ["overview"]);
      const fraction = input.frame ?? 0;
      const requested: Array<{ view: PrevisRenderView; custom?: true; shotId?: string; seconds?: number }> = [];
      for (const kind of kinds) {
        if (kind !== "shot") { requested.push({ view: { kind } }); continue; }
        if (!shots.length) throw new FilmError("Save camera tracks before requesting shot views.");
        for (const shot of shots) {
          if (!shot.cameraTrack?.length) throw new FilmError(`Shot ${shot.id} has no saved camera track.`);
          requested.push({ view: { kind, pose: sampleStageCamera(shot.cameraTrack, fraction),
            ...(shot.objectOverrides?.length ? { objectOverrides: shot.objectOverrides } : {}),
            ...(shot.objectTracks?.length ? { objectTracks: shot.objectTracks, frame: fraction } : {}) }, shotId: shot.id,
            seconds: Math.round(shot.durationSeconds * fraction * 1000) / 1000 });
        }
      }
      if (input.camera) requested.push({ view: { kind: "shot", pose: input.camera }, custom: true });
      const [width = 960, height = 540] = (input.resolution ?? "960x540").split("x").map(Number);
      if (width < 1 || height < 1 || width > PREVIS_RENDER_MAX_WIDTH || height > PREVIS_RENDER_MAX_HEIGHT ||
        requested.length > PREVIS_RENDER_MAX_VIEWS || requested.length * width * height > PREVIS_RENDER_MAX_PIXELS)
        throw new FilmError("Request up to 12 views, at most 1280x720 per image and 7 megapixels per batch.");
      const { images } = await render({ projectId, stage: visibleStage(scene.stage, input.hidePeople, input.hiddenObjectIds), views: requested.map(({ view }) => view), width, height,
        showGrid: input.showGrid ?? false }, signal);
      const paths = input.saveToProject ? await film.savePrevisImages(projectId, document.revision,
        images.map((data, index) => ({ name: `previs-${requested[index]?.custom ? "custom" : requested[index]?.view.kind ?? "view"}-${index + 1}.jpg`, bytes: Buffer.from(data, "base64") })), signal) : [];
      return { content: [text({ sceneId: scene.id, revision: document.revision, width, height, frames: requested.map(({ view, custom, shotId, seconds }, index) =>
        ({ view: custom ? "custom" : view.kind, shotId, seconds, path: paths[index] })) }), ...images.map((data) => image(data))], details: {} };
    },
  }), defineTool({
    name: "export_previs_clip",
    label: "Export a shot's whitebox clip",
    description: "Render the saved 3D camera track and shot object overrides as a local 720p video in project assets. The clip is added as a shot video candidate by default. Set attachToShot to false to save it only in project assets. Requires the latest film revision and the desktop renderer.",
    parameters: Type.Object({
      revision: Type.Integer({ minimum: 0 }),
      sceneId: id,
      shotId: id,
      attachToShot: Type.Optional(Type.Boolean({ default: true })),
    }, exact),
    execute: async (_callId, input, signal) => {
      const result = await film.exportPrevisClip(projectId, input, render, signal);
      return {
        content: [text(result)],
        details: { artifact: { type: "video", path: result.path, mediaType: result.mediaType } },
      };
    },
  }));
  tools.push(
    defineTool({
      name: "inspect_stage_model",
      label: "Inspect nodes inside a stage GLB",
      description: "Read a stage model's GLB hierarchy and mesh bounds. Resolve nodes by ID even when names repeat. Use sourceHash and the current revision when splitting. Geometry already combined inside a mesh stays together.",
      parameters: inspectStageModelInput,
      execute: async (_callId, input, signal) => ({
        content: [text(await film.inspectStageModel(projectId, input, signal))], details: {},
      }),
    }),
    defineTool({
      name: "inspect_stage_model_topology",
      label: "Inspect 3D model mesh topology",
      description: "Inspect a stage GLB model's welded triangle topology: triangle count, open boundary edges, non-manifold edges, watertightness (`isWatertight`), and recommended spatial check levels. Useful before deciding whether a model is a closed solid or an open architectural shell.",
      parameters: Type.Object({
        sceneId: id,
        objectId: id,
      }, exact),
      execute: async (_callId, { sceneId, objectId }, signal) => ({
        content: [text(await film.inspectStageModelTopology(projectId, sceneId, objectId, signal))], details: {},
      }),
    }),
    defineTool({
      name: "split_stage_model",
      label: "Split GLB nodes into editable stage objects",
      description: "Extract non-overlapping static nodes from inspect_stage_model into independent objects. Use the current film revision and the inspected sourceHash. The other geometry remains on stage without duplicate copies, and the source GLB stays in the project.",
      parameters: splitStageModelInput,
      execute: async (_callId, input, signal) => {
        const { document, ...result } = await film.splitStageModel(projectId, input, signal);
        return { content: [text({ revision: document.revision, ...result })], details: {} };
      },
    }),
  );
  return tools;
}
