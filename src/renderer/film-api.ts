import type { FilmDocument, FilmExportResult, FilmGenerateRequest } from "../shared/film.js";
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

export function attachFilmMedia(projectId: string, revision: number, shotId: string, path: string): Promise<FilmDocument> {
  return request(`${filmRoute(projectId)}/attach`, { method: "POST", body: JSON.stringify({ revision, shotId, path }) });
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
