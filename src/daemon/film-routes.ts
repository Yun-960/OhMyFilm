import { readFile } from "node:fs/promises";
import type { FastifyInstance, FastifyReply } from "fastify";
import { FILM_BODY_BYTES, filmObject } from "../shared/film.js";
import { FilmAnalysisError } from "./film-analysis.js";
import { FilmExportError } from "./film-export.js";
import type { FilmStageLibrary } from "./film-stage-library.js";
import { StageModelError } from "./film-stage-model.js";
import { FilmStoryboardError } from "./film-storyboard.js";
import { FilmError, type FilmStore } from "./film-store.js";
import { ProjectAssetError } from "./projects.js";
import { ToolRunError } from "./tools.js";
import { WorkspaceError } from "./workspace.js";

type FilmRoute = { Params: { projectId: string }; Body: unknown };
const FILM_ROUTE = "/projects/:projectId/film";

export function registerFilmRoutes(app: FastifyInstance, store: FilmStore, stageLibrary?: FilmStageLibrary): void {
  app.addHook("preClose", async () => store.close());
  app.get<FilmRoute>(FILM_ROUTE, (request, reply) =>
    replyTo(reply, () => store.read(request.params.projectId)));
  app.put<FilmRoute>(FILM_ROUTE, { bodyLimit: FILM_BODY_BYTES }, (request, reply) =>
    replyTo(reply, () => store.save(request.params.projectId, request.body)));
  app.post<FilmRoute>(`${FILM_ROUTE}/attach`, (request, reply) =>
    replyTo(reply, () => store.attach(request.params.projectId, request.body)));
  app.post<FilmRoute>(`${FILM_ROUTE}/delete-candidate`, (request, reply) =>
    replyToOperation(reply, (signal) => store.deleteCandidate(request.params.projectId, request.body, signal)));
  app.post<FilmRoute>(`${FILM_ROUTE}/shot-object-overrides`, (request, reply) =>
    replyToOperation(reply, (signal) => store.setShotObjectOverrides(request.params.projectId, request.body, signal)));
  app.post<FilmRoute>(`${FILM_ROUTE}/stage-template`, (request, reply) =>
    replyToOperation(reply, (signal) => store.applyStageTemplate(request.params.projectId, request.body, signal)));
  app.post<FilmRoute>(`${FILM_ROUTE}/stage-model`, (request, reply) =>
    replyToOperation(reply, (signal) => store.placeLibraryModel(request.params.projectId, request.body, signal)));
  app.post<FilmRoute>(`${FILM_ROUTE}/stage-model/inspect`, (request, reply) =>
    replyToOperation(reply, (signal) => store.inspectStageModel(request.params.projectId, request.body, signal)));
  app.post<FilmRoute>(`${FILM_ROUTE}/stage-model/split`, (request, reply) =>
    replyToOperation(reply, (signal) => store.splitStageModel(request.params.projectId, request.body, signal)));
  if (stageLibrary) app.get<{ Params: { assetId: string } }>("/film-stage-library/assets/:assetId", async (request, reply) => {
    const asset = await stageLibrary.getAsset(request.params.assetId);
    if (!asset) return reply.code(404).send({ error: "Built-in model not found." });
    const bytes = await readFile(asset.file);
    return reply.type("model/gltf-binary").header("content-length", bytes.length).send(bytes);
  });
  app.post<FilmRoute>(`${FILM_ROUTE}/generate`, (request, reply) =>
    replyToOperation(reply, (signal) => store.generate(request.params.projectId, request.body, signal)));
  app.post<FilmRoute>(`${FILM_ROUTE}/analyze-video`, (request, reply) =>
    replyToOperation(reply, (signal) => store.analyzeVideo(request.params.projectId, request.body, signal)));
  app.post<FilmRoute>(`${FILM_ROUTE}/storyboard-draft`, (request, reply) =>
    replyToOperation(reply, (signal) => store.draftStoryboard(request.params.projectId, request.body, signal)));
  app.post<FilmRoute>(`${FILM_ROUTE}/resume`, (request, reply) =>
    replyToOperation(reply, (signal) => store.resume(request.params.projectId, request.body, signal)));
  app.post<FilmRoute>(`${FILM_ROUTE}/export`, (request, reply) =>
    replyToOperation(reply, (signal) => store.export(request.params.projectId,
      filmObject(request.body) ? request.body.revision : undefined, signal)));
  app.post<FilmRoute>(`${FILM_ROUTE}/export-subtitles`, (request, reply) =>
    replyToOperation(reply, (signal) => store.exportSubtitles(request.params.projectId,
      filmObject(request.body) ? request.body.revision : undefined, signal)));
}

async function replyToOperation<T>(reply: FastifyReply, operation: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const cancel = () => { if (!reply.raw.writableFinished) controller.abort(); };
  reply.raw.once("close", cancel);
  if (reply.raw.destroyed) cancel();
  try { return await replyTo(reply, () => operation(controller.signal)); }
  finally { reply.raw.off("close", cancel); }
}

async function replyTo<T>(reply: FastifyReply, operation: () => Promise<T>) {
  try {
    return await operation();
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (cause instanceof FilmStoryboardError) return reply.code(cause.statusCode).send({ error: message, ...(cause.code ? { code: cause.code } : {}) });
  if (cause instanceof FilmError || cause instanceof FilmExportError || cause instanceof FilmAnalysisError || cause instanceof StageModelError ||
      cause instanceof ToolRunError || cause instanceof ProjectAssetError) {
      return reply.code(cause.statusCode).send({ error: message });
    }
    if (cause instanceof WorkspaceError) return reply.code(cause.code === "ENOENT" ? 404 : 400).send({ error: message });
    if (cause instanceof Error && cause.name === "AbortError") return reply.code(499).send({ error: "The film operation was cancelled." });
    if (cause instanceof Error && cause.name === "TimeoutError") return reply.code(504).send({ error: "The film operation took too long." });
    throw cause;
  }
}
