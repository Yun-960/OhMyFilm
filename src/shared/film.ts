import { AUDIO_KINDS, type AudioKind } from "./audio.js";
import { isFilmStage, isStageCameraTrack, isStageObjectOverrides, isStageObjectTracks, type FilmStage, type StageCameraKey, type StageObjectOverride, type StageObjectTrack } from "./film-stage.js";
import {
  VIDEO_ASPECT_RATIOS, VIDEO_MAX_DURATION_SECONDS, VIDEO_REFERENCE_MODES, VIDEO_RESOLUTIONS, type ModelRef, type RunVideoToolRequest,
  type VideoAspectRatio, type VideoReferenceMode, type VideoResolution,
} from "./contracts.js";

export const FILM_FILE = ".ohmygame/film.json";
export const FILM_BODY_BYTES = 4 * 1024 * 1024;
export const FILM_MAX_SHOTS = 80;
export const FILM_MAX_CANDIDATES = 24;
export const FILM_MAX_TRIM_SECONDS = 120;
export const FILM_MAX_AUDIO_TRACKS = 16;
export const FILM_MAX_AUDIO_OFFSET_SECONDS = 120;
export const FILM_ANALYSIS_MAX_SECONDS = FILM_MAX_TRIM_SECONDS;
export const LOCAL_TOONFLOW_PUBLISHER = "toonflow-local";
export const FILM_PREINSTALLED_PLUGIN_IDS = [
  "doubao-voice", "elevenlabs", "meshy", "minimax", "seedance", "tripo",
] as const;
export const FILM_BUNDLED_PLUGIN_IDS = [
  "ohmygame/film-screenwriting", "ohmygame/film-storyboard", "ohmygame/film-video-direction", "ohmygame/film-workspace-tools",
  "ohmygame/film-comic-production", "ohmygame/film-3d-director",
  "ohmygame/film-frame-analysis", "ohmygame/film-image-generation", "ohmygame/film-video-generation",
  "ohmygame/film-audio-generation", "ohmygame/film-ffmpeg-media", "ohmygame/film-asset-management",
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
  stage?: FilmStage;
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
  /** Offset of the shot's separate audio track in seconds (positive delays audio, negative trims start). */
  audioOffsetSeconds?: number;
  cameraTrack?: StageCameraKey[];
  objectOverrides?: StageObjectOverride[];
  objectTracks?: StageObjectTrack[];
}

export interface FilmAudioTrack {
  id: string;
  path: string;
  name: string;
  startSeconds: number;
  trimStartSeconds?: number;
  trimEndSeconds?: number;
  volume?: number;
  fadeInSeconds?: number;
  fadeOutSeconds?: number;
}

interface FilmVideoOptions {
  /** Single image used by the original Film generation request. */
  referenceCandidateId?: string;
  /** Shot image candidates in provider input order. */
  referenceCandidateIds?: string[];
  referenceMode?: VideoReferenceMode;
  aspectRatio?: VideoAspectRatio;
  resolution?: VideoResolution;
  generateAudio?: boolean;
}

export interface FilmGenerationJob extends FilmVideoOptions {
  id: string;
  shotId: string;
  kind: FilmMediaKind;
  prompt: string;
  model?: ModelRef;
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
  audioTracks?: FilmAudioTrack[];
  jobs?: FilmGenerationJob[];
}

export interface FilmGenerateRequest extends FilmVideoOptions {
  revision: number;
  shotId: string;
  kind: FilmMediaKind;
  model?: ModelRef;
  prompt?: string;
  audioKind?: AudioKind;
  voiceId?: string;
}

export interface FilmAttachRequest {
  revision: number;
  shotId: string;
  path: string;
}

export interface FilmDeleteCandidateRequest {
  revision: number;
  shotId: string;
  candidateId: string;
}

export interface FilmResumeRequest {
  revision: number;
  jobId: string;
}

export interface FilmExportResult {
  path: string;
  name: string;
  width?: number;
  height?: number;
  fps?: number;
  durationSeconds?: number;
}

export interface FilmSubtitleExportResult {
  name: string;
  text: string;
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

export function isFilmVideoOptions(value: Record<string, unknown>, kind: FilmMediaKind): boolean {
  const { referenceCandidateId, referenceCandidateIds, referenceMode, aspectRatio, resolution, generateAudio } = value;
  if (kind !== "video") {
    return [referenceCandidateId, referenceCandidateIds, referenceMode, aspectRatio, resolution, generateAudio]
      .every((option) => option === undefined);
  }
  return (referenceCandidateId === undefined || isFilmId(referenceCandidateId) && referenceCandidateIds === undefined) &&
    (referenceCandidateIds === undefined || Array.isArray(referenceCandidateIds) &&
      referenceCandidateIds.length <= (referenceMode === "frame" ? 2 : FILM_MAX_CANDIDATES) &&
      referenceCandidateIds.every(isFilmId) && new Set(referenceCandidateIds).size === referenceCandidateIds.length) &&
    (referenceMode === undefined || VIDEO_REFERENCE_MODES.some((option) => option === referenceMode)) &&
    (aspectRatio === undefined || VIDEO_ASPECT_RATIOS.some((option) => option === aspectRatio)) &&
    (resolution === undefined || VIDEO_RESOLUTIONS.some((option) => option === resolution)) &&
    (generateAudio === undefined || typeof generateAudio === "boolean");
}

export function isFilmVideoRecoveryInput(value: unknown): value is FilmVideoRecoveryInput {
  return filmObject(value) && boundedString(value.prompt, 40_000) && !!value.prompt.trim() &&
    isFilmModel(value.model) &&
    (value.duration === undefined || inRange(value.duration, 1, VIDEO_MAX_DURATION_SECONDS) && Number.isInteger(value.duration)) &&
    (value.aspectRatio === undefined || VIDEO_ASPECT_RATIOS.some((option) => option === value.aspectRatio)) &&
    (value.resolution === undefined || VIDEO_RESOLUTIONS.some((option) => option === value.resolution)) &&
    (value.generateAudio === undefined || typeof value.generateAudio === "boolean") &&
    (value.referenceMode === undefined || VIDEO_REFERENCE_MODES.some((option) => option === value.referenceMode)) &&
    (value.references === undefined || Array.isArray(value.references) && value.references.length <= 30 &&
      value.references.every((reference: unknown) => filmObject(reference) && reference.type === "image" && isFilmMediaPath(reference.path)));
}

function isScene(value: unknown): value is FilmScene {
  return filmObject(value) && isFilmId(value.id) && boundedString(value.title, 200) &&
    boundedString(value.summary, 20_000) && (value.stage === undefined || isFilmStage(value.stage, isFilmMediaPath));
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
    !inRange(value.durationSeconds, 1, VIDEO_MAX_DURATION_SECONDS) || !Array.isArray(value.candidates) ||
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
      end - (typeof start === "number" ? start : 0) <= FILM_MAX_TRIM_SECONDS) &&
    (value.subtitle === undefined || boundedString(value.subtitle, 2000)) &&
    (value.videoVolume === undefined || inRange(value.videoVolume, 0, 1)) &&
    (value.audioVolume === undefined || inRange(value.audioVolume, 0, 1)) &&
    (value.audioOffsetSeconds === undefined || inRange(value.audioOffsetSeconds, -FILM_MAX_AUDIO_OFFSET_SECONDS, FILM_MAX_AUDIO_OFFSET_SECONDS)) &&
    (value.cameraTrack === undefined || isStageCameraTrack(value.cameraTrack)) &&
    (value.objectOverrides === undefined || isStageObjectOverrides(value.objectOverrides)) &&
    (value.objectTracks === undefined || isStageObjectTracks(value.objectTracks));
}

function isAudioTrack(value: unknown): value is FilmAudioTrack {
  if (!filmObject(value) || !isFilmId(value.id) || !isFilmMediaPath(value.path) ||
    !boundedString(value.name, 250) || !inRange(value.startSeconds, 0, 3600)) return false;
  const { trimStartSeconds: start, trimEndSeconds: end } = value;
  return (start === undefined || inRange(start, 0, 3600)) &&
    (end === undefined || inRange(end, 0.01, 3600) && end > (typeof start === "number" ? start : 0)) &&
    (value.volume === undefined || inRange(value.volume, 0, 2)) &&
    (value.fadeInSeconds === undefined || inRange(value.fadeInSeconds, 0, 60)) &&
    (value.fadeOutSeconds === undefined || inRange(value.fadeOutSeconds, 0, 60));
}

function isGenerationJob(value: unknown): value is FilmGenerationJob {
  return filmObject(value) && isFilmId(value.id) && isFilmId(value.shotId) && isFilmMediaKind(value.kind) &&
    boundedString(value.prompt, 40_000) && (value.model === undefined || isFilmModel(value.model)) &&
    isFilmVideoOptions(value, value.kind) &&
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
    (value.audioTracks === undefined || Array.isArray(value.audioTracks) && value.audioTracks.length <= FILM_MAX_AUDIO_TRACKS &&
      value.audioTracks.every(isAudioTrack) && uniqueIds(value.audioTracks)) &&
    (value.jobs === undefined || Array.isArray(value.jobs) && value.jobs.length <= 20 &&
      value.jobs.every(isGenerationJob) && uniqueIds(value.jobs));
}

export function pruneShotObjectOverrides(document: FilmDocument): FilmDocument {
  if (!document.shots.some(({ objectOverrides, objectTracks }) => objectOverrides?.length || objectTracks?.length)) return document;
  const objectIds = new Map(document.scenes.map(({ id, stage }) => [id, new Set(stage?.objects.map((prop) => prop.id))]));
  const shots = document.shots.map((shot) => {
    const { objectOverrides, objectTracks, ...original } = shot;
    if (!objectOverrides?.length && !objectTracks?.length) return shot;
    const valid = objectIds.get(shot.sceneId);
    const remainingOverrides = objectOverrides?.filter(({ objectId }) => valid?.has(objectId));
    const remainingTracks = objectTracks?.filter(({ objectId }) => valid?.has(objectId));
    if (remainingOverrides?.length === objectOverrides?.length && remainingTracks?.length === objectTracks?.length) return shot;
    return {
      ...original,
      ...(remainingOverrides?.length ? { objectOverrides: remainingOverrides } : {}),
      ...(remainingTracks?.length ? { objectTracks: remainingTracks } : {}),
    };
  });
  return { ...document, shots };
}
