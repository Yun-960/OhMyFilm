import { FILM_STAGE_SCALE } from "../shared/film-stage.js";

export const STAGE_LIBRARY_CATEGORIES = ["architecture", "furniture", "props", "nature", "transport", "people"] as const;
export type StageLibraryCategory = typeof STAGE_LIBRARY_CATEGORIES[number];

export interface BundledStageAsset {
  id: string;
  name: { en: string; zh: string };
  category: StageLibraryCategory;
  keywords?: string[];
  creator: string;
  license: string;
  sourceUrl?: string;
  stageScale?: number;
  modelUrl: string;
  thumbnailUrl?: string;
}

const [entries] = Object.values(import.meta.glob<unknown>("./assets/previs-library/catalog.json", { eager: true, import: "default" }));
const models = import.meta.glob<string>("./assets/previs-library/*.glb", { eager: true, import: "default", query: "?url&no-inline" });
const thumbnails = import.meta.glob<string>("./assets/previs-library/*.webp", { eager: true, import: "default", query: "?url&no-inline" });
const definedNotices = import.meta.glob<string>("./assets/previs-library/{LICENSE,LICENSE.*,NOTICE,NOTICE.*,source-map.json}", { eager: true, import: "default", query: "?url&no-inline" });

export const stageLibraryNotices = Object.entries(definedNotices).map(([path, url]) => ({ name: path.split("/").at(-1)!, url }));

export const bundledStageAssets: BundledStageAsset[] = [];
const seen = new Set<string>();
for (const entry of Array.isArray(entries) ? entries : []) {
  if (!validEntry(entry) || seen.has(entry.id)) continue;
  const base = `./assets/previs-library/${entry.id}`;
  const modelUrl = models[`${base}.glb`];
  if (!modelUrl) continue;
  seen.add(entry.id);
  bundledStageAssets.push({ ...entry, modelUrl, thumbnailUrl: thumbnails[`${base}.webp`] });
}

function validEntry(value: unknown): value is Omit<BundledStageAsset, "modelUrl" | "thumbnailUrl"> {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<BundledStageAsset>;
  return typeof entry.id === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.id) && entry.id.length <= 44 &&
    typeof entry.name?.en === "string" && Boolean(entry.name.en) && typeof entry.name.zh === "string" && Boolean(entry.name.zh) &&
    STAGE_LIBRARY_CATEGORIES.some((category) => category === entry.category) &&
    (entry.keywords === undefined || Array.isArray(entry.keywords) && entry.keywords.every((keyword) => typeof keyword === "string")) &&
    (entry.stageScale === undefined || typeof entry.stageScale === "number" && entry.stageScale >= FILM_STAGE_SCALE.min && entry.stageScale <= FILM_STAGE_SCALE.max) &&
    typeof entry.creator === "string" && Boolean(entry.creator) && typeof entry.license === "string" && Boolean(entry.license) &&
    (entry.sourceUrl === undefined || typeof entry.sourceUrl === "string" && /^https?:\/\/\S+$/.test(entry.sourceUrl));
}
