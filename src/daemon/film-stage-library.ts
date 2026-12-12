import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { readStageLibraryCatalog, type StageLibraryAsset } from "../shared/film-stage-library.js";
import {
  assembleStageTemplate, availableStageTemplates, stageTemplateModelIds, type StageTemplate, type StageTemplateEra,
} from "../shared/film-stage-templates.js";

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
type Preview = { mimeType: "image/png"; data: string };
type Match<T> = { value: T; score: number };
type SearchResults<T> = { items: T[]; preview?: Preview };

const ERA_ALIASES: Record<StageTemplateEra, readonly string[]> = {
  ancient: ["ancient", "古装", "古代", "古建", "明清", "明代", "明朝", "清代", "清朝"],
  republican: ["republican", "民国", "近代", "老上海"],
  vintage: ["vintage", "年代", "近现代", "七十年代", "八十年代", "1980s", "1970s"],
  contemporary: ["contemporary", "modern", "present day", "当代", "现代"],
};

const ERA_LEXICON: Record<StageTemplateEra, string> = {
  ancient: "ancient 古装 古代",
  republican: "republican 民国 近代",
  vintage: "vintage 年代 近现代",
  contemporary: "contemporary modern 当代 现代",
};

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

function containsTerm(text: string, term: string): boolean {
  if (!term) return false;
  if (/\p{Script=Han}/u.test(term)) return text.includes(term);
  const words = (value: string) => ` ${value.replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  return words(text).includes(words(term));
}

function selectedEras(text: string): StageTemplateEra[] {
  // “近现代” belongs to the vintage catalog, while “现代” by itself means contemporary.
  const query = text.replaceAll("近现代", "年代");
  return (Object.keys(ERA_ALIASES) as StageTemplateEra[]).filter((era) =>
    ERA_ALIASES[era].some((alias) => containsTerm(query, alias)));
}

function selectedSpace(genre: string): SearchStageTemplates["space"] {
  const exterior = ["exterior", "outdoors", "室外", "外景"].some((label) => containsTerm(genre, label));
  const interior = ["interior", "indoors", "室内", "内景"].some((label) => containsTerm(genre, label));
  return exterior === interior ? undefined : exterior ? "exterior" : "interior";
}

/** Owns the static archive catalog used by the editor and film tools. Public search never exposes local paths. */
export class FilmStageLibrary {
  #catalog?: Promise<{
    assets: Map<string, CatalogAsset>;
    templates: StageTemplate[];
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
      const score = query === normalized(asset.id) ? 1_000 : rank(text, query);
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
    const requirements = (input.requirements ?? []).map((label) => ({
      label, value: normalized(label).replace(/^(?:适合|包含|带有)\s*/u, ""),
    })).filter(({ value }) => value);
    const genreEras = selectedEras(genre);
    const eras = genreEras.length ? genreEras : selectedEras(query);
    const historical = ["historical", "period", "历史"].some((label) => containsTerm(genre, label));
    const genreSpace = selectedSpace(genre);
    const space = input.space ?? genreSpace ?? selectedSpace(query);
    if (genre && !genreEras.length && !historical && !genreSpace) return { items: [], preview: undefined };
    const matches = templates.flatMap((template) => {
      const { tags } = template;
      if (input.category && input.category !== template.category || space && space !== tags.space ||
        (eras.length ? !eras.includes(tags.era) : historical && tags.era === "contemporary")) return [];
      const asset = assets.get(template.hero);
      const models = template.objects.filter(({ kind }) => kind === "model");
      const geometryId = template.componentModel?.id ?? template.hero;
      const hasHero = models.some(({ assetId }) => assetId === geometryId);
      const groupedSetModel = hasHero && models.length === 1;
      const editableNames = template.objects.flatMap(({ name, assetId }) => {
        if (groupedSetModel && assetId === geometryId) return [];
        const label = name ?? (assetId ? assets.get(assetId)?.name : undefined);
        return label ? [[label.en, label] as const] : [];
      });
      const editableParts = [...new Map(editableNames).values()];
      const text = searchText([template.id, template.title.en, template.title.zh, template.description.en, template.description.zh,
        ERA_LEXICON[tags.era], tags.space, tags.space === "interior" ? "室内 内景" : "室外 外景",
        ...(hasHero ? [asset?.name.en ?? "", asset?.name.zh ?? "", ...(asset?.keywords ?? []).filter((word) => !word.startsWith("影视内景三壁置景·"))] : []),
        ...[...tags.architecture ?? [], ...tags.features ?? [], ...tags.suitableFor ?? []].flatMap(({ en, zh }) => [en, zh])]);
      const queryScore = rank(text, query);
      const matchedRequirements = requirements.filter(({ value }) => containsTerm(text, value)).map(({ label }) => label);
      const unmatched = requirements.filter(({ label }) => !matchedRequirements.includes(label));
      const adaptableFor = tags.adaptableFor ?? [];
      const matchesAdaptation = (value: string, { en, zh }: (typeof adaptableFor)[number]) =>
        containsTerm(value, normalized(en)) || containsTerm(value, normalized(zh));
      const relatedQueryTerms = adaptableFor.filter((term) => matchesAdaptation(query, term));
      const relatedRequirements = unmatched.filter(({ value }) => adaptableFor.some((term) => matchesAdaptation(value, term))).map(({ label }) => label);
      const requirementScore = requirements.reduce((points, { value }) => points + rank(text, value), 0);
      const score = queryScore + requirementScore + relatedQueryTerms.length * 6 + relatedRequirements.length * 3;
      const direct = (!query || containsTerm(text, query)) && !unmatched.length;
      const matchType = direct ? "direct" : score ? "related" : "fallback";
      return [{
        value: { id: template.id, title: template.title, description: template.description, category: template.category, space: tags.space, tags,
          heroAssetId: template.hero, objectCount: template.objects.length, modelObjectCount: models.length, groupedSetModel, editableParts,
          componentModel: template.componentModel,
          overview: template.overview, matchType, matchedRequirements, unmatchedRequirements: unmatched.map(({ label }) => label),
          relatedQueryTerms, relatedRequirements, queryMatched: Boolean(queryScore),
          hasPreview: thumbnails.has(template.hero) },
        score: (direct ? 1_000 : 0) + score,
      }];
    });
    const ranked = matches.filter(({ score }) => score > 0);
    // Fallback only broadens the text match within the requested era, category and space.
    const found = ranked.length || !genre && !space && !eras.length && !input.category ? ranked : matches;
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
    const templates = availableStageTemplates(assets);
    const thumbnails = new Set([...assets.values()].filter(({ id, sourceAssetId }) => namesSet.has(`${sourceAssetId ?? id}.webp`)).map(({ id }) => id));
    const chinesePeriodAssets = new Set(templates.filter(({ tags }) => tags.era === "ancient")
      .flatMap((template) => [template.hero, ...stageTemplateModelIds(template)]));
    return { assets, templates, thumbnails, chinesePeriodAssets };
  }

  async #results<T>(items: T[], thumbnailIds: string[]): Promise<SearchResults<T>> {
    if (!thumbnailIds.length) return { items };
    const { assets, thumbnails } = await this.#load();
    if (!thumbnailIds.some((id) => thumbnails.has(id))) return { items };
    const tileWidth = 240;
    const tileHeight = 160;
    const columns = Math.min(3, thumbnailIds.length);
    const layers = await Promise.all(thumbnailIds.map(async (id, index) => {
      const top = Math.floor(index / columns) * tileHeight;
      const left = index % columns * tileWidth;
      const thumbnailId = assets.get(id)?.sourceAssetId ?? id;
      const tile = thumbnails.has(id)
        ? await sharp(await readFile(path.join(this.directory, `${thumbnailId}.webp`))).resize(tileWidth, tileHeight, { fit: "contain", background: "#20252b" }).png().toBuffer()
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
