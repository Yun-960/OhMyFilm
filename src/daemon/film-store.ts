import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { AUDIO_KINDS } from "../shared/audio.js";
import type { RunToolRequest, ToolRunFile } from "../shared/contracts.js";
import {
  emptyFilm, FILM_BODY_BYTES, FILM_FILE, FILM_MAX_CANDIDATES, filmObject,
  isFilmDocument, isFilmId, isFilmMediaKind, isFilmMediaPath, isFilmModel, isFilmRevision, isFilmVideoRecoveryInput,
  type FilmAttachRequest, type FilmCandidate, type FilmDocument, type FilmExportResult,
  type FilmGenerateRequest, type FilmGenerationJob, type FilmMediaKind, type FilmResumeRequest, type FilmShot,
} from "../shared/film.js";
import { PROJECT_DATA_DIRECTORY } from "../shared/project-layout.js";
import { exportFilm } from "./film-export.js";
import { GenerationShutdown } from "./media-task-journal.js";
import { realFolders } from "./project-layout.js";
import type { ProjectManager } from "./projects.js";
import { replaceFile } from "./replace-file.js";
import type { ToolRunner } from "./tools.js";
import { getWorkspaceMedia } from "./workspace.js";

export class FilmError extends Error {
  constructor(message: string, readonly statusCode = 400) { super(message); }
}

const MAX_ACTIVE_OPERATIONS = 3;
const GENERATION_TOOLS: Record<FilmMediaKind, string> = {
  image: "generate-image", video: "generate-video", audio: "generate-audio",
};

interface FilmStoreOptions {
  projects: Pick<ProjectManager, "get" | "addMedia">;
  tools: Pick<ToolRunner, "prepare" | "runPrepared" | "file" | "hasVideoRecovery" | "clearVideoRecovery">;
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
        ...(current.jobs ? { jobs: current.jobs } : {}),
      });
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
        const job: FilmGenerationJob = {
          id, shotId: shot.id, kind: request.kind, prompt, status: "running", startedAt: new Date().toISOString(),
          ...(request.model ? { model: request.model } : {}),
          ...(request.referenceCandidateId ? { referenceCandidateId: request.referenceCandidateId } : {}),
          ...(request.audioKind ? { audioKind: request.audioKind } : {}),
          ...(request.voiceId ? { voiceId: request.voiceId } : {}),
        };
        const referenceId = request.referenceCandidateId;
        const reference = referenceId ? shot.candidates.find((candidate) => candidate.id === referenceId && candidate.kind === "image") : undefined;
        if (referenceId && !reference) throw new FilmError("Choose an image reference from this shot.");
        const input = toolInput(shot, request, prompt, reference);
        signal.throwIfAborted();
        await this.#write(projectId, { ...document, jobs: [...(document.jobs ?? []).slice(-19), job] });
        return { job, input };
      });
      started = true;
      const tool = GENERATION_TOOLS[request.kind];
      const prepared = await this.options.tools.prepare(tool, input, projectId);
      signal.throwIfAborted();
      if (request.kind === "video" && isFilmVideoRecoveryInput(prepared)) {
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

  async export(projectId: string, revision: unknown, externalSignal?: AbortSignal): Promise<FilmExportResult> {
    if (!isFilmRevision(revision)) throw new FilmError("Invalid film revision.");
    const controller = this.#startOperation(projectId, randomUUID());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60 * 1000), ...(externalSignal ? [externalSignal] : [])]);
    try {
      const document = await this.#atRevision(projectId, revision);
      const project = this.#project(projectId);
      return await exportFilm(project.workspacePath, document.shots, signal, async (file) => {
        signal.throwIfAborted();
        const name = "Film export.mp4";
        const assetPath = await this.options.projects.addMedia(projectId, name, { file }, { origin: "generated" });
        return { name: path.basename(assetPath), path: assetPath };
      });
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
    const next = { ...document, revision: document.revision + 1 };
    await writeFilm(this.#project(projectId).workspacePath, next);
    return next;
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
    if (this.#operations.has(projectId)) throw new FilmError("A film generation or export is already running in this project.", 409);
    if (this.#operations.size >= MAX_ACTIVE_OPERATIONS) throw new FilmError("Too many film operations are running.", 429);
    const controller = new AbortController();
    this.#operations.set(projectId, { id, controller });
    return controller;
  }
}

async function readFilm(workspace: string): Promise<FilmDocument> {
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
    (value.referenceCandidateId !== undefined && (value.kind !== "video" || !isFilmId(value.referenceCandidateId))) ||
    (value.audioKind !== undefined && (value.kind !== "audio" || !AUDIO_KINDS.some((kind) => kind === value.audioKind))) ||
    (value.voiceId !== undefined && (value.kind !== "audio" || typeof value.voiceId !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(value.voiceId)))) {
    throw new FilmError("Invalid shot generation request.");
  }
  const request = value as unknown as FilmGenerateRequest;
  const model = request.model;
  return model ? { ...request, model: { provider: model.provider, id: model.id } } : request;
}

function readAttachRequest(value: unknown): FilmAttachRequest {
  if (!filmObject(value) || !isFilmRevision(value.revision) || !isFilmId(value.shotId) || !isFilmMediaPath(value.path)) {
    throw new FilmError("Invalid shot attachment request.");
  }
  return { revision: value.revision, shotId: value.shotId, path: value.path };
}

function readResumeRequest(value: unknown): FilmResumeRequest {
  if (!filmObject(value) || !isFilmRevision(value.revision) || !isFilmId(value.jobId)) {
    throw new FilmError("Invalid film task resume request.");
  }
  return { revision: value.revision, jobId: value.jobId };
}

function toolInput(shot: FilmShot, request: FilmGenerateRequest, prompt: string, reference?: FilmCandidate): RunToolRequest {
  const { model } = request;
  if (request.kind === "image") return { prompt, ...(model ? { imageModel: model } : {}) };
  if (request.kind === "video") return {
    prompt, ...(model ? { model } : {}), duration: Math.round(shot.durationSeconds), aspectRatio: "16:9",
    ...(reference ? { references: [{ type: "image", path: reference.path }] } : {}),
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

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
