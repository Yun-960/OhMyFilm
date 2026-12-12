import { FILM_STAGE_SCALE } from "./film-stage.js";

export const STAGE_LIBRARY_CATEGORIES = ["architecture", "furniture", "props", "nature", "transport", "people"] as const;
export type StageLibraryCategory = typeof STAGE_LIBRARY_CATEGORIES[number];

export interface StageLibraryAsset {
  id: string;
  name: { en: string; zh: string };
  category: StageLibraryCategory;
  keywords?: string[];
  creator: string;
  license: string;
  sourceUrl?: string;
  stageScale?: number;
  /** Catalog entry for the original geometry and thumbnail of an editable derivative. */
  sourceAssetId?: string;
  componentNames?: string[];
}

export const STAGE_LIBRARY_NOTICES = ["LICENSE.toonflow.txt", "NOTICE.toonflow.md", "source-map.json"] as const;

export function readStageLibraryCatalog(entries: unknown): StageLibraryAsset[] {
  const resolved: StageLibraryAsset[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!validEntry(entry) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    resolved.push(entry);
  }
  return resolved;
}

function validAssetId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 44 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

function validEntry(value: unknown): value is StageLibraryAsset {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<StageLibraryAsset>;
  return validAssetId(entry.id) &&
    typeof entry.name?.en === "string" && Boolean(entry.name.en) && typeof entry.name.zh === "string" && Boolean(entry.name.zh) &&
    STAGE_LIBRARY_CATEGORIES.some((category) => category === entry.category) &&
    (entry.keywords === undefined || Array.isArray(entry.keywords) && entry.keywords.every((keyword) => typeof keyword === "string")) &&
    (entry.stageScale === undefined || typeof entry.stageScale === "number" && entry.stageScale >= FILM_STAGE_SCALE.min && entry.stageScale <= FILM_STAGE_SCALE.max) &&
    typeof entry.creator === "string" && Boolean(entry.creator) && typeof entry.license === "string" && Boolean(entry.license) &&
    (entry.sourceUrl === undefined || typeof entry.sourceUrl === "string" && /^https?:\/\/\S+$/.test(entry.sourceUrl)) &&
    (entry.sourceAssetId === undefined || validAssetId(entry.sourceAssetId) && entry.sourceAssetId !== entry.id) &&
    (entry.componentNames === undefined || Array.isArray(entry.componentNames) && entry.componentNames.length <= 120 &&
      entry.componentNames.every((name) => typeof name === "string" && name.length > 0 && name.length <= 160));
}
