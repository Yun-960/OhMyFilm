import type { FilmDeleteCandidateRequest, FilmDocument, FilmExportResult, FilmGenerateRequest, FilmSubtitleExportResult } from "../shared/film.js";
import type { FilmStoryboardDraft, FilmStoryboardRequest } from "../shared/film-storyboard.js";
import type { FilmStageTemplateInput, FilmStageTemplateResult, PlaceLibraryModelInput, PlaceLibraryModelResult } from "../shared/film-stage-operation.js";
import { request } from "./api.js";

function filmRoute(projectId: string) {
  return `/projects/${encodeURIComponent(projectId)}/film`;
}

export type GenerateFilmMedia = Omit<FilmGenerateRequest, "revision">;

export function getFilm(projectId: string, signal?: AbortSignal): Promise<FilmDocument> {
  return request(filmRoute(projectId), { signal });
}

export function saveFilm(projectId: string, film: FilmDocument): Promise<FilmDocument> {
  return request(filmRoute(projectId), { method: "PUT", body: JSON.stringify(film) });
}

export function applyFilmStageTemplate(projectId: string, input: FilmStageTemplateInput, signal: AbortSignal): Promise<FilmStageTemplateResult> {
  return request(`${filmRoute(projectId)}/stage-template`, { method: "POST", body: JSON.stringify(input), signal });
}

export function placeFilmLibraryModel(projectId: string, input: PlaceLibraryModelInput, signal: AbortSignal): Promise<PlaceLibraryModelResult> {
  return request(`${filmRoute(projectId)}/stage-model`, { method: "POST", body: JSON.stringify(input), signal });
}

export function attachFilmMedia(projectId: string, revision: number, shotId: string, path: string): Promise<FilmDocument> {
  return request(`${filmRoute(projectId)}/attach`, { method: "POST", body: JSON.stringify({ revision, shotId, path }) });
}

export function deleteFilmCandidate(projectId: string, input: FilmDeleteCandidateRequest): Promise<FilmDocument> {
  return request(`${filmRoute(projectId)}/delete-candidate`, { method: "POST", body: JSON.stringify(input) });
}

export function analyzeFilmVideo(projectId: string, revision: number, path: string, signal: AbortSignal): Promise<FilmDocument> {
  return request(`${filmRoute(projectId)}/analyze-video`, { method: "POST", body: JSON.stringify({ revision, path }), signal });
}

export function draftFilmStoryboard(projectId: string, body: FilmStoryboardRequest, signal: AbortSignal): Promise<FilmStoryboardDraft> {
  return request(`${filmRoute(projectId)}/storyboard-draft`, { method: "POST", body: JSON.stringify(body), signal });
}

export function generateFilmMedia(projectId: string, revision: number, input: GenerateFilmMedia, signal: AbortSignal): Promise<FilmDocument> {
  return request(`${filmRoute(projectId)}/generate`, { method: "POST", body: JSON.stringify({ revision, ...input }), signal });
}

export function resumeFilmMedia(projectId: string, revision: number, jobId: string, signal: AbortSignal): Promise<FilmDocument> {
  return request(`${filmRoute(projectId)}/resume`, { method: "POST", body: JSON.stringify({ revision, jobId }), signal });
}

export function exportFilm(projectId: string, revision: number, signal: AbortSignal): Promise<FilmExportResult> {
  return request(`${filmRoute(projectId)}/export`, { method: "POST", body: JSON.stringify({ revision }), signal });
}

export function exportFilmSubtitles(projectId: string, revision: number, signal: AbortSignal): Promise<FilmSubtitleExportResult> {
  return request(`${filmRoute(projectId)}/export-subtitles`, { method: "POST", body: JSON.stringify({ revision }), signal });
}
