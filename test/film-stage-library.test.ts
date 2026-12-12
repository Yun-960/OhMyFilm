import path from "node:path";
import sharp from "sharp";
import { expect, it } from "vitest";
import { FilmStageLibrary } from "../src/daemon/film-stage-library.js";
import { readStageModel } from "../src/daemon/film-stage-model.js";
import { readFile } from "node:fs/promises";
import { stageTemplateModelIds } from "../src/shared/film-stage-templates.js";

const library = new FilmStageLibrary(path.resolve("src/renderer/assets/previs-library"));

it("searches the shipped models with local previews and exposes portable source metadata", async () => {
  const { items, preview } = await library.searchModels({
    query: "courtyard", category: "architecture", limit: 2, includeThumbnails: true,
  });
  expect(items).toHaveLength(2);
  expect(items[0]).toMatchObject({ number: 1, license: "MIT", hasThumbnail: true });
  expect(items[0].physicalBounds).toHaveLength(3);
  expect(items[0]).not.toHaveProperty("file");
  expect(preview?.mimeType).toBe("image/png");
  expect(await sharp(Buffer.from(preview!.data, "base64")).metadata()).toMatchObject({ width: 480, height: 160 });
  expect((await library.getAsset(items[0].id))?.file).toMatch(/\.glb$/);
  expect(await library.getAsset("../catalog")).toBeUndefined();
});

it("finds period interiors and materializes the same built-in template without changing its source", async () => {
  const { items, preview } = await library.searchTemplates({
    query: "明代平民住宅堂屋", genre: "古装", space: "interior",
    requirements: ["木结构", "门窗", "可放置饭桌", "适合双人对白"], includePreviews: true,
  });
  expect(items[0]).toMatchObject({
    id: "tea-house", modelObjectCount: 1, objectCount: 2, space: "interior", tags: { era: "ancient" },
    matchType: "related", queryMatched: false, groupedSetModel: true, editableParts: [{ en: "Guest", zh: "茶客" }],
    matchedRequirements: ["木结构", "门窗", "适合双人对白"], relatedRequirements: ["可放置饭桌"], unmatchedRequirements: ["可放置饭桌"],
    relatedQueryTerms: [expect.objectContaining({ zh: "堂屋" })],
  });
  expect(items.every(({ tags }) => tags.era === "ancient")).toBe(true);
  expect(preview?.mimeType).toBe("image/png");
  const template = (await library.getTemplate("tea-house"))!;
  expect(stageTemplateModelIds(template)).toEqual(["editable-architecture-2877"]);
  const paths = new Map([["editable-architecture-2877", "media/tea-house.glb"]]);
  const first = await library.assembleTemplate(template, paths, "zh");
  const second = await library.assembleTemplate(template, paths, "zh");
  expect(first.objects[0]).toMatchObject({ kind: "model", path: "media/tea-house.glb", scaleMode: "native" });
  expect(first.objects[0].id).not.toBe(second.objects[0].id);
  first.objects[0].position.x = 17;
  expect(second.objects[0].position.x).toBe(0);
});

it("keeps styles, indoor spaces, and outdoor spaces distinct across Chinese and English search", async () => {
  for (const genre of ["古装", "明清", "chinese_ancient"]) {
    const { items } = await library.searchTemplates({ genre, space: "interior" });
    expect(items.map(({ id }) => id)).toEqual(["inn-room", "period-study", "tea-house", "academy"]);
  }
  const searches = await Promise.all([
    library.searchTemplates({ genre: "古装", space: "exterior" }),
    library.searchTemplates({ genre: "民国", space: "interior" }),
    library.searchTemplates({ genre: "近现代", space: "interior" }),
    library.searchTemplates({ genre: "当代", space: "exterior" }),
    library.searchTemplates({ query: "地铁站台", space: "interior" }),
  ]);
  expect(searches.map(({ items }) => items.map(({ id }) => id))).toEqual([
    ["ancient-street", "water-town"], ["shanghai-parlor", "period-cafe"], ["period-classroom", "eighties-living-room"],
    ["hospital-campus"], ["subway-platform"],
  ]);
});

it("ships named editable components and original thumbnails for all four period interiors", async () => {
  const { items } = await library.searchTemplates({ genre: "古装", space: "interior" });
  for (const template of items) {
    expect(template.componentModel?.nodeNames.length).toBeGreaterThan(4);
    expect(template.hasPreview).toBe(true);
    const asset = await library.getAsset(template.componentModel!.id);
    expect(asset?.sourceAssetId).toBe(template.heroAssetId);
    const model = await readStageModel(await readFile(asset!.file));
    expect(model.sourceHash).toBe(asset!.sha256);
    expect([...model.infos.values()].map(({ name }) => name)).toEqual(expect.arrayContaining(template.componentModel!.nodeNames));
  }
  const assetId = items.find(({ id }) => id === "tea-house")!.componentModel!.id;
  const models = await library.searchModels({ query: assetId, limit: 1, includeThumbnails: true });
  expect(models.items[0]).toMatchObject({ id: assetId, hasThumbnail: true });
  expect(models.preview?.mimeType).toBe("image/png");
});

it("distinguishes direct matches from suggestions and keeps fallback within the requested filters", async () => {
  const direct = await library.searchTemplates({ query: "古装茶馆", requirements: ["柜台"], limit: 1 });
  expect(direct.items[0]).toMatchObject({ id: "tea-house", matchType: "direct", matchedRequirements: ["柜台"] });
  const fallback = await library.searchTemplates({ query: "火星太空港", genre: "古代", space: "interior", limit: 2 });
  expect(fallback.items).toHaveLength(2);
  expect(fallback.items.every(({ matchType, tags }) => matchType === "fallback" && tags.era === "ancient" && tags.space === "interior")).toBe(true);
});
