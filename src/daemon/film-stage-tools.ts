import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { stageTemplateModelIds } from "../shared/film-stage-templates.js";
import { sampleStageCamera, type StageCameraPose } from "../shared/film-stage.js";
import { PREVIS_RENDER_MAX_HEIGHT, PREVIS_RENDER_MAX_PIXELS, PREVIS_RENDER_MAX_VIEWS, PREVIS_RENDER_MAX_WIDTH,
  type PrevisRender, type PrevisRenderView } from "../shared/previs-render.js";
import { filmStageTemplateInput } from "./film-previs-input.js";
import { STAGE_LIBRARY_SEARCH_LIMIT, type FilmStageLibrary } from "./film-stage-library.js";
import { FilmError, type FilmStore } from "./film-store.js";

const exact = { additionalProperties: false };
const keyword = Type.String({ maxLength: 400 });
const id = Type.String({ pattern: "^[A-Za-z0-9_-]{1,100}$" });
const viewKind = Type.Union([Type.Literal("overview"), Type.Literal("top"), Type.Literal("shot")]);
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

export function createFilmStageTools(projectId: string, film: FilmStore, library: FilmStageLibrary | undefined, render?: PrevisRender): ToolDefinition[] {
  const tools: ToolDefinition[] = [];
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
      description: "Find complete Film sets by Chinese or English query, category, genre, space, and requirements. Use the returned template ID in apply_stage_template. Optional contact sheet shows the catalog thumbnail of each numbered set.",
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
      name: "apply_stage_template",
      label: "Preview or apply a built-in scene template",
      description: "Use a template ID from search_stage_templates and the current revision from get_film. Preview is read-only and returns set images when desktop rendering is available. Replace or merge targets sceneId. New creates a scene and an opening shot. Camera tracks are kept unless preserveCameraTracks is explicitly false.",
      parameters: filmStageTemplateInput,
      execute: async (_callId, input, signal) => {
        if (input.mode !== "preview") {
          const { document, sceneId, shotId } = await film.applyStageTemplate(projectId, input, signal);
          return { content: [text({ revision: document.revision, sceneId, shotId, stage: document.scenes.find(({ id }) => id === sceneId)?.stage })], details: {} };
        }
        const document = await film.read(projectId);
        if (input.revision !== document.revision) throw new FilmError("The film changed. Read get_film for the current revision.", 409);
        if (input.sceneId && !document.scenes.some(({ id }) => id === input.sceneId)) throw new FilmError("Film scene not found.", 404);
        const template = await library.getTemplate(input.templateId);
        if (!template) throw new FilmError("Stage template not found.", 404);
        const builtinModelIds = stageTemplateModelIds(template);
        const stage = await library.assembleTemplate(template, new Map(builtinModelIds.map((id) => [id, `previs-library/${id}.glb`])), input.locale ?? "en");
        const views: PrevisRenderView[] = [
          { kind: "overview" }, { kind: "top" },
          { kind: "shot", pose: eyeLevelPose(template.overview, template.category === "exterior" ? 5 : 2.8) },
        ];
        const preview = await render?.({ projectId, stage, builtinModelIds, views, width: 960, height: 540, showGrid: false }, signal);
        return {
          content: [text({ revision: document.revision, templateId: template.id, sceneId: input.sceneId, objects: stage.objects,
            views: preview ? ["overview", "top", "eye-level"] : [], renderingAvailable: Boolean(render) }),
          ...(preview?.images.map((data) => image(data)) ?? [])],
          details: {},
        };
      },
    }),
  );
  if (render) tools.push(defineTool({
    name: "render_previs_preview",
    label: "Render whitebox views and shot frames",
    description: "Return actual rendered stills from a saved Film scene in the desktop background. Describe shot images using the returned order and timecode. Use shotIds for camera views, and frame as a fraction of the shot from 0 to 1. Results are temporary by default. For saveToProject, pass the latest revision.",
    parameters: Type.Object({
      sceneId: id,
      shotIds: Type.Optional(Type.Array(id, { maxItems: PREVIS_RENDER_MAX_VIEWS, uniqueItems: true })),
      views: Type.Optional(Type.Array(viewKind, { minItems: 1, maxItems: 3, uniqueItems: true })),
      frame: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
      resolution: Type.Optional(Type.String({ pattern: "^[0-9]{2,4}x[0-9]{2,3}$", description: "Defaults to 960x540. Maximum 1280x720." })),
      showGrid: Type.Optional(Type.Boolean()),
      saveToProject: Type.Optional(Type.Boolean()),
      revision: Type.Optional(Type.Integer({ minimum: 0 })),
    }, exact),
    execute: async (_callId, input, signal) => {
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
      const kinds = input.views ?? (input.shotIds?.length ? ["shot"] : ["overview"]);
      const fraction = input.frame ?? 0;
      const requested: Array<{ view: PrevisRenderView; shotId?: string; seconds?: number }> = [];
      for (const kind of kinds) {
        if (kind !== "shot") { requested.push({ view: { kind } }); continue; }
        if (!shots.length) throw new FilmError("Save camera tracks before requesting shot views.");
        for (const shot of shots) {
          if (!shot.cameraTrack?.length) throw new FilmError(`Shot ${shot.id} has no saved camera track.`);
          requested.push({ view: { kind, pose: sampleStageCamera(shot.cameraTrack, fraction) }, shotId: shot.id,
            seconds: Math.round(shot.durationSeconds * fraction * 1000) / 1000 });
        }
      }
      const [width = 960, height = 540] = (input.resolution ?? "960x540").split("x").map(Number);
      if (width < 1 || height < 1 || width > PREVIS_RENDER_MAX_WIDTH || height > PREVIS_RENDER_MAX_HEIGHT ||
        requested.length > PREVIS_RENDER_MAX_VIEWS || requested.length * width * height > PREVIS_RENDER_MAX_PIXELS)
        throw new FilmError("Request up to 12 views, at most 1280x720 per image and 7 megapixels per batch.");
      const { images } = await render({ projectId, stage: scene.stage, views: requested.map(({ view }) => view), width, height,
        showGrid: input.showGrid ?? false }, signal);
      const paths = input.saveToProject ? await film.savePrevisImages(projectId, document.revision,
        images.map((data, index) => ({ name: `previs-${requested[index]?.view.kind ?? "view"}-${index + 1}.jpg`, bytes: Buffer.from(data, "base64") })), signal) : [];
      return { content: [text({ sceneId: scene.id, revision: document.revision, width, height, frames: requested.map(({ view, shotId, seconds }, index) =>
        ({ view: view.kind, shotId, seconds, path: paths[index] })) }), ...images.map((data) => image(data))], details: {} };
    },
  }));
  return tools;
}
