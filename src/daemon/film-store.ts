import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Check } from "typebox/value";
import { AUDIO_KINDS } from "../shared/audio.js";
import type { RunToolRequest, ToolRunFile, VideoGenerationReference, WorkspaceFile } from "../shared/contracts.js";
import type { FilmStageTemplateResult, PlaceLibraryModelResult } from "../shared/film-stage-operation.js";
import type { StageModelBounds, StageModelGeometry } from "../shared/film-stage-spatial.js";
import { stageTemplateModelIds } from "../shared/film-stage-templates.js";
import {
  composeShotStage, FILM_STAGE_AXES, FILM_STAGE_MAX_OBJECTS, FILM_STAGE_SCALE, isFilmStage, isStageCameraTrack,
  isStageObjectTracks, stageLookAtAngles,
  type FilmStage, type StageObject, type StageObjectKey, type StageObjectTrack, type StagePersonPose, type StagePoint,
} from "../shared/film-stage.js";
import type { FilmStoryboardDraft } from "../shared/film-storyboard.js";
import {
  emptyFilm, FILM_BODY_BYTES, FILM_FILE, FILM_MAX_CANDIDATES, FILM_MAX_SHOTS, filmObject,
  isFilmDocument, isFilmId, isFilmMediaKind, isFilmMediaPath, isFilmModel, isFilmRevision, isFilmVideoOptions, isFilmVideoRecoveryInput, pruneShotObjectOverrides,
  type FilmAttachRequest, type FilmCandidate, type FilmDeleteCandidateRequest, type FilmDocument, type FilmExportResult,
  type FilmGenerateRequest, type FilmGenerationJob, type FilmMediaKind, type FilmResumeRequest, type FilmShot,
  type FilmSubtitleExportResult,
} from "../shared/film.js";
import { PROJECT_DATA_DIRECTORY } from "../shared/project-layout.js";
import { isPrevisRenderClip, PREVIS_RENDER_MAX_CLIP_BYTES, PREVIS_RENDER_MAX_HEIGHT, PREVIS_RENDER_MAX_WIDTH, type PrevisRender } from "../shared/previs-render.js";
import { detectFilmShots } from "./film-analysis.js";
import { exportFilm, exportFilmSubtitles, type FilmExportOptions } from "./film-export.js";
import { editStageObjectsInput, filmPrevisInput, filmStageTemplateInput, placeLibraryModelInput, shotObjectOverridesInput, shotObjectTracksInput } from "./film-previs-input.js";
import type { FilmStageLibrary } from "./film-stage-library.js";
import { inspectStageModelInput, splitStageModelInput } from "./film-stage-model-input.js";
import { extractStageModelTriangles, inspectStageModel, inspectStageModelTopology, planStageModelSplit, readStageModel, stagePartPosition, STAGE_GLB_MAX_BYTES, writeStageModelSplit } from "./film-stage-model.js";
import { draftFilmStoryboard, filmStoryboardRequest, type StoryboardTextModels } from "./film-storyboard.js";
import { FILM_MAX_SOURCE_BYTES } from "./film-video.js";
import { GenerationShutdown } from "./media-task-journal.js";
import { realFolders } from "./project-layout.js";
import type { ProjectManager } from "./projects.js";
import { replaceFile } from "./replace-file.js";
import type { ToolRunner } from "./tools.js";
import { getWorkspaceMedia, listWorkspaceFiles } from "./workspace.js";

export class FilmError extends Error {
  constructor(message: string, readonly statusCode = 400) { super(message); }
}

const MAX_ACTIVE_OPERATIONS = 3;
const MAX_STAGE_BOUNDS_CACHE_ENTRIES = 256;
const MAX_STAGE_GEOMETRY_CACHE_ENTRIES = 48;
const stageModelBoundsCache = new Map<string, StageModelBounds>();
const stageModelGeometryCache = new Map<string, StageModelGeometry>();
const GENERATION_TOOLS: Record<FilmMediaKind, string> = {
  image: "generate-image", video: "generate-video", audio: "generate-audio",
};

interface FilmStoreOptions {
  projects: Pick<ProjectManager, "get" | "addMedia"> & Partial<Pick<ProjectManager, "deleteAsset">>;
  tools: Pick<ToolRunner, "prepare" | "runPrepared" | "file" | "supportsVideoRecovery" | "hasVideoRecovery" | "clearVideoRecovery">;
  textModels?: StoryboardTextModels;
  stageLibrary?: FilmStageLibrary;
  onChanged?: (projectId: string, paths: string[]) => void;
}

export class FilmStore {
  readonly #mutations = new Map<string, Promise<unknown>>();
  readonly #operations = new Map<string, { id: string; controller: AbortController }>();
  #closing = false;

  constructor(private readonly options: FilmStoreOptions) {}

  async read(projectId: string): Promise<FilmDocument> {
    const project = this.#project(projectId);
    const document = await readFilm(project.workspacePath);
    const activeId = this.#operations.get(projectId)?.id;
    if (!document.jobs) return document;
    // An interrupted request is visible after a restart. Reading never resubmits paid work.
    return {
      ...document,
      jobs: document.jobs.map(({ videoRecoveryInput, ...job }) => ({
        ...job,
        status: job.status === "running" && job.id !== activeId ? "interrupted" : job.status,
        // Duplicates and imports keep job history. The paid receipt belongs to the original project.
        ...(videoRecoveryInput?.projectId === projectId ? { videoRecoveryInput } : {}),
      })),
    };
  }

  async save(projectId: string, body: unknown): Promise<FilmDocument> {
    if (!filmObject(body)) throw new FilmError("Invalid film document.");
    const { jobs: _jobs, ...next } = body;
    if (!isFilmDocument(next)) throw new FilmError("Invalid film document or shot references.");
    return this.#mutate(projectId, async () => {
      const current = await this.#atRevision(projectId, next.revision);
      if (current.jobs?.some((job) => job.status === "running" && !next.shots.some((shot) => shot.id === job.shotId))) {
        throw new FilmError("Stop the shot's generation before removing it.", 409);
      }
      return this.#write(projectId, {
        version: 1, revision: current.revision, script: next.script, scenes: next.scenes, shots: next.shots,
        ...(next.audioTracks?.length ? { audioTracks: next.audioTracks } : {}),
        ...(current.jobs ? { jobs: current.jobs } : {}),
      });
    });
  }

  async savePrevis(projectId: string, body: unknown, signal?: AbortSignal): Promise<FilmDocument> {
    if (!Check(filmPrevisInput, body)) throw new FilmError("Invalid film 3D stage or camera track request.");
    const { revision, sceneId, stage, shotTracks = [] } = body;
    if (stage === undefined && !shotTracks.length) throw new FilmError("Include a stage or shot camera track to save.");
    if (stage && !isFilmStage(stage, isFilmMediaPath)) throw new FilmError("Invalid film 3D stage or model path.");
    if (shotTracks.some(({ cameraTrack }) => cameraTrack !== null && !isStageCameraTrack(cameraTrack))) {
      throw new FilmError("Invalid shot camera track. Use distinct camera and target positions and order the keys by time.");
    }
    const tracks = new Map(shotTracks.map(({ shotId, cameraTrack }) => [shotId, cameraTrack]));
    if (tracks.size !== shotTracks.length) throw new FilmError("Specify a shot's camera track only once.");

    signal?.throwIfAborted();
    const current = await this.#atRevision(projectId, revision);
    if (!current.scenes.some((scene) => scene.id === sceneId)) throw new FilmError("Film scene not found.", 404);
    const sceneShots = new Set(current.shots.filter((shot) => shot.sceneId === sceneId).map(({ id }) => id));
    if ([...tracks.keys()].some((id) => !sceneShots.has(id))) throw new FilmError("Every camera track shot must belong to the selected scene.");
    const models = new Set(stage?.objects.flatMap((item) => item.kind === "model" && item.path ? [item.path] : []));
    if (models.size) {
      const workspace = this.#project(projectId).workspacePath;
      for (const modelPath of models) {
        signal?.throwIfAborted();
        const media = await getWorkspaceMedia(workspace, modelPath);
        if (media.mediaType !== "model" || media.contentType !== "model/gltf-binary") throw new FilmError("Choose an existing project GLB for each model on the stage.");
      }
    }

    signal?.throwIfAborted();
    return this.save(projectId, {
      ...current,
      scenes: current.scenes.map((scene) => {
        if (scene.id !== sceneId || stage === undefined) return scene;
        const { stage: _previous, ...rest } = scene;
        return stage ? { ...rest, stage } : rest;
      }),
      shots: current.shots.map((shot) => {
        const track = tracks.get(shot.id);
        if (track === undefined) return shot;
        const { cameraTrack: _previous, ...rest } = shot;
        return track ? { ...rest, cameraTrack: track } : rest;
      }),
    });
  }

  async setShotObjectOverrides(projectId: string, body: unknown, signal?: AbortSignal): Promise<FilmDocument> {
    if (!Check(shotObjectOverridesInput, body)) throw new FilmError("Invalid shot object overrides.");
    if (new Set(body.overrides.map(({ objectId }) => objectId)).size !== body.overrides.length)
      throw new FilmError("Specify each shot object only once.");
    if (this.#project(projectId).type !== "film") throw new FilmError("Choose a film project.");
    return this.#mutate(projectId, async () => {
      const current = await this.#atRevision(projectId, body.revision);
      signal?.throwIfAborted();
      const shot = filmShot(current, body.shotId);
      const scene = current.scenes.find(({ id }) => id === shot.sceneId);
      const sceneObjects = new Map(scene?.stage?.objects.map((item) => [item.id, item]));
      const stored = body.replace ? [] : shot.objectOverrides?.filter(({ objectId }) => sceneObjects.has(objectId)) ?? [];
      const next = new Map(stored.map((override) => [override.objectId, override]));
      // Keep a live composed view so lookAt resolves against updated positions within the same batch.
      const composed = new Map<string, StageObject>(
        (scene?.stage ? composeShotStage(scene.stage, stored).objects : []).map((item) => [item.id, item]),
      );
      for (const { objectId, lookAt, ...state } of body.overrides) {
        const base = sceneObjects.get(objectId);
        if (!base) throw new FilmError(`Stage object ${objectId} does not belong to the shot's scene.`, 404);
        if ((state.pose !== undefined || state.headYaw !== undefined || state.headPitch !== undefined) && base.kind !== "person") {
          throw new FilmError("Pose and head angles apply only to person objects.");
        }
        if (lookAt === undefined && Object.values(state).every((value) => value === undefined)) {
          next.delete(objectId);
          composed.set(objectId, base);
          continue;
        }
        const merged = { ...next.get(objectId), objectId, ...state };
        if (lookAt) {
          const sourcePos = merged.position ?? base.position;
          const sourceScale = merged.scale ?? base.scale;
          const sourcePose = merged.pose ?? base.pose;
          const aimed = resolveStageLookAt(objectId, base.kind, sourcePos, sourceScale, sourcePose, lookAt, composed, sceneObjects);
          if (state.yaw === undefined) merged.yaw = aimed.yaw;
          if (lookAt.includeHeadPitch && base.kind === "person" && state.headPitch === undefined) {
            merged.headPitch = aimed.headPitch;
          }
        }
        next.set(objectId, merged);
        composed.set(objectId, { ...base, ...merged });
      }
      const { objectOverrides: _previous, ...original } = shot;
      const updated = next.size ? { ...original, objectOverrides: [...next.values()] } : original;
      return this.#write(projectId, replaceShot(current, updated));
    });
  }

  async setShotObjectTracks(projectId: string, body: unknown, signal?: AbortSignal): Promise<FilmDocument> {
    if (!Check(shotObjectTracksInput, body)) throw new FilmError("Invalid shot object tracks.");
    if (new Set(body.tracks.map(({ objectId }) => objectId)).size !== body.tracks.length)
      throw new FilmError("Specify each animated object only once.");
    if (this.#project(projectId).type !== "film") throw new FilmError("Choose a film project.");
    return this.#mutate(projectId, async () => {
      const current = await this.#atRevision(projectId, body.revision);
      signal?.throwIfAborted();
      const shot = filmShot(current, body.shotId);
      const scene = current.scenes.find(({ id }) => id === shot.sceneId);
      const sceneObjects = new Map(scene?.stage?.objects.map((item) => [item.id, item]));
      const composed = new Map<string, StageObject>(
        (scene?.stage ? composeShotStage(scene.stage, shot.objectOverrides).objects : []).map((item) => [item.id, item]),
      );
      const stored = body.replace ? [] : shot.objectTracks?.filter(({ objectId }) => sceneObjects.has(objectId)) ?? [];
      const next = new Map<string, StageObjectTrack>(stored.map((track) => [track.objectId, track]));
      for (const { objectId, keys } of body.tracks) {
        const base = sceneObjects.get(objectId);
        if (!base) throw new FilmError(`Stage object ${objectId} does not belong to the shot's scene.`, 404);
        if (!keys.length) {
          next.delete(objectId);
          continue;
        }
        const activeBase = composed.get(objectId) ?? base;
        const resolvedKeys: StageObjectKey[] = keys.map(({ lookAt, yaw, ...rest }) => {
          if ((rest.pose !== undefined || rest.headYaw !== undefined || rest.headPitch !== undefined) && base.kind !== "person") {
            throw new FilmError("Pose and head angles apply only to person objects.");
          }
          let resolvedYaw = yaw ?? activeBase.yaw;
          let resolvedHeadPitch = rest.headPitch;
          if (lookAt) {
            const aimed = resolveStageLookAt(
              objectId,
              base.kind,
              rest.position,
              rest.scale ?? activeBase.scale,
              rest.pose ?? activeBase.pose,
              lookAt,
              composed,
              sceneObjects,
            );
            if (yaw === undefined) resolvedYaw = aimed.yaw;
            if (lookAt.includeHeadPitch && base.kind === "person" && resolvedHeadPitch === undefined) {
              resolvedHeadPitch = aimed.headPitch;
            }
          }
          return {
            at: rest.at,
            position: rest.position,
            yaw: resolvedYaw,
            ...(rest.pitch !== undefined ? { pitch: rest.pitch } : {}),
            ...(rest.roll !== undefined ? { roll: rest.roll } : {}),
            ...(rest.scale !== undefined ? { scale: rest.scale } : {}),
            ...(rest.pose !== undefined ? { pose: rest.pose } : {}),
            ...(rest.headYaw !== undefined ? { headYaw: rest.headYaw } : {}),
            ...(resolvedHeadPitch !== undefined ? { headPitch: resolvedHeadPitch } : {}),
          };
        });
        next.set(objectId, { objectId, keys: resolvedKeys });
      }
      const tracks = [...next.values()];
      if (!isStageObjectTracks(tracks)) {
        throw new FilmError("Invalid shot object tracks. Use strictly ascending keyframe times (0..1) and valid coordinates.");
      }
      const { objectTracks: _previous, ...original } = shot;
      const updated = tracks.length ? { ...original, objectTracks: tracks } : original;
      return this.#write(projectId, replaceShot(current, updated));
    });
  }

  async applyStageTemplate(projectId: string, body: unknown, signal?: AbortSignal): Promise<FilmStageTemplateResult> {
    if (!Check(filmStageTemplateInput, body) || body.mode === "preview") throw new FilmError("Choose a valid stage template and apply mode.");
    const library = this.options.stageLibrary;
    if (!library) throw new FilmError("The built-in stage library is unavailable.", 503);
    const template = await library.getTemplate(body.templateId);
    if (!template) throw new FilmError("Stage template not found.", 404);
    return this.#mutate(projectId, async () => {
      const current = await this.#atRevision(projectId, body.revision);
      signal?.throwIfAborted();
      const target = body.mode === "new" ? undefined : current.scenes.find(({ id }) => id === body.sceneId);
      if (body.mode !== "new" && !target) throw new FilmError("Film scene not found.", 404);
      const existingShots = current.shots.filter(({ sceneId }) => sceneId === target?.id);
      const selectedShot = body.shotId === undefined ? existingShots[0] : existingShots.find(({ id }) => id === body.shotId);
      if (body.shotId !== undefined && !selectedShot) throw new FilmError("The shot must belong to the selected scene.", 404);
      if ((!target && current.scenes.length >= FILM_MAX_SHOTS) || (!selectedShot && current.shots.length >= FILM_MAX_SHOTS))
        throw new FilmError("The film has reached its scene or shot limit.", 409);
      const existingObjects = body.mode === "merge" ? target?.stage?.objects ?? [] : [];
      if (existingObjects.length + template.objects.length > FILM_STAGE_MAX_OBJECTS)
        throw new FilmError(`A stage can contain at most ${FILM_STAGE_MAX_OBJECTS} objects.`, 409);

      const workspace = this.#project(projectId).workspacePath;
      const paths = new Map<string, string>();
      const models = await Promise.all(stageTemplateModelIds(template).map(async (id) => {
        const asset = await library.getAsset(id);
        if (!asset) throw new FilmError(`Stage template asset ${id} is unavailable.`, 404);
        return asset;
      }));
      const available = models.length ? await listWorkspaceFiles(workspace) : [];
      const imported: string[] = [];
      try {
        for (const model of models) {
          const asset = await this.#importStageModel(projectId, workspace, model, available, signal);
          if (!asset.reused) imported.push(asset.path);
          paths.set(model.id, asset.path);
        }
        signal?.throwIfAborted();
        const locale = body.locale ?? "en";
        const stage = await library.assembleTemplate(template, paths, locale);
        stage.objects = [...existingObjects, ...stage.objects];
        if (body.mode === "merge" && target?.stage?.overview) stage.overview = target.stage.overview;
        if (!isFilmStage(stage, isFilmMediaPath)) throw new FilmError("The template produced an invalid stage.");
        const scene = target ? { ...target, stage } : { id: randomUUID(), title: template.title[locale], summary: "", stage };
        const shot = selectedShot ?? {
          id: randomUUID(), sceneId: scene.id, title: body.shotTitle ?? (locale === "zh" ? `镜头 ${current.shots.length + 1}` : `Shot ${current.shots.length + 1}`),
          prompt: "", durationSeconds: 5, candidates: [],
        };
        const shots = body.preserveCameraTracks === false ? current.shots.map((item) => {
          if (item.sceneId !== scene.id) return item;
          const { cameraTrack: _track, ...rest } = item;
          return rest;
        }) : current.shots;
        const document = await this.#write(projectId, {
          ...current,
          scenes: target ? current.scenes.map((item) => item.id === scene.id ? scene : item) : [...current.scenes, scene],
          shots: selectedShot ? shots : [...shots, shot],
        });
        return { document, sceneId: scene.id, shotId: shot.id };
      } catch (cause) {
        await this.#discardImportedAssets(projectId, imported);
        throw cause;
      }
    });
  }

  async placeLibraryModel(projectId: string, body: unknown, signal?: AbortSignal): Promise<PlaceLibraryModelResult> {
    if (!Check(placeLibraryModelInput, body)) throw new FilmError("Choose a valid built-in model placement.");
    const library = this.options.stageLibrary;
    if (!library) throw new FilmError("The built-in stage library is unavailable.", 503);
    const project = this.#project(projectId);
    if (project.type !== "film") throw new FilmError("Choose a film project.");
    const model = await library.getAsset(body.assetId);
    if (!model) throw new FilmError("Built-in model not found.", 404);
    const scale = (model.stageScale ?? 1) * (body.scale ?? 1);
    if (scale < FILM_STAGE_SCALE.min || scale > FILM_STAGE_SCALE.max)
      throw new FilmError("The model's final scale is outside the supported stage range. Adjust the multiplier.");
    return this.#mutate(projectId, async () => {
      const current = await this.#atRevision(projectId, body.revision);
      const scene = current.scenes.find(({ id }) => id === body.sceneId);
      if (!scene) throw new FilmError("Film scene not found.", 404);
      const objects = scene.stage?.objects ?? [];
      if (objects.length >= FILM_STAGE_MAX_OBJECTS)
        throw new FilmError(`A stage can contain at most ${FILM_STAGE_MAX_OBJECTS} objects.`, 409);
      signal?.throwIfAborted();
      const workspace = project.workspacePath;
      const available = await listWorkspaceFiles(workspace);
      const asset = await this.#importStageModel(projectId, workspace, model, available, signal);
      try {
        signal?.throwIfAborted();
        const object: StageObject = {
          id: randomUUID(), kind: "model", path: asset.path, color: "#b9c3d1", scale,
          name: body.name?.trim() || model.name[body.locale ?? "en"].slice(0, 160),
          position: body.position ?? { x: 0, y: 0, z: 0 }, yaw: body.yaw ?? 0,
        };
        const stage: FilmStage = { ...scene.stage, version: 1, objects: [...objects, object] };
        if (!isFilmStage(stage, isFilmMediaPath)) throw new FilmError("The library model produced an invalid stage object.");
        const document = await this.#write(projectId, {
          ...current, scenes: current.scenes.map((item) => item === scene ? { ...scene, stage } : item),
        });
        return { document, sceneId: scene.id, object, reusedAsset: asset.reused };
      } catch (cause) {
        if (!asset.reused) await this.#discardImportedAssets(projectId, [asset.path]);
        throw cause;
      }
    });
  }

  async editStageObjects(projectId: string, body: unknown, signal?: AbortSignal): Promise<{ document: FilmDocument; createdObjectIds: string[] }> {
    if (!Check(editStageObjectsInput, body)) throw new FilmError("Choose valid stage object edits.");
    return this.#mutate(projectId, async () => {
      const current = await this.#atRevision(projectId, body.revision);
      signal?.throwIfAborted();
      const scene = current.scenes.find(({ id }) => id === body.sceneId);
      if (!scene?.stage) throw new FilmError("Choose a scene with a saved 3D stage.", 404);
      const objects = new Map(scene.stage.objects.map((object) => [object.id, object]));
      const createdObjectIds: string[] = [];
      for (const operation of body.operations) {
        const object = objects.get(operation.objectId);
        if (!object) throw new FilmError(`Stage object ${operation.objectId} was not found in this scene.`, 404);
        if (operation.action === "delete") {
          objects.delete(operation.objectId);
          continue;
        }
        const { objectId, action, lookAt, ...patch } = operation;
        if ((patch.pose !== undefined || patch.headYaw !== undefined || patch.headPitch !== undefined) && object.kind !== "person") {
          throw new FilmError("Pose and head angles apply only to person objects.");
        }
        const nextObj: StageObject = { ...object, ...patch };
        if (lookAt) {
          const aimed = resolveStageLookAt(
            action === "duplicate" ? "" : objectId,
            object.kind,
            nextObj.position,
            nextObj.scale,
            nextObj.pose,
            lookAt,
            objects,
            objects,
          );
          if (patch.yaw === undefined) nextObj.yaw = aimed.yaw;
          if (lookAt.includeHeadPitch && object.kind === "person" && patch.headPitch === undefined) {
            nextObj.headPitch = aimed.headPitch;
          }
        }
        if (action === "duplicate") {
          const id = randomUUID();
          objects.set(id, { ...nextObj, id });
          createdObjectIds.push(id);
        } else {
          if (!Object.keys(patch).length && !lookAt) throw new FilmError("Include at least one field to update.");
          objects.set(objectId, nextObj);
        }
      }
      if (objects.size > FILM_STAGE_MAX_OBJECTS) throw new FilmError(`A stage can contain at most ${FILM_STAGE_MAX_OBJECTS} objects.`, 409);
      signal?.throwIfAborted();
      const stage: FilmStage = { ...scene.stage, objects: [...objects.values()] };
      const document = await this.#write(projectId, {
        ...current, scenes: current.scenes.map((item) => item === scene ? { ...item, stage } : item),
      });
      return { document, createdObjectIds };
    });
  }

  async inspectStageModel(projectId: string, body: unknown, signal?: AbortSignal) {
    if (!Check(inspectStageModelInput, body)) throw new FilmError("Choose a stage model to inspect.");
    const current = await this.read(projectId);
    const { object, model } = await this.#loadStageModel(projectId, current, body.sceneId, body.objectId, signal);
    return { revision: current.revision, sceneId: body.sceneId, objectId: object.id, path: object.path,
      ...inspectStageModel(model, object, body.offset, body.limit) };
  }

  async inspectStageModelTopology(projectId: string, sceneId: string, objectId: string, signal?: AbortSignal) {
    const current = await this.read(projectId);
    const { object, model } = await this.#loadStageModel(projectId, current, sceneId, objectId, signal);
    return {
      revision: current.revision,
      sceneId,
      objectId: object.id,
      name: object.name,
      path: object.path,
      ...inspectStageModelTopology(model),
    };
  }

  /** Reads and caches real local-space GLB bounds for all visible model objects on a stage. */
  async resolveStageModelBounds(
    projectId: string,
    stage: FilmStage,
    signal?: AbortSignal,
  ): Promise<Map<string, StageModelBounds>> {
    const resolved = new Map<string, StageModelBounds>();
    const project = this.#project(projectId);
    const modelPaths = [...new Set(
      stage.objects.flatMap((prop) => prop.kind === "model" && prop.visible !== false && prop.path ? [prop.path] : []),
    )];
    for (const modelPath of modelPaths) {
      signal?.throwIfAborted();
      try {
        const media = await getWorkspaceMedia(project.workspacePath, modelPath);
        if (media.contentType !== "model/gltf-binary" || media.size > STAGE_GLB_MAX_BYTES) continue;
        const info = await stat(media.absolutePath);
        const cacheKey = `${media.absolutePath}:${info.size}:${Math.round(info.mtimeMs)}`;
        const cached = stageModelBoundsCache.get(cacheKey);
        if (cached) {
          resolved.set(modelPath, cached);
          continue;
        }
        const bytes = await readFile(media.absolutePath, { signal });
        const parsed = await readStageModel(bytes);
        const bounds: StageModelBounds = {
          min: { x: parsed.bounds.min[0], y: parsed.bounds.min[1], z: parsed.bounds.min[2] },
          max: { x: parsed.bounds.max[0], y: parsed.bounds.max[1], z: parsed.bounds.max[2] },
        };
        if (stageModelBoundsCache.size >= MAX_STAGE_BOUNDS_CACHE_ENTRIES) {
          const oldest = stageModelBoundsCache.keys().next().value;
          if (oldest) stageModelBoundsCache.delete(oldest);
        }
        stageModelBoundsCache.set(cacheKey, bounds);
        resolved.set(modelPath, bounds);
      } catch (cause) {
        if (signal?.aborted) throw cause;
        // Fall back to estimated bounds when an individual GLB is missing or unreadable.
      }
    }
    return resolved;
  }

  /** Reads and caches real local-space GLB bounds + triangle meshes for mesh-precision spatial inspection. */
  async resolveStageModelGeometries(
    projectId: string,
    stage: FilmStage,
    signal?: AbortSignal,
  ): Promise<Map<string, StageModelGeometry>> {
    const resolved = new Map<string, StageModelGeometry>();
    const project = this.#project(projectId);
    const modelPaths = [...new Set(
      stage.objects.flatMap((prop) => prop.kind === "model" && prop.visible !== false && prop.path ? [prop.path] : []),
    )];
    for (const modelPath of modelPaths) {
      signal?.throwIfAborted();
      try {
        const media = await getWorkspaceMedia(project.workspacePath, modelPath);
        if (media.contentType !== "model/gltf-binary" || media.size > STAGE_GLB_MAX_BYTES) continue;
        const info = await stat(media.absolutePath);
        const cacheKey = `${media.absolutePath}:${info.size}:${Math.round(info.mtimeMs)}`;
        const cached = stageModelGeometryCache.get(cacheKey);
        if (cached) {
          resolved.set(modelPath, cached);
          continue;
        }
        const bytes = await readFile(media.absolutePath, { signal });
        const parsed = await readStageModel(bytes);
        const bounds: StageModelBounds = {
          min: { x: parsed.bounds.min[0], y: parsed.bounds.min[1], z: parsed.bounds.min[2] },
          max: { x: parsed.bounds.max[0], y: parsed.bounds.max[1], z: parsed.bounds.max[2] },
        };
        const triangles = extractStageModelTriangles(parsed);
        const geometry: StageModelGeometry = { bounds, ...(triangles ? { triangles } : {}) };
        if (stageModelBoundsCache.size >= MAX_STAGE_BOUNDS_CACHE_ENTRIES) {
          const oldest = stageModelBoundsCache.keys().next().value;
          if (oldest) stageModelBoundsCache.delete(oldest);
        }
        stageModelBoundsCache.set(cacheKey, bounds);
        if (stageModelGeometryCache.size >= MAX_STAGE_GEOMETRY_CACHE_ENTRIES) {
          const oldest = stageModelGeometryCache.keys().next().value;
          if (oldest) stageModelGeometryCache.delete(oldest);
        }
        stageModelGeometryCache.set(cacheKey, geometry);
        resolved.set(modelPath, geometry);
      } catch (cause) {
        if (signal?.aborted) throw cause;
        // Fall back to estimated bounds when an individual GLB is missing or unreadable.
      }
    }
    return resolved;
  }

  async splitStageModel(projectId: string, body: unknown, signal?: AbortSignal) {
    if (!Check(splitStageModelInput, body)) throw new FilmError("Choose the inspected source and distinct GLB node IDs to split.");
    return this.#mutate(projectId, async () => {
      const current = await this.#atRevision(projectId, body.revision);
      const { stage, object, model, workspace } = await this.#loadStageModel(projectId, current, body.sceneId, body.objectId, signal);
      if (model.sourceHash !== body.sourceHash) throw new FilmError("The model file changed. Inspect it again before splitting.", 409);
      const split = planStageModelSplit(model, object, body.nodeIds);
      if (stage.objects.length - 1 + split.parts.length > FILM_STAGE_MAX_OBJECTS)
        throw new FilmError(`A stage can contain at most ${FILM_STAGE_MAX_OBJECTS} objects.`, 409);
      const replacements = split.parts.map(({ name, offset }, index): StageObject => ({
        ...object, id: index === 0 ? object.id : randomUUID(), name, scaleMode: "native",
        position: stagePartPosition(object.position, object.yaw, object.scale, offset, object.pitch, object.roll),
      }));
      const nextStage: FilmStage = { ...stage, objects: stage.objects.flatMap((item) => item.id === object.id ? replacements : [item]) };
      const next: FilmDocument = {
        ...current,
        scenes: current.scenes.map((scene) => scene.id === body.sceneId ? { ...scene, stage: nextStage } : scene),
        shots: current.shots.map((shot) => {
          if (shot.sceneId !== body.sceneId || !shot.objectOverrides) return shot;
          const objectOverrides = shot.objectOverrides.flatMap((override) => {
            if (override.objectId !== object.id) return [override];
            return replacements.map((part, index) => {
              const inherited = { ...override, objectId: part.id };
              const { offset } = split.parts[index]!;
              if (FILM_STAGE_AXES.every((axis) => offset[axis] === 0)) return inherited;
              const position = stagePartPosition(
                override.position ?? object.position, override.yaw ?? object.yaw, override.scale ?? object.scale,
                offset, override.pitch ?? object.pitch, override.roll ?? object.roll,
              );
              // A rotated or scaled offset may need compensation. Ignore floating-point roundoff
              // so an inherited position stays inherited when both poses place the part alike.
              const moved = FILM_STAGE_AXES.some((axis) => Math.abs(position[axis] - part.position[axis]) > 1e-9);
              return override.position || moved ? { ...inherited, position } : inherited;
            });
          });
          return { ...shot, objectOverrides };
        }),
      };
      if (!isFilmDocument(next)) throw new FilmError("The split would put a stage object outside the supported range.");
      const files = await writeStageModelSplit(model, split, signal);
      const available = await listWorkspaceFiles(workspace);
      const imported: string[] = [];
      try {
        for (const [index, part] of replacements.entries()) {
          const assetId = `split-${model.sourceHash.slice(0, 12)}-${split.parts[index]!.nodeId ?? "rest"}`;
          const asset = await this.#importStageModelBytes(projectId, workspace, assetId, Buffer.from(files[index]!), available, signal);
          part.path = asset.path;
          if (!asset.reused) imported.push(asset.path);
        }
        signal?.throwIfAborted();
        const document = await this.#write(projectId, next);
        return { document, sceneId: body.sceneId, sourceObjectId: object.id, remainder: split.hasRemainder ? replacements[0] : undefined,
          objects: replacements.slice(split.hasRemainder ? 1 : 0).map((part, index) => ({
            nodeId: body.nodeIds[index]!, object: part,
          })) };
      } catch (cause) {
        await this.#discardImportedAssets(projectId, imported);
        throw cause;
      }
    });
  }

  async attach(projectId: string, body: unknown): Promise<FilmDocument> {
    const { revision, shotId, path: assetPath } = readAttachRequest(body);
    return this.#mutate(projectId, async () => {
      const document = await this.#atRevision(projectId, revision);
      const shot = filmShot(document, shotId);
      const media = await getWorkspaceMedia(this.#project(projectId).workspacePath, assetPath);
      if (!isFilmMediaKind(media.mediaType)) throw new FilmError("Choose a project image, video or audio file.");
      if (shot.candidates.some((candidate) => candidate.path === media.relativePath)) return document;
      candidateSpace(shot);
      const candidate: FilmCandidate = {
        id: randomUUID(), kind: media.mediaType, path: media.relativePath, name: path.basename(media.relativePath),
        createdAt: new Date().toISOString(),
      };
      return this.#write(projectId, replaceShot(document, addCandidate(shot, candidate)));
    });
  }

  async deleteCandidate(projectId: string, body: unknown, signal?: AbortSignal): Promise<FilmDocument> {
    const { revision, shotId, candidateId } = readDeleteCandidateRequest(body);
    return this.#mutate(projectId, async () => {
      signal?.throwIfAborted();
      const document = await this.#atRevision(projectId, revision);
      const shot = filmShot(document, shotId);
      if (!shot.candidates.some(({ id }) => id === candidateId)) throw new FilmError("Shot candidate not found.", 404);
      const updated = { ...shot, candidates: shot.candidates.filter(({ id }) => id !== candidateId) };
      if (updated.selectedImageId === candidateId) delete updated.selectedImageId;
      if (updated.selectedAudioId === candidateId) delete updated.selectedAudioId;
      if (updated.selectedVideoId === candidateId) {
        delete updated.selectedVideoId;
        delete updated.trimStartSeconds;
        delete updated.trimEndSeconds;
      }
      signal?.throwIfAborted();
      return this.#write(projectId, replaceShot(document, updated));
    });
  }

  async savePrevisImages(projectId: string, revision: number, images: readonly { name: string; bytes: Uint8Array }[], signal?: AbortSignal): Promise<string[]> {
    return this.#mutate(projectId, async () => {
      await this.#atRevision(projectId, revision);
      const added: string[] = [];
      try {
        for (const { name, bytes } of images) {
          signal?.throwIfAborted();
          added.push(await this.options.projects.addMedia(projectId, name, { bytes }, { origin: "generated" }));
        }
        signal?.throwIfAborted();
        return added;
      } catch (cause) {
        await this.#discardImportedAssets(projectId, added);
        throw cause;
      }
    });
  }

  async exportPrevisClip(
    projectId: string,
    input: { revision: number; sceneId: string; shotId: string; attachToShot?: boolean },
    render: PrevisRender,
    externalSignal?: AbortSignal,
  ) {
    const { revision, sceneId, shotId, attachToShot = true } = input;
    return this.#operateAtRevision(projectId, revision, externalSignal, async (_workspace, document, signal) => {
      const scene = document.scenes.find(({ id }) => id === sceneId);
      if (!scene?.stage?.objects.length) throw new FilmError("Choose a scene with a saved 3D stage.", 404);
      const shot = filmShot(document, shotId);
      if (shot.sceneId !== sceneId) throw new FilmError(`Shot ${shotId} does not belong to this scene.`, 404);
      if (!shot.cameraTrack?.length) throw new FilmError("Save the shot's camera track before exporting its whitebox clip.");
      if (attachToShot) candidateSpace(shot);

      const { clip } = await render({
        projectId,
        stage: composeShotStage(scene.stage, shot.objectOverrides),
        views: [],
        width: PREVIS_RENDER_MAX_WIDTH,
        height: PREVIS_RENDER_MAX_HEIGHT,
        showGrid: false,
        clip: {
          cameraTrack: shot.cameraTrack,
          durationSeconds: shot.durationSeconds,
          ...(shot.objectTracks?.length ? { objectTracks: shot.objectTracks } : {}),
        },
      }, signal);
      if (!isPrevisRenderClip(clip)) throw new FilmError("The whitebox renderer returned an invalid clip.", 502);
      const bytes = Buffer.from(clip.data, "base64");
      if (!bytes.length || bytes.length > PREVIS_RENDER_MAX_CLIP_BYTES) throw new FilmError("The whitebox clip has an invalid size.", 502);
      const extension = clip.mediaType === "video/mp4" ? "mp4" : "webm";
      const filename = `shot-${document.shots.indexOf(shot) + 1}-previs.${extension}`;

      return this.#mutate(projectId, async () => {
        signal.throwIfAborted();
        const latest = await this.#atRevision(projectId, revision);
        signal.throwIfAborted();
        const assetPath = await this.options.projects.addMedia(projectId, filename, { bytes }, { origin: "generated" });
        const name = path.posix.basename(assetPath);
        try {
          signal.throwIfAborted();
          const candidate: FilmCandidate | undefined = attachToShot ? {
            id: randomUUID(), kind: "video", path: assetPath, name, createdAt: new Date().toISOString(),
          } : undefined;
          const updated = candidate ? await this.#write(projectId, replaceShot(latest, addCandidate(shot, candidate))) : latest;
          return { revision: updated.revision, sceneId, shotId, name, path: assetPath, mediaType: clip.mediaType, ...(candidate ? { candidate } : {}) };
        } catch (cause) {
          await this.#discardImportedAssets(projectId, [assetPath]);
          throw cause;
        }
      });
    });
  }

  async generate(projectId: string, body: unknown, externalSignal?: AbortSignal): Promise<FilmDocument> {
    const request = readGenerateRequest(body);
    const id = randomUUID();
    const controller = this.#startOperation(projectId, id);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60 * 1000), ...(externalSignal ? [externalSignal] : [])]);
    let started = false;
    let retainedVideo = false;
    try {
      const { job, input } = await this.#mutate(projectId, async () => {
        const document = await this.#atRevision(projectId, request.revision);
        const shot = filmShot(document, request.shotId);
        candidateSpace(shot);
        const prompt = (request.prompt ?? (request.kind === "audio" && (request.audioKind ?? "speech") === "speech" ? shot.subtitle : undefined) ?? shot.prompt).trim();
        if (!prompt) throw new FilmError("Write a generation prompt for the shot.");
        const { revision: _revision, ...generation } = request;
        const job: FilmGenerationJob = {
          ...generation, id, prompt, status: "running", startedAt: new Date().toISOString(),
        };
        const referenceIds = request.referenceCandidateIds ?? (request.referenceCandidateId ? [request.referenceCandidateId] : []);
        const references = referenceIds.map((referenceId): VideoGenerationReference => {
          const reference = shot.candidates.find((candidate) => candidate.id === referenceId && candidate.kind === "image");
          if (!reference) throw new FilmError("Choose image references from this shot.");
          return { type: "image", path: reference.path };
        });
        const input = toolInput(shot, request, prompt, references);
        signal.throwIfAborted();
        await this.#write(projectId, { ...document, jobs: [...(document.jobs ?? []).slice(-19), job] });
        return { job, input };
      });
      started = true;
      const tool = GENERATION_TOOLS[request.kind];
      const prepared = await this.options.tools.prepare(tool, input, projectId);
      signal.throwIfAborted();
      if (request.kind === "video" && isFilmVideoRecoveryInput(prepared) && await this.options.tools.supportsVideoRecovery(prepared.model)) {
        await this.#mutate(projectId, async () => {
          signal.throwIfAborted();
          const document = await this.read(projectId);
          await this.#write(projectId, reviseJob(document, { ...job, videoRecoveryInput: { projectId, request: prepared } }));
        });
        retainedVideo = true;
      }
      return await this.#executeGeneration(projectId, job, prepared, signal, retainedVideo ? "retain" : undefined);
    } catch (cause) {
      if (started) {
        const interrupted = signal.aborted || retainedVideo && await this.options.tools.hasVideoRecovery(id);
        await this.#generationFailed(projectId, id, interrupted ? "interrupted" : "failed", cause);
      }
      throw cause;
    } finally {
      this.#operations.delete(projectId);
    }
  }

  async resume(projectId: string, body: unknown, externalSignal?: AbortSignal): Promise<FilmDocument> {
    const { revision, jobId } = readResumeRequest(body);
    // Reserve the project using a different id so a pre-restart running job is
    // read as interrupted until this explicit resume actually starts.
    const controller = this.#startOperation(projectId, randomUUID());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60 * 1000), ...(externalSignal ? [externalSignal] : [])]);
    let started = false;
    try {
      const { job, input } = await this.#mutate(projectId, async () => {
        const document = await this.#atRevision(projectId, revision);
        const interrupted = document.jobs?.find((job) => job.id === jobId);
        const recovery = interrupted?.videoRecoveryInput;
        if (!interrupted || interrupted.kind !== "video" || interrupted.status !== "interrupted" || recovery?.projectId !== projectId ||
          !await this.options.tools.hasVideoRecovery(jobId)) {
          throw new FilmError("There is no recorded provider task or result to resume. Check the provider's history for this shot.", 409);
        }
        candidateSpace(filmShot(document, interrupted.shotId));
        const { finishedAt: _finishedAt, error: _error, ...pending } = interrupted;
        const job: FilmGenerationJob = { ...pending, status: "running" };
        signal.throwIfAborted();
        this.#operations.set(projectId, { id: job.id, controller });
        await this.#write(projectId, reviseJob(document, job));
        return { job, input: recovery.request };
      });
      started = true;
      return await this.#executeGeneration(projectId, job, input, signal, "resume");
    } catch (cause) {
      if (started) {
        const resumable = await this.options.tools.hasVideoRecovery(jobId);
        await this.#generationFailed(projectId, jobId, resumable ? "interrupted" : "failed", cause);
      }
      throw cause;
    } finally {
      this.#operations.delete(projectId);
    }
  }

  async #executeGeneration(projectId: string, job: FilmGenerationJob, input: RunToolRequest, signal: AbortSignal, videoRecovery?: "retain" | "resume"): Promise<FilmDocument> {
    signal.throwIfAborted();
    const run = await this.options.tools.runPrepared(GENERATION_TOOLS[job.kind], input, signal, {
      recoveryId: job.id, projectId, ...(videoRecovery ? { videoRecovery } : {}),
    });
    const file = run.files.find((candidate) => candidate.mediaType.startsWith(`${job.kind}/`) && (!candidate.role || candidate.role === "audio"));
    if (!file) throw new FilmError("No media file was returned for the shot.", 502);
    const output = await this.options.tools.file(run.id, file.name);
    if (!output) throw new FilmError("The generated file is missing.", 502);
    const saved = await this.#mutate(projectId, async () => {
      signal.throwIfAborted();
      const document = await this.read(projectId);
      const shot = filmShot(document, job.shotId);
      candidateSpace(shot);
      const name = generatedName(file, run.id);
      const assetPath = await this.options.projects.addMedia(projectId, name, { bytes: output.bytes }, {
        origin: "generated", prompt: run.prompt ?? job.prompt, ...(file.audio ? { audio: file.audio } : {}),
      });
      const candidate: FilmCandidate = {
        id: randomUUID(), kind: job.kind, path: assetPath, name: path.basename(assetPath),
        prompt: run.prompt ?? job.prompt, createdAt: run.createdAt, ...(run.model ? { model: run.model } : {}),
      };
      return this.#write(projectId, finishJob(replaceShot(document, addCandidate(shot, candidate)), job.id, "succeeded", undefined, run.model));
    });
    if (videoRecovery) await this.options.tools.clearVideoRecovery(job.id).catch(() => {});
    return saved;
  }

  async #generationFailed(projectId: string, id: string, status: "failed" | "interrupted", cause: unknown): Promise<void> {
    await this.#mutate(projectId, async () => {
      const document = await this.read(projectId);
      await this.#write(projectId, finishJob(document, id, status, errorMessage(cause).slice(0, 2000)));
    }).catch(() => { /* Keep the original generation failure. */ });
  }

  async export(
    projectId: string,
    revision: unknown,
    externalSignal?: AbortSignal,
    options: Omit<FilmExportOptions, "audioTracks"> = {},
  ): Promise<FilmExportResult> {
    return this.#operateAtRevision(projectId, revision, externalSignal, (workspace, document, signal) =>
      exportFilm(workspace, document.shots, signal, async (file, metadata) => {
        signal.throwIfAborted();
        const name = "Film export.mp4";
        const assetPath = await this.options.projects.addMedia(projectId, name, { file }, { origin: "generated" });
        return { name: path.basename(assetPath), path: assetPath, ...metadata };
      }, { ...options, audioTracks: document.audioTracks }));
  }

  async exportSubtitles(projectId: string, revision: unknown, externalSignal?: AbortSignal): Promise<FilmSubtitleExportResult> {
    return this.#operateAtRevision(projectId, revision, externalSignal, async (workspace, document, signal) => ({
      name: "Film export.srt",
      text: await exportFilmSubtitles(workspace, document.shots, signal),
    }));
  }

  async draftStoryboard(projectId: string, body: unknown, externalSignal?: AbortSignal): Promise<FilmStoryboardDraft> {
    if (!Check(filmStoryboardRequest, body)) throw new FilmError("Invalid storyboard draft request.");
    const models = this.options.textModels;
    if (!models) throw new FilmError("The storyboard team is not available.", 503);
    return this.#operateAtRevision(projectId, body.revision, externalSignal, async (workspace, document, signal) => {
      const draft = await draftFilmStoryboard(models, workspace, document, body, signal);
      await this.#atRevision(projectId, document.revision);
      signal.throwIfAborted();
      return draft;
    });
  }

  async analyzeVideo(projectId: string, body: unknown, externalSignal?: AbortSignal): Promise<FilmDocument> {
    if (!filmObject(body) || !isFilmMediaPath(body.path)) throw new FilmError("Invalid reference video path.");
    const { path: assetPath, revision } = body;
    return this.#operateAtRevision(projectId, revision, externalSignal, async (workspace, document, signal) => {
      const available = FILM_MAX_SHOTS - document.shots.length;
      if (!available || document.scenes.length >= FILM_MAX_SHOTS) throw new FilmError("The film has reached its scene or shot limit.", 409);
      const media = await getWorkspaceMedia(workspace, assetPath);
      if (media.mediaType !== "video") throw new FilmError("Choose a project video to detect shots.");
      if (media.size > FILM_MAX_SOURCE_BYTES) throw new FilmError("The reference video exceeds the 1 GiB input limit.", 413);
      const ranges = await detectFilmShots(media.absolutePath, Math.min(32, available), signal);
      const name = path.basename(media.relativePath);
      const scene = { id: randomUUID(), title: path.basename(name, path.extname(name)).slice(0, 200) || name.slice(0, 200), summary: "" };
      const createdAt = new Date().toISOString();
      const shots = ranges.map(({ start, end }, index): FilmShot => {
        const candidate: FilmCandidate = {
          id: randomUUID(), kind: "video", path: media.relativePath, name: name.slice(0, 250), createdAt,
        };
        return {
          id: randomUUID(), sceneId: scene.id, title: `${scene.title.slice(0, 190)} · ${index + 1}`, prompt: "",
          durationSeconds: Math.max(1, Math.min(30, Math.round((end - start) * 10) / 10)),
          trimStartSeconds: start, trimEndSeconds: end, candidates: [candidate], selectedVideoId: candidate.id,
        };
      });
      return this.#mutate(projectId, async () => {
        const current = await this.#atRevision(projectId, document.revision);
        signal.throwIfAborted();
        return this.#write(projectId, { ...current, scenes: [...current.scenes, scene], shots: [...current.shots, ...shots] });
      });
    });
  }

  async #operateAtRevision<T>(
    projectId: string,
    revision: unknown,
    externalSignal: AbortSignal | undefined,
    operation: (workspace: string, document: FilmDocument, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (!isFilmRevision(revision)) throw new FilmError("Invalid film revision.");
    const controller = this.#startOperation(projectId, randomUUID());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60 * 1000), ...(externalSignal ? [externalSignal] : [])]);
    try {
      const document = await this.#atRevision(projectId, revision);
      const project = this.#project(projectId);
      return await operation(project.workspacePath, document, signal);
    } finally {
      this.#operations.delete(projectId);
    }
  }

  close(): void {
    this.#closing = true;
    for (const { controller } of this.#operations.values()) controller.abort(new GenerationShutdown());
  }

  #project(projectId: string) {
    const project = this.options.projects.get(projectId);
    if (!project) throw new FilmError("Project not found.", 404);
    return project;
  }

  async #atRevision(projectId: string, revision: number): Promise<FilmDocument> {
    const document = await this.read(projectId);
    if (document.revision !== revision) throw new FilmError("The film changed. Reload its current revision and try again.", 409);
    return document;
  }

  async #write(projectId: string, document: FilmDocument): Promise<FilmDocument> {
    const next = { ...pruneShotObjectOverrides(document), revision: document.revision + 1 };
    await writeFilm(this.#project(projectId).workspacePath, next);
    this.#notifyChanged(projectId, [FILM_FILE]);
    return next;
  }

  #notifyChanged(projectId: string, paths: string[]): void {
    try { this.options.onChanged?.(projectId, paths); } catch { /* The files are already committed. */ }
  }

  async #loadStageModel(projectId: string, document: FilmDocument, sceneId: string, objectId: string, signal?: AbortSignal) {
    const project = this.#project(projectId);
    if (project.type !== "film") throw new FilmError("Choose a film project.");
    const stage = document.scenes.find((scene) => scene.id === sceneId)?.stage;
    const object = stage?.objects.find((item) => item.id === objectId);
    if (!stage || !object) throw new FilmError("Stage object not found.", 404);
    if (object.kind !== "model" || !object.path) throw new FilmError("Choose a GLB model object on the stage.");
    const workspace = project.workspacePath;
    const media = await getWorkspaceMedia(workspace, object.path);
    if (media.contentType !== "model/gltf-binary") throw new FilmError("Choose an existing project GLB.");
    if (media.size > STAGE_GLB_MAX_BYTES) throw new FilmError("The stage GLB must be at most 64 MiB.", 413);
    signal?.throwIfAborted();
    const bytes = await readFile(media.absolutePath, { signal });
    const model = await readStageModel(bytes);
    signal?.throwIfAborted();
    return { stage, object, model, workspace };
  }

  async #importStageModel(projectId: string, workspace: string, model: { id: string; file: string }, available: readonly WorkspaceFile[],
    signal?: AbortSignal): Promise<{ path: string; reused: boolean }> {
    signal?.throwIfAborted();
    const bytes = await readFile(model.file, { signal });
    return this.#importStageModelBytes(projectId, workspace, model.id, bytes, available, signal);
  }

  async #importStageModelBytes(projectId: string, workspace: string, modelId: string, bytes: Buffer, available: readonly WorkspaceFile[],
    signal?: AbortSignal): Promise<{ path: string; reused: boolean }> {
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const stem = `stage-${modelId}-${hash}`;
    const name = new RegExp(`^${stem}(?:-\\d+)?\\.glb$`);
    const candidates = available.filter((file) => file.mediaType === "model" && file.size === bytes.length &&
      name.test(path.posix.basename(file.path)));
    for (const candidate of candidates) {
      const saved = await getWorkspaceMedia(workspace, candidate.path)
        .then((file) => readFile(file.absolutePath, { signal })).catch(() => undefined);
      signal?.throwIfAborted();
      if (saved?.equals(bytes)) return { path: candidate.path, reused: true };
    }
    signal?.throwIfAborted();
    return { path: await this.options.projects.addMedia(projectId, `${stem}.glb`, { bytes }), reused: false };
  }

  async #discardImportedAssets(projectId: string, paths: string[]): Promise<void> {
    if (!paths.length) return;
    await Promise.allSettled(paths.map((asset) => this.options.projects.deleteAsset?.(projectId, asset)));
    this.#notifyChanged(projectId, paths);
  }

  async #mutate<T>(projectId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.#mutations.get(projectId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    this.#mutations.set(projectId, next);
    try { return await next; }
    finally { if (this.#mutations.get(projectId) === next) this.#mutations.delete(projectId); }
  }

  #startOperation(projectId: string, id: string): AbortController {
    this.#project(projectId);
    if (this.#closing) throw new FilmError("The studio is closing.", 503);
    if (this.#operations.has(projectId)) throw new FilmError("A film operation is already running in this project.", 409);
    if (this.#operations.size >= MAX_ACTIVE_OPERATIONS) throw new FilmError("Too many film operations are running.", 429);
    const controller = new AbortController();
    this.#operations.set(projectId, { id, controller });
    return controller;
  }
}

export async function readFilm(workspace: string): Promise<FilmDocument> {
  if (!(await realFolders(workspace, PROJECT_DATA_DIRECTORY))) throw new FilmError("Invalid project data directory.", 409);
  const file = path.join(workspace, FILM_FILE);
  const info = await lstat(file).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return undefined;
    throw cause;
  });
  if (!info) return emptyFilm();
  if (!info.isFile() || info.size > FILM_BODY_BYTES) throw new FilmError("Invalid saved film file.", 409);
  let saved: unknown;
  try { saved = JSON.parse(await readFile(file, "utf8")); }
  catch { throw new FilmError("The saved film file cannot be read.", 409); }
  if (!isFilmDocument(saved)) throw new FilmError("Unsupported or invalid saved film document.", 409);
  return saved;
}

async function writeFilm(workspace: string, document: FilmDocument): Promise<void> {
  const contents = JSON.stringify(document, null, 2) + "\n";
  if (Buffer.byteLength(contents) > FILM_BODY_BYTES) throw new FilmError("The film document is too large.", 413);
  const directory = path.join(workspace, PROJECT_DATA_DIRECTORY);
  await mkdir(directory).catch((cause: NodeJS.ErrnoException) => { if (cause.code !== "EEXIST") throw cause; });
  if (!(await realFolders(workspace, PROJECT_DATA_DIRECTORY))) throw new FilmError("Invalid project data directory.", 409);
  const file = path.join(workspace, FILM_FILE);
  const temporary = path.join(directory, `.film-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, contents, { flag: "wx" });
    await replaceFile(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

function readGenerateRequest(value: unknown): FilmGenerateRequest {
  if (!filmObject(value) || !isFilmRevision(value.revision) || !isFilmId(value.shotId) || !isFilmMediaKind(value.kind) ||
    (value.model !== undefined && !isFilmModel(value.model)) ||
    (value.prompt !== undefined && (typeof value.prompt !== "string" || value.prompt.length > 40_000)) ||
    !isFilmVideoOptions(value, value.kind) ||
    (value.audioKind !== undefined && (value.kind !== "audio" || !AUDIO_KINDS.some((kind) => kind === value.audioKind))) ||
    (value.voiceId !== undefined && (value.kind !== "audio" || typeof value.voiceId !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(value.voiceId)))) {
    throw new FilmError("Invalid shot generation request.");
  }
  const { revision, shotId, kind, model, prompt, referenceCandidateId, referenceCandidateIds, referenceMode, aspectRatio,
    resolution, generateAudio, audioKind, voiceId } = value as unknown as FilmGenerateRequest;
  return {
    revision, shotId, kind,
    ...(model ? { model: { provider: model.provider, id: model.id } } : {}),
    ...(prompt === undefined ? {} : { prompt }),
    ...(referenceCandidateId ? { referenceCandidateId } : {}),
    ...(referenceCandidateIds ? { referenceCandidateIds } : {}),
    ...(referenceMode ? { referenceMode } : {}),
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(resolution ? { resolution } : {}),
    ...(generateAudio === undefined ? {} : { generateAudio }),
    ...(audioKind ? { audioKind } : {}),
    ...(voiceId ? { voiceId } : {}),
  };
}

function readAttachRequest(value: unknown): FilmAttachRequest {
  if (!filmObject(value) || !isFilmRevision(value.revision) || !isFilmId(value.shotId) || !isFilmMediaPath(value.path)) {
    throw new FilmError("Invalid shot attachment request.");
  }
  return { revision: value.revision, shotId: value.shotId, path: value.path };
}

function readDeleteCandidateRequest(value: unknown): FilmDeleteCandidateRequest {
  if (!filmObject(value) || !isFilmRevision(value.revision) || !isFilmId(value.shotId) || !isFilmId(value.candidateId)) {
    throw new FilmError("Invalid shot candidate removal request.");
  }
  return { revision: value.revision, shotId: value.shotId, candidateId: value.candidateId };
}

function readResumeRequest(value: unknown): FilmResumeRequest {
  if (!filmObject(value) || !isFilmRevision(value.revision) || !isFilmId(value.jobId)) {
    throw new FilmError("Invalid film task resume request.");
  }
  return { revision: value.revision, jobId: value.jobId };
}

function toolInput(shot: FilmShot, request: FilmGenerateRequest, prompt: string, references: VideoGenerationReference[]): RunToolRequest {
  const { model } = request;
  if (request.kind === "image") return { prompt, ...(model ? { imageModel: model } : {}) };
  if (request.kind === "video") return {
    prompt, ...(model ? { model } : {}), duration: Math.round(shot.durationSeconds), aspectRatio: request.aspectRatio ?? "16:9",
    ...(request.referenceMode ? { referenceMode: request.referenceMode } : {}),
    ...(request.resolution ? { resolution: request.resolution } : {}),
    ...(request.generateAudio === undefined ? {} : { generateAudio: request.generateAudio }),
    ...(references.length ? { references } : {}),
  };
  const kind = request.audioKind ?? "speech";
  return {
    prompt, kind, ...(model ? { model } : {}), ...(request.voiceId ? { voiceId: request.voiceId } : {}),
    ...(kind !== "speech" ? { durationSeconds: shot.durationSeconds } : {}),
  };
}

function filmShot(document: FilmDocument, id: string): FilmShot {
  const shot = document.shots.find((candidate) => candidate.id === id);
  if (!shot) throw new FilmError("Shot not found.", 404);
  return shot;
}

function candidateSpace(shot: FilmShot): void {
  if (shot.candidates.length >= FILM_MAX_CANDIDATES) throw new FilmError("Remove a candidate before adding another.", 409);
}

function addCandidate(shot: FilmShot, candidate: FilmCandidate): FilmShot {
  return {
    ...shot, candidates: [...shot.candidates, candidate],
    ...(candidate.kind === "image" && !shot.selectedImageId ? { selectedImageId: candidate.id } : {}),
    ...(candidate.kind === "video" && !shot.selectedVideoId ? { selectedVideoId: candidate.id } : {}),
    ...(candidate.kind === "audio" && !shot.selectedAudioId ? { selectedAudioId: candidate.id } : {}),
  };
}

function replaceShot(document: FilmDocument, shot: FilmShot): FilmDocument {
  return { ...document, shots: document.shots.map((current) => current.id === shot.id ? shot : current) };
}

function finishJob(document: FilmDocument, id: string, status: Exclude<FilmGenerationJob["status"], "running">,
  error?: string, model?: FilmGenerationJob["model"]): FilmDocument {
  const job = document.jobs?.find((candidate) => candidate.id === id);
  if (!job) return document;
  const { videoRecoveryInput, ...rest } = job;
  return reviseJob(document, {
    ...rest, status, finishedAt: new Date().toISOString(), ...(error ? { error } : {}), ...(model ? { model } : {}),
    ...(status === "interrupted" && videoRecoveryInput ? { videoRecoveryInput } : {}),
  });
}

function reviseJob(document: FilmDocument, job: FilmGenerationJob): FilmDocument {
  return {
    ...document,
    jobs: document.jobs?.map((current) => current.id === job.id ? job : current),
  };
}

function generatedName(file: ToolRunFile, runId: string): string {
  const stem = path.parse(file.title ?? file.name).name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").slice(0, 80).trim();
  return `${stem || "Shot"}-${runId.slice(0, 8)}${path.extname(file.name)}`;
}

function personEyeHeight(pose: StagePersonPose | undefined): number {
  if (pose === "sitting") return 1.14;
  if (pose === "crouching") return 1.06;
  return 1.56;
}

function objectFocusHeight(object: StageObject): number {
  if (object.kind === "person") return personEyeHeight(object.pose) * object.scale;
  if (object.kind === "block") return ((object.size?.y ?? 1) * 0.5) * object.scale;
  if (object.kind === "sphere") return 0.55 * object.scale;
  return (object.scaleMode === "native" ? 0.5 : 0.9) * object.scale;
}

function resolveStageLookAt(
  sourceId: string,
  sourceKind: StageObject["kind"],
  sourcePos: StagePoint,
  sourceScale: number,
  sourcePose: StagePersonPose | undefined,
  lookAt: { objectId?: string; position?: StagePoint; includeHeadPitch?: boolean },
  composed: ReadonlyMap<string, StageObject>,
  sceneObjects: ReadonlyMap<string, StageObject>,
): { yaw: number; headPitch: number } {
  const hasId = lookAt.objectId !== undefined;
  const hasPos = lookAt.position !== undefined;
  if (hasId === hasPos) {
    throw new FilmError("Specify either lookAt.objectId or lookAt.position, not both.");
  }
  const sourceEyeOffset = sourceKind === "person" ? personEyeHeight(sourcePose) * sourceScale : 0;
  if (lookAt.objectId !== undefined) {
    if (lookAt.objectId === sourceId) {
      throw new FilmError("An object cannot lookAt itself.");
    }
    const target = composed.get(lookAt.objectId) ?? sceneObjects.get(lookAt.objectId);
    if (!target) {
      throw new FilmError(`lookAt target object ${lookAt.objectId} was not found in this scene.`, 404);
    }
    return stageLookAtAngles(sourcePos, target.position, sourceEyeOffset, objectFocusHeight(target));
  }
  return stageLookAtAngles(sourcePos, lookAt.position!, sourceEyeOffset, 0);
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
