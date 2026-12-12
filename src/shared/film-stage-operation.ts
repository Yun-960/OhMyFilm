import type { FilmDocument } from "./film.js";

export interface FilmStageTemplateInput {
  revision: number;
  templateId: string;
  mode: "replace" | "merge" | "preview" | "new";
  sceneId?: string;
  shotId?: string;
  shotTitle?: string;
  locale?: "en" | "zh";
  preserveCameraTracks?: boolean;
}

/** The result of committing a template to a Film project. */
export interface FilmStageTemplateResult {
  document: FilmDocument;
  sceneId: string;
  shotId?: string;
}
