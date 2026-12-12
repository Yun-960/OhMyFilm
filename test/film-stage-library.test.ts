import path from "node:path";
import sharp from "sharp";
import { expect, it } from "vitest";
import { FilmStageLibrary } from "../src/daemon/film-stage-library.js";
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
    query: "\u660e\u4ee3\u5e73\u6c11\u4f4f\u5b85\u5802\u5c4b", genre: "\u53e4\u88c5", space: "interior",
    requirements: ["\u9002\u5408\u53cc\u4eba\u5bf9\u767d"], includePreviews: true,
  });
  expect(items[0]).toMatchObject({ id: "tea-house", modelObjectCount: 1, objectCount: 2, space: "interior" });
  expect(preview?.mimeType).toBe("image/png");
  const outdoors = await library.searchTemplates({ genre: "\u53e4\u88c5", space: "exterior" });
  expect(outdoors.items.map(({ id }) => id)).toEqual(["ancient-street", "water-town"]);
  const template = (await library.getTemplate("tea-house"))!;
  expect(stageTemplateModelIds(template)).toEqual(["master-architecture-2877"]);
  const paths = new Map([["master-architecture-2877", "media/tea-house.glb"]]);
  const first = await library.assembleTemplate(template, paths, "zh");
  const second = await library.assembleTemplate(template, paths, "zh");
  expect(first.objects[0]).toMatchObject({ kind: "model", path: "media/tea-house.glb", scaleMode: "native" });
  expect(first.objects[0].id).not.toBe(second.objects[0].id);
  first.objects[0].position.x = 17;
  expect(second.objects[0].position.x).toBe(0);
});
