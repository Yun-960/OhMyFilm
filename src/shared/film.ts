import { AUDIO_KINDS, type AudioKind } from "./audio.js";
import { VIDEO_ASPECT_RATIOS, VIDEO_REFERENCE_MODES, VIDEO_RESOLUTIONS, type ModelRef, type RunVideoToolRequest } from "./contracts.js";

export const FILM_FILE = ".ohmygame/film.json";
export const FILM_BODY_BYTES = 4 * 1024 * 1024;
export const FILM_MAX_SHOTS = 80;
export const FILM_MAX_CANDIDATES = 24;
export const FILM_PREINSTALLED_PLUGIN_IDS = [
  "doubao-voice", "elevenlabs", "meshy", "minimax", "seedance", "tripo",
] as const;
export const FILM_BUNDLED_PLUGIN_IDS = [
  "ohmygame/film-screenwriting", "ohmygame/film-storyboard", "ohmygame/film-video-direction",
] as const;

export type FilmMediaKind = "image" | "video" | "audio";

export interface FilmCandidate {
  id: string;
  kind: FilmMediaKind;
  path: string;
  name: string;
  prompt?: string;
  model?: ModelRef;
  createdAt: string;
}

export interface FilmScene {
  id: string;
  title: string;
  summary: string;
}

export interface FilmShot {
  id: string;
  sceneId: string;
  title: string;
  prompt: string;
  durationSeconds: number;
  candidates: FilmCandidate[];
  selectedImageId?: string;
  selectedVideoId?: string;
  selectedAudioId?: string;
  trimStartSeconds?: number;
  trimEndSeconds?: number;
  subtitle?: string;
  videoVolume?: number;
  audioVolume?: number;
}

export interface FilmGenerationJob {
  id: string;
  shotId: string;
  kind: FilmMediaKind;
  prompt: string;
  model?: ModelRef;
  referenceCandidateId?: string;
  audioKind?: AudioKind;
  voiceId?: string;
  videoRecoveryInput?: { projectId: string; request: FilmVideoRecoveryInput };
  status: "running" | "succeeded" | "failed" | "interrupted";
  startedAt: string;
  finishedAt?: string;
  error?: string;
}

export type FilmVideoRecoveryInput = RunVideoToolRequest & { model: ModelRef };

export interface FilmDocument {
  version: 1;
  revision: number;
  script: string;
  scenes: FilmScene[];
  shots: FilmShot[];
  jobs?: FilmGenerationJob[];
}

export interface FilmGenerateRequest {
  revision: number;
  shotId: string;
  kind: FilmMediaKind;
  model?: ModelRef;
  prompt?: string;
  referenceCandidateId?: string;
  audioKind?: AudioKind;
  voiceId?: string;
}

export interface FilmAttachRequest {
  revision: number;
  shotId: string;
  path: string;
}

export interface FilmResumeRequest {
  revision: number;
  jobId: string;
}

export interface FilmExportResult {
  path: string;
  name: string;
}

export function emptyFilm(): FilmDocument {
  return { version: 1, revision: 0, script: "", scenes: [], shots: [] };
}

export function filmObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function boundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

export function isFilmId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value);
}

export function isFilmRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
}

export function isFilmMediaKind(value: unknown): value is FilmMediaKind {
  return value === "image" || value === "video" || value === "audio";
}

export function isFilmModel(value: unknown): value is ModelRef {
  return filmObject(value) && boundedString(value.provider, 100) && !!value.provider.trim() &&
    boundedString(value.id, 200) && !!value.id.trim();
}

export function isFilmMediaPath(value: unknown): value is string {
  return boundedString(value, 1000) && !/[\\:\0\r\n]/.test(value) &&
    value.split("/").every((segment) => segment && segment !== "." && segment !== "..");
}

function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function uniqueIds(values: Array<{ id: string }>): boolean {
  return new Set(values.map(({ id }) => id)).size === values.length;
}

export function isFilmVideoRecoveryInput(value: unknown): value is FilmVideoRecoveryInput {
  return filmObject(value) && boundedString(value.prompt, 40_000) && !!value.prompt.trim() &&
    isFilmModel(value.model) && value.model.provider.startsWith("plugin.") &&
    (value.duration === undefined || inRange(value.duration, 1, 30) && Number.isInteger(value.duration)) &&
    (value.aspectRatio === undefined || VIDEO_ASPECT_RATIOS.some((option) => option === value.aspectRatio)) &&
    (value.resolution === undefined || VIDEO_RESOLUTIONS.some((option) => option === value.resolution)) &&
    (value.referenceMode === undefined || VIDEO_REFERENCE_MODES.some((option) => option === value.referenceMode)) &&
    (value.references === undefined || Array.isArray(value.references) && value.references.length <= 30 &&
      value.references.every((reference: unknown) => filmObject(reference) && reference.type === "image" && isFilmMediaPath(reference.path)));
}

function isScene(value: unknown): value is FilmScene {
  return filmObject(value) && isFilmId(value.id) && boundedString(value.title, 200) &&
    boundedString(value.summary, 20_000);
}

function isCandidate(value: unknown): value is FilmCandidate {
  return filmObject(value) && isFilmId(value.id) && isFilmMediaKind(value.kind) && isFilmMediaPath(value.path) &&
    boundedString(value.name, 250) && boundedString(value.createdAt, 50) &&
    (value.prompt === undefined || boundedString(value.prompt, 40_000)) &&
    (value.model === undefined || isFilmModel(value.model));
}

function isShot(value: unknown): value is FilmShot {
  if (!filmObject(value) || !isFilmId(value.id) || !isFilmId(value.sceneId) ||
    !boundedString(value.title, 200) || !boundedString(value.prompt, 20_000) ||
    !inRange(value.durationSeconds, 1, 30) || !Array.isArray(value.candidates) ||
    value.candidates.length > FILM_MAX_CANDIDATES || !value.candidates.every(isCandidate) ||
    !uniqueIds(value.candidates)) return false;
  const candidates = value.candidates;
  const selected = (id: unknown, kind: FilmMediaKind) =>
    id === undefined || candidates.some((candidate) => candidate.id === id && candidate.kind === kind);
  const { trimStartSeconds: start, trimEndSeconds: end } = value;
  return selected(value.selectedImageId, "image") && selected(value.selectedVideoId, "video") &&
    selected(value.selectedAudioId, "audio") &&
    (start === undefined || inRange(start, 0, 3600)) &&
    (end === undefined || inRange(end, 0.04, 3600) && end > (typeof start === "number" ? start : 0) &&
      end - (typeof start === "number" ? start : 0) <= 120) &&
    (value.subtitle === undefined || boundedString(value.subtitle, 2000)) &&
    (value.videoVolume === undefined || inRange(value.videoVolume, 0, 1)) &&
    (value.audioVolume === undefined || inRange(value.audioVolume, 0, 1));
}

function isGenerationJob(value: unknown): value is FilmGenerationJob {
  return filmObject(value) && isFilmId(value.id) && isFilmId(value.shotId) && isFilmMediaKind(value.kind) &&
    boundedString(value.prompt, 40_000) && (value.model === undefined || isFilmModel(value.model)) &&
    (value.referenceCandidateId === undefined || isFilmId(value.referenceCandidateId)) &&
    (value.audioKind === undefined || AUDIO_KINDS.some((kind) => kind === value.audioKind)) &&
    (value.voiceId === undefined || boundedString(value.voiceId, 256)) &&
    (value.videoRecoveryInput === undefined || value.kind === "video" && filmObject(value.videoRecoveryInput) &&
      isFilmId(value.videoRecoveryInput.projectId) && isFilmVideoRecoveryInput(value.videoRecoveryInput.request)) &&
    (value.status === "running" || value.status === "succeeded" || value.status === "failed" || value.status === "interrupted") &&
    boundedString(value.startedAt, 50) && (value.finishedAt === undefined || boundedString(value.finishedAt, 50)) &&
    (value.error === undefined || boundedString(value.error, 2000));
}

export function isFilmDocument(value: unknown): value is FilmDocument {
  if (!filmObject(value) || value.version !== 1 || !isFilmRevision(value.revision) ||
    !boundedString(value.script, 120_000) || !Array.isArray(value.scenes) ||
    value.scenes.length > FILM_MAX_SHOTS || !value.scenes.every(isScene) || !uniqueIds(value.scenes) ||
    !Array.isArray(value.shots) || value.shots.length > FILM_MAX_SHOTS ||
    !value.shots.every(isShot) || !uniqueIds(value.shots)) return false;
  const sceneIds = new Set(value.scenes.map(({ id }) => id));
  return value.shots.every((shot) => sceneIds.has(shot.sceneId)) &&
    (value.jobs === undefined || Array.isArray(value.jobs) && value.jobs.length <= 20 &&
      value.jobs.every(isGenerationJob) && uniqueIds(value.jobs));
}
