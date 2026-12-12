import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { readStageLibraryCatalog, type StageLibraryAsset } from "../shared/film-stage-library.js";
import { assembleStageTemplate, availableStageTemplates, stageTemplateModelIds, type StageTemplate } from "../shared/film-stage-templates.js";

export const STAGE_LIBRARY_SEARCH_LIMIT = 12;

export interface SearchStageModels {
  query?: string;
  category?: string;
  style?: string;
  limit?: number;
  includeThumbnails?: boolean;
}

export interface SearchStageTemplates {
  query?: string;
  category?: string;
  genre?: string;
  space?: "interior" | "exterior";
  requirements?: string[];
  limit?: number;
  includePreviews?: boolean;
}

type StageAssetSource = {
  physicalBounds?: [number, number, number];
  toonflowAssetId?: string;
  sha256?: string;
};
type CatalogAsset = StageLibraryAsset & StageAssetSource & { file: string };
type CatalogTemplate = StageTemplate & { space: "interior" | "exterior" };
type Preview = { mimeType: "image/png"; data: string };
type Match<T> = { value: T; score: number };
type SearchResults<T> = { items: T[]; preview?: Preview };

const CHINESE_PERIOD_TEMPLATES = new Set(["ancient-street", "water-town", "inn-room", "period-study", "tea-house", "academy"]);
const OUTDOOR_TEMPLATES = new Set(["ancient-street", "water-town", "hospital-campus"]);

function normalized(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[_-]+/g, " ").trim();
}

function searchText(fields: readonly string[]): string {
  return normalized(fields.join(" "));
}

/** Names and keywords drive search. Short Chinese bigrams help match compound descriptions. */
function rank(text: string, query: string): number {
  if (!query) return 0;
  if (text.includes(query)) return 12;
  const words = query.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.reduce((points, word) => {
    if (text.includes(word)) return points + 6;
    if (!/^\p{Script=Han}{3,}$/u.test(word)) return points;
    const characters = [...word];
    return points + characters.slice(0, -1).filter((character, index) => text.includes(character + characters[index + 1])).length;
  }, 0);
}

function best<T>(matches: Match<T>[], limit: number | undefined): T[] {
  const count = limit !== undefined && Number.isSafeInteger(limit) ? Math.max(1, Math.min(STAGE_LIBRARY_SEARCH_LIMIT, limit)) : STAGE_LIBRARY_SEARCH_LIMIT;
  return matches.sort((a, b) => b.score - a.score).slice(0, count).map(({ value }) => value);
}

function sourceMetadata(value: unknown): Map<string, StageAssetSource> {
  if (!value || typeof value !== "object" || !("assets" in value) || !Array.isArray(value.assets)) return new Map();
  const records = new Map<string, StageAssetSource>();
  for (const entry of value.assets) {
    if (!entry || typeof entry !== "object" || typeof entry.id !== "string") continue;
    const { physicalBounds, sha256, toonflowAssetId } = entry as Record<string, unknown>;
    records.set(entry.id, {
      ...(Array.isArray(physicalBounds) && physicalBounds.length === 3 && physicalBounds.every((amount) =>
        typeof amount === "number" && Number.isFinite(amount) && amount >= 0) ? { physicalBounds: physicalBounds as [number, number, number] } : {}),
      ...(typeof sha256 === "string" && /^[0-9a-f]{64}$/.test(sha256) ? { sha256 } : {}),
      ...(typeof toonflowAssetId === "string" ? { toonflowAssetId } : {}),
    });
  }
  return records;
}

function templateGenre(template: CatalogTemplate, genre: string): boolean {
  if (!genre) return true;
  const period = ["historical", "period", "\u53e4\u88c5", "\u5386\u53f2", "\u5e74\u4ee3"];
  const aliases = {
    period,
    modern: ["modern", "contemporary", "\u73b0\u4ee3", "\u5f53\u4ee3"],
    exterior: ["exterior", "outdoors", "\u5916\u666f"],
  }[template.category];
  const labels = CHINESE_PERIOD_TEMPLATES.has(template.id) ? [...aliases, ...period, "chinese ancient"] : aliases;
  return labels.some((label) => genre.includes(label));
}

/** Owns the static archive catalog used by the editor and film tools. Public search never exposes local paths. */
export class FilmStageLibrary {
  #catalog?: Promise<{
    assets: Map<string, CatalogAsset>;
    templates: CatalogTemplate[];
    thumbnails: Set<string>;
    chinesePeriodAssets: Set<string>;
  }>;

  constructor(private readonly directory: string) {}

  async getAsset(assetId: string): Promise<CatalogAsset | undefined> {
    return (await this.#load()).assets.get(assetId);
  }

  async getTemplate(templateId: string): Promise<StageTemplate | undefined> {
    return (await this.#load()).templates.find((template) => template.id === templateId);
  }

  async assembleTemplate(template: StageTemplate, paths: ReadonlyMap<string, string>, locale: "en" | "zh") {
    return assembleStageTemplate(template, paths, locale, (await this.#load()).assets);
  }

  async searchModels(input: SearchStageModels = {}) {
    const { assets, thumbnails, chinesePeriodAssets } = await this.#load();
    const query = normalized(input.query ?? "");
    const style = normalized(input.style ?? "");
    const matches: Match<CatalogAsset>[] = [];
    for (const asset of assets.values()) {
      if (input.category && input.category !== asset.category) continue;
      const text = searchText([asset.id, asset.name.en, asset.name.zh, asset.category, asset.toonflowAssetId ?? "", ...(asset.keywords ?? [])]);
      const accepted = style === "chinese ancient" ? chinesePeriodAssets.has(asset.id) || asset.id.startsWith("eastern-cn-") : !style || text.includes(style);
      const score = rank(text, query);
      if (accepted && (!query || score)) matches.push({ value: asset, score });
    }
    const items = best(matches, input.limit).map(({ file: _file, ...asset }, index) =>
      ({ ...asset, number: index + 1, hasThumbnail: thumbnails.has(asset.id) }));
    return this.#results(items, input.includeThumbnails && items.length ? items.map(({ id }) => id) : []);
  }

  async searchTemplates(input: SearchStageTemplates = {}) {
    const { templates, assets, thumbnails } = await this.#load();
    const query = normalized(input.query ?? "");
    const genre = normalized(input.genre ?? "");
    const requirements = (input.requirements ?? []).map((label) => ({ label, value: normalized(label) })).filter(({ value }) => value);
    const matches = templates.flatMap((template) => {
      if (input.category && input.category !== template.category || input.space && input.space !== template.space || !templateGenre(template, genre)) return [];
      const asset = assets.get(template.hero);
      const text = searchText([template.id, template.title.en, template.title.zh, template.description.en, template.description.zh,
        template.category, template.space, asset?.name.en ?? "", asset?.name.zh ?? "", ...(asset?.keywords ?? [])]);
      const queryScore = rank(text, query);
      const matchedRequirements = requirements.filter(({ value }) => text.includes(value)).map(({ label }) => label);
      const requirementScore = requirements.reduce((points, { value }) => points + rank(text, value), 0);
      return [{
        value: { id: template.id, title: template.title, description: template.description, category: template.category, space: template.space,
          heroAssetId: template.hero, objectCount: template.objects.length, modelObjectCount: template.objects.filter(({ kind }) => kind === "model").length,
          overview: template.overview, matchedRequirements, queryMatched: Boolean(queryScore),
          hasPreview: thumbnails.has(template.hero) },
        score: queryScore + requirementScore,
      }];
    });
    const ranked = query || requirements.length ? matches.filter(({ score }) => score > 0) : matches;
    const found = ranked.length || !genre && !input.space && !input.category ? ranked : matches;
    const items = best(found, input.limit).map((item, index) => ({ ...item, number: index + 1 }));
    return this.#results(items, input.includePreviews && items.length ? items.map(({ heroAssetId }) => heroAssetId) : []);
  }

  #load() {
    return this.#catalog ??= this.#readCatalog();
  }

  async #readCatalog() {
    const [text, sources, names] = await Promise.all([
      readFile(path.join(this.directory, "catalog.json"), "utf8"),
      readFile(path.join(this.directory, "source-map.json"), "utf8").then((content) => sourceMetadata(JSON.parse(content)), (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return new Map<string, StageAssetSource>();
      }),
      readdir(this.directory),
    ]);
    const namesSet = new Set(names);
    const assets = new Map(readStageLibraryCatalog(JSON.parse(text)).filter(({ id }) => namesSet.has(`${id}.glb`))
      .map((asset) => [asset.id, { ...asset, ...sources.get(asset.id), file: path.join(this.directory, `${asset.id}.glb`) }]));
    const templates: CatalogTemplate[] = availableStageTemplates(assets).map((template) =>
      ({ ...template, space: OUTDOOR_TEMPLATES.has(template.id) ? "exterior" : "interior" }));
    const thumbnails = new Set([...assets.keys()].filter((id) => namesSet.has(`${id}.webp`)));
    const chinesePeriodAssets = new Set(templates.filter(({ id }) => CHINESE_PERIOD_TEMPLATES.has(id)).flatMap(stageTemplateModelIds));
    return { assets, templates, thumbnails, chinesePeriodAssets };
  }

  async #results<T>(items: T[], thumbnailIds: string[]): Promise<SearchResults<T>> {
    if (!thumbnailIds.length) return { items };
    const { thumbnails } = await this.#load();
    if (!thumbnailIds.some((id) => thumbnails.has(id))) return { items };
    const tileWidth = 240;
    const tileHeight = 160;
    const columns = Math.min(3, thumbnailIds.length);
    const layers = await Promise.all(thumbnailIds.map(async (id, index) => {
      const top = Math.floor(index / columns) * tileHeight;
      const left = index % columns * tileWidth;
      const tile = thumbnails.has(id)
        ? await sharp(await readFile(path.join(this.directory, `${id}.webp`))).resize(tileWidth, tileHeight, { fit: "contain", background: "#20252b" }).png().toBuffer()
        : undefined;
      const number = index + 1;
      const badge = Buffer.from(`<svg width="40" height="32" xmlns="http://www.w3.org/2000/svg"><rect width="40" height="32" rx="5" fill="#111318"/><text x="20" y="23" text-anchor="middle" fill="white" font-size="20" font-family="sans-serif">${number}</text></svg>`);
      return [...(tile ? [{ input: tile, top, left }] : []), { input: badge, top: top + 6, left: left + 6 }];
    }));
    const bytes = await sharp({ create: {
      width: columns * tileWidth, height: Math.ceil(thumbnailIds.length / columns) * tileHeight, channels: 3, background: "#111318",
    } }).composite(layers.flat()).png().toBuffer();
    return { items, preview: { mimeType: "image/png", data: bytes.toString("base64") } };
  }
}
