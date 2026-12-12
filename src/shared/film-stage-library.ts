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

function validEntry(value: unknown): value is StageLibraryAsset {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<StageLibraryAsset>;
  return typeof entry.id === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.id) && entry.id.length <= 44 &&
    typeof entry.name?.en === "string" && Boolean(entry.name.en) && typeof entry.name.zh === "string" && Boolean(entry.name.zh) &&
    STAGE_LIBRARY_CATEGORIES.some((category) => category === entry.category) &&
    (entry.keywords === undefined || Array.isArray(entry.keywords) && entry.keywords.every((keyword) => typeof keyword === "string")) &&
    (entry.stageScale === undefined || typeof entry.stageScale === "number" && entry.stageScale >= FILM_STAGE_SCALE.min && entry.stageScale <= FILM_STAGE_SCALE.max) &&
    typeof entry.creator === "string" && Boolean(entry.creator) && typeof entry.license === "string" && Boolean(entry.license) &&
    (entry.sourceUrl === undefined || typeof entry.sourceUrl === "string" && /^https?:\/\/\S+$/.test(entry.sourceUrl));
}
