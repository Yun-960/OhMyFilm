import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { FILM_MAX_SHOTS } from "../shared/film.js";
import type { FilmStore } from "./film-store.js";

const revision = Type.Integer({ minimum: 0, description: "Current revision returned by get_film" });
const id = Type.String({ pattern: "^[A-Za-z0-9_-]{1,100}$" });
const optionalText = Type.Optional(Type.String());
const seconds = Type.Number({ minimum: 0 });
const model = Type.Object({ provider: Type.String(), id: Type.String() });
const result = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: {} });

export function createFilmAgentTools(projectId: string, film: FilmStore): ToolDefinition[] {
  const current = async (expected: number) => {
    const document = await film.read(projectId);
    if (document.revision !== expected) throw new Error("The film changed. Read get_film and reconcile the edits before retrying.");
    return document;
  };
  return [
    defineTool({
      name: "get_film",
      label: "Read film",
      description: "Read this Film project's script, scenes, ordered shots, takes, edits, and current revision.",
      parameters: Type.Object({}),
      execute: async () => result(await film.read(projectId)),
    }),
    defineTool({
      name: "save_film_storyboard",
      label: "Save storyboard",
      description: "Save a film script and ordered storyboard. List all scenes and shots, retaining the IDs of existing shots to keep their takes and edits.",
      parameters: Type.Object({
        revision,
        script: optionalText,
        scenes: Type.Array(Type.Object({ id, title: Type.String(), summary: Type.String() }), { maxItems: FILM_MAX_SHOTS }),
        shots: Type.Array(Type.Object({
          id,
          sceneId: id,
          title: Type.String(),
          prompt: Type.String(),
          durationSeconds: Type.Number({ minimum: 1, maximum: 30 }),
          subtitle: optionalText,
        }), { maxItems: FILM_MAX_SHOTS }),
      }),
      execute: async (_callId, input) => {
        const document = await current(input.revision);
        const existing = new Map(document.shots.map((shot) => [shot.id, shot]));
        const updated = await film.save(projectId, {
          ...document,
          script: input.script ?? document.script,
          scenes: input.scenes,
          shots: input.shots.map((shot) => ({ candidates: [], ...existing.get(shot.id), ...shot })),
        });
        return result({ revision: updated.revision, scenes: updated.scenes.length, shots: updated.shots.length });
      },
    }),
    defineTool({
      name: "attach_film_asset",
      label: "Attach take",
      description: "Attach an existing project image, video, or audio file to a shot as a candidate. Pass a workspace-relative path.",
      parameters: Type.Object({ revision, shotId: id, path: Type.String({ minLength: 1 }) }),
      execute: async (_callId, input) => {
        const document = await film.attach(projectId, input);
        return result({ revision: document.revision, shot: document.shots.find((shot) => shot.id === input.shotId) });
      },
    }),
    defineTool({
      name: "generate_film_shot",
      label: "Generate film take",
      description: "Submit one paid image, video, or audio generation for a shot using the configured provider. Adds a candidate on success and preserves the selected take. Use the latest revision.",
      parameters: Type.Object({
        revision,
        shotId: id,
        kind: Type.Union([Type.Literal("image"), Type.Literal("video"), Type.Literal("audio")]),
        model: Type.Optional(model),
        prompt: optionalText,
        referenceCandidateId: Type.Optional(id),
        audioKind: Type.Optional(Type.Union([Type.Literal("speech"), Type.Literal("music"), Type.Literal("sound-effect")])),
        voiceId: optionalText,
      }),
      execute: async (_callId, input, signal) => {
        const document = await film.generate(projectId, input, signal);
        return result({ revision: document.revision, shot: document.shots.find((shot) => shot.id === input.shotId) });
      },
    }),
    defineTool({
      name: "resume_film_shot",
      label: "Resume film take",
      description: "Resume an interrupted video job using its original provider receipt. Refuses jobs without a verified task or result and never submits a replacement.",
      parameters: Type.Object({ revision, jobId: id }),
      execute: async (_callId, input, signal) => {
        const document = await film.resume(projectId, input, signal);
        const job = document.jobs?.find((job) => job.id === input.jobId);
        return result({ revision: document.revision, job, shot: document.shots.find((shot) => shot.id === job?.shotId) });
      },
    }),
    defineTool({
      name: "select_film_take",
      label: "Select film take",
      description: "Select an approved image, video, or audio candidate for a shot and set its trim points. Pass null to clear a choice or trim.",
      parameters: Type.Object({
        revision,
        shotId: id,
        imageId: Type.Optional(Type.Union([id, Type.Null()])),
        videoId: Type.Optional(Type.Union([id, Type.Null()])),
        audioId: Type.Optional(Type.Union([id, Type.Null()])),
        trimStartSeconds: Type.Optional(Type.Union([seconds, Type.Null()])),
        trimEndSeconds: Type.Optional(Type.Union([seconds, Type.Null()])),
      }),
      execute: async (_callId, input) => {
        const document = await current(input.revision);
        if (!document.shots.some((shot) => shot.id === input.shotId)) throw new Error("Film shot not found.");
        const updated = await film.save(projectId, {
          ...document,
          shots: document.shots.map((shot) => shot.id === input.shotId ? {
            ...shot,
            selectedImageId: input.imageId === undefined ? shot.selectedImageId : input.imageId ?? undefined,
            selectedVideoId: input.videoId === undefined ? shot.selectedVideoId : input.videoId ?? undefined,
            selectedAudioId: input.audioId === undefined ? shot.selectedAudioId : input.audioId ?? undefined,
            trimStartSeconds: input.trimStartSeconds === undefined ? shot.trimStartSeconds : input.trimStartSeconds ?? undefined,
            trimEndSeconds: input.trimEndSeconds === undefined ? shot.trimEndSeconds : input.trimEndSeconds ?? undefined,
          } : shot),
        });
        return result({ revision: updated.revision, shot: updated.shots.find((shot) => shot.id === input.shotId) });
      },
    }),
    defineTool({
      name: "export_film",
      label: "Export film",
      description: "Render the saved cut as an MP4 in this Film project's assets. Every shot needs a selected video candidate.",
      parameters: Type.Object({ revision }),
      execute: async (_callId, input, signal) => result(await film.export(projectId, input.revision, signal)),
    }),
  ];
}
