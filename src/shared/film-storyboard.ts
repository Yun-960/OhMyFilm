import type { ModelRef } from "./contracts.js";
import { FILM_MAX_SHOTS, type FilmDocument, type FilmScene, type FilmShot } from "./film.js";

export const FILM_STORYBOARD_MAX_DRAFT_SHOTS = 24;
export const FILM_STORYBOARD_MAX_FOCUS = 2000;

export interface FilmStoryboardRequest {
  revision: number;
  focus?: string;
  targetSeconds?: number;
  model?: ModelRef;
}

export interface FilmStoryboardDraft {
  revision: number;
  targetSeconds?: number;
  model: ModelRef & { name: string; providerName: string };
  direction: { brief: string; continuity: string[]; questions: string[] };
  scenes: FilmScene[];
  shots: FilmShot[];
  review: {
    summary: string;
    findings: Array<{
      shotNumber: number | null;
      severity: "required" | "suggestion";
      issue: string;
      recommendation: string;
    }>;
  };
}

export function filmStoryboardFits(film: FilmDocument, draft: Pick<FilmStoryboardDraft, "scenes" | "shots">): boolean {
  return film.scenes.length + draft.scenes.length <= FILM_MAX_SHOTS && film.shots.length + draft.shots.length <= FILM_MAX_SHOTS;
}
