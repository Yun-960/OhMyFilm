import { readStageLibraryCatalog, STAGE_LIBRARY_NOTICES, type StageLibraryAsset } from "../shared/film-stage-library.js";

export { STAGE_LIBRARY_CATEGORIES, type StageLibraryCategory } from "../shared/film-stage-library.js";

export interface BundledStageAsset extends StageLibraryAsset {
  modelUrl: string;
  thumbnailUrl?: string;
}

const [entries] = Object.values(import.meta.glob<unknown>("./assets/previs-library/catalog.json", { eager: true, import: "default" }));

function libraryUrl(file: string): string {
  if (import.meta.env.DEV) {
    const source = `./assets/previs-library/${file}`;
    return new URL(source, import.meta.url).href;
  }
  return new URL(`previs-library/${file}`, document.baseURI).href;
}

export const stageLibraryNotices = STAGE_LIBRARY_NOTICES.map((name) => ({ name, url: libraryUrl(name) }));
export const bundledStageAssets: BundledStageAsset[] = readStageLibraryCatalog(entries).map((asset) => ({
  ...asset,
  modelUrl: libraryUrl(`${asset.id}.glb`),
  thumbnailUrl: libraryUrl(`${asset.sourceAssetId ?? asset.id}.webp`),
}));
