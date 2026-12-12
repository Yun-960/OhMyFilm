import type { FilmDocument } from "./film.js";
import type { StageObject, StagePoint } from "./film-stage.js";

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

export interface PlaceLibraryModelInput {
  revision: number;
  sceneId: string;
  assetId: string;
  name?: string;
  position?: StagePoint;
  yaw?: number;
  /** Multiplier of the catalog placement size. */
  scale?: number;
  locale?: "en" | "zh";
}

export interface PlaceLibraryModelResult {
  document: FilmDocument;
  sceneId: string;
  object: StageObject;
  reusedAsset: boolean;
}
