import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const repository = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const toonflow = path.resolve(args.find((value) => value !== "--measure-only") ?? path.join(repository, "../Toonflow-app-master"));
const nodeDirectory = path.join(toonflow, "packages/nodes/trumanMap");
const sourceRevision = "4c38a988cf15864603b322baa1cf23be2e4f1bad";
const sourceUrl = `https://github.com/HBAI-Ltd/Toonflow-app/tree/${sourceRevision}/packages/nodes/trumanMap`;
const out = path.join(repository, "src/renderer/assets/previs-library");
const maxPackBytes = 24 * 1024 * 1024;

// Select production-useful base assets by their stable Toonflow asset IDs.
const selection = {
  architecture: [
    "architecture0000", "architecture0100", "architecture0700", "architecture1000", "architecture1100", "architecture2100", "architecture2600", "architecture4700",
    "civicApartmentBlock", "civicOfficeTower", "civicFuelStation", "civicWarehouse", "civicConservatory", "civicStoneBridge",
    "easternCnCourtyardHouse", "easternCnCoveredBridge", "easternCnThatchedHut", "easternJpTempleGate", "easternJpArchedBridge",
    "themedPaifang", "themedPagoda", "themedMoonGate", "themedTorii", "themedGothicArch", "themedStoneWell",
    "masterArchitecture2794", "masterArchitecture2881", "masterArchitecture2887", "masterArchitecture2904", "masterArchitecture2958", "masterArchitecture3027",
    "steamClockTower", "cyberCapsuleHotel",
    // Original TrumanMap set roots and street sections referenced by setTemplates.ts.
    "masterArchitecture2667", "masterArchitecture2677", "masterArchitecture2678", "masterArchitecture2679",
    "masterArchitecture2760", "masterArchitecture2762", "masterArchitecture2763", "masterArchitecture2765",
    "masterArchitecture0141", "masterArchitecture2841", "masterArchitecture2842", "masterArchitecture2849",
    "masterArchitecture2854", "masterArchitecture2856", "masterArchitecture2876", "masterArchitecture2877", "masterArchitecture2888",
    "masterArchitecture2891", "masterArchitecture2892", "masterArchitecture2893", "masterArchitecture2894",
    "masterArchitecture2895", "masterArchitecture2896", "masterArchitecture2897", "masterArchitecture2899",
    "masterArchitecture2902", "masterArchitecture2905", "masterArchitecture2906", "masterArchitecture2907",
    "masterArchitecture2909", "masterArchitecture2911", "masterArchitecture3032", "masterArchitecture3152", "masterArchitecture3154",
  ],
  furniture: [
    "objectDesign0000", "objectDesign0040", "objectDesign0080", "objectDesign0120", "objectDesign0160", "objectDesign0240", "objectDesign0280", "objectDesign0320",
    "objectDesign0360", "objectDesign0400", "objectDesign0440", "objectDesign0480", "objectDesign0520", "objectDesign0560", "objectDesign0680", "objectDesign0720",
    "themedModernBench", "easternCnSquareTable", "easternCnOfficialChair", "easternJpLowTable", "civicBookcase", "civicArmchair", "civicModularSofa", "civicSwivelChair",
    "civicWorkstation", "civicKitchenIsland", "masterObject2462",
    "masterObject1056", "masterObject2452",
  ],
  props: [
    "masterObject0000", "masterObject0050", "masterObject0144", "masterObject0150", "masterObject0152", "masterObject0164", "masterObject0650", "masterObject0651",
    "masterObject2475", "masterObject3625", "objectDesign3280", "objectDesign5080", "objectDesign5600", "objectDesign5800", "objectDesign6320",
    "themedStoneLantern", "themedModernStreetlight", "themedPhoneBooth", "easternCnLantern", "easternCnWoodBucket", "easternJpShojiDoor", "easternJpSakeSet",
    "civicTrafficLight", "civicCandelabrum", "civicChandelier", "civicFloorLamp", "civicPiano", "civicBarrel", "civicSecurityCamera", "civicFridge",
    "futureCargoCrate", "backdrop",
    "masterArchitecture2766", "masterObject0084", "masterObject2597",
  ],
  nature: [
    "nature0", "nature900", "nature4500", "masterNatureBamboo", "masterNaturePine", "masterNatureBirch", "masterNatureWillow", "masterNatureMapleTree",
    "masterNatureCoconutPalm", "masterNatureSaguaro", "masterNaturePricklyPear", "easternCnBonsai", "easternJpCherryTree", "easternJpRockGarden",
    "masterNatureGranite", "masterNatureShale", "masterNatureStalactite", "masterNatureBasaltColumns", "fantasyCrystalCluster", "worldDesertRocks",
    "masterNatureHorse", "masterNatureDog", "masterNatureRabbit", "masterNatureFox", "masterNatureDuck", "masterNatureHummingbird", "masterNatureElephant", "masterNatureGoat",
  ],
  transport: [
    "civicSedan", "civicCityBus", "objectDesign0800", "objectDesign0920", "objectDesign1040", "objectDesign1120", "objectDesign1160", "objectDesign1200",
    "masterTransport0001", "masterTransport0005", "masterTransport0180", "masterTransport0256", "masterTransport0290", "masterTransport0492", "masterTransport0663",
    "masterTransport0702", "masterTransport0746", "themedWoodenCart", "easternJpUtilityBicycle", "easternCnBlackAwningBoat", "futureCargoDrone", "cyberHoverTaxi",
  ],
  people: ["person", "seatedPerson", "kneelingPerson", "riggedPerson"],
};

const [englishFile, sourceLicense, viewport] = await Promise.all([
  readFile(path.join(nodeDirectory, "i18n/en.json"), "utf8"),
  readFile(path.join(toonflow, "LICENSE"), "utf8"),
  readFile(path.join(nodeDirectory, "src/sceneViewport.ts"), "utf8"),
]);
if (!sourceLicense.includes("MIT License") || !sourceLicense.includes("Copyright (c) 2026 HBAI-Ltd")) throw new Error("Unexpected Toonflow source license");
const english = JSON.parse(englishFile);
const primitiveStart = viewport.indexOf("export function createPrimitive(");
const primitiveEnd = viewport.indexOf("export function createSceneViewport(");
if (primitiveStart === -1 || primitiveEnd <= primitiveStart) throw new Error("Could not locate the Toonflow primitive builder");
// Load the original model builders and capsule actors without the unrelated renderer and navigation engine.
const entry = [
  'export { builtinAssets, validateModel } from "./assetLibrary";',
  'export { resolveAssetModel } from "./assetModelResolver";',
  'export { createModelGroup } from "./modelGeometry";',
  'export { disposeObject } from "./sceneResources";',
  'import { BoxGeometry, CapsuleGeometry, ConeGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial, Object3D, PlaneGeometry, SphereGeometry, TorusGeometry } from "three";',
  'import { capsuleHipHeight, capsuleJointNames, capsuleRigName } from "./capsuleRig";',
  'import { createRiggedPerson } from "./riggedPerson";',
  viewport.slice(primitiveStart, primitiveEnd),
  'export { Box3, Vector3 } from "three";',
  'export { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";',
].join("\n");
const bundle = await build({
  stdin: { contents: entry, resolveDir: path.join(nodeDirectory, "src"), loader: "ts" },
  write: false,
  bundle: true,
  format: "esm",
  platform: "node",
  nodePaths: [path.join(repository, "node_modules")],
  target: "node22",
  alias: { "@toonflow/nodes-scaffold/runtime": "zod" },
  plugins: [{ name: "toonflow-metadata", setup(compiler) {
    // Toonflow's markMessages is an identity function that labels text for extraction.
    compiler.onResolve({ filter: /^@toonflow\/i18n\/vue$/ }, () => ({ path: "metadata", namespace: "toonflow-metadata" }));
    compiler.onLoad({ filter: /.*/, namespace: "toonflow-metadata" }, () => ({ contents: "export const markMessages = value => value;" }));
  } }],
});
const m = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`)
  .catch((cause) => { throw new Error(`Could not load Toonflow model builders: ${cause.message}`); });

// The texture-free source geometries use Blob reads through the browser FileReader API.
globalThis.FileReader ??= class FileReader {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend?.();
  }
};

const compiled = [];
const nativeAssets = new Map(m.builtinAssets.map((asset) => [asset.id, asset]));
const assetIds = new Set();
for (const [category, ids] of Object.entries(selection)) {
  for (const assetId of ids) {
    const asset = nativeAssets.get(assetId);
    if (!asset || assetIds.has(assetId) || asset.url || asset.provider) throw new Error(`Missing, repeated or non-local Toonflow asset: ${assetId}`);
    assetIds.add(assetId);
    const name = english[asset.name];
    if (typeof name !== "string" || !name) throw new Error(`No upstream English label for ${assetId}`);
    const id = assetId.replace(/([a-z])([A-Z])/g, "$1-$2").replace(/([a-z])(\d)/g, "$1-$2").toLowerCase();
    const group = asset.kind === "primitive" ? m.createPrimitive(asset, "#bac5d3") : m.createModelGroup(m.resolveAssetModel(asset));
    let content, dimensions;
    try {
      const size = new m.Box3().setFromObject(group).getSize(new m.Vector3());
      dimensions = [size.x, size.y, size.z];
      content = await new m.GLTFExporter().parseAsync(group, { binary: true, onlyVisible: true });
      m.validateModel(content);
    } catch (cause) {
      throw new Error(`Failed to export ${assetId}: ${cause.message}`);
    } finally { m.disposeObject(group); }
    const extent = Math.max(...dimensions);
    const stageScale = Number(Math.min(20, Math.max(0.05, extent / 1.8)).toFixed(4));
    const metadata = { id, name: { en: name, zh: asset.name }, category, ...(asset.tags?.length ? { keywords: asset.tags } : {}),
      creator: "HBAI-Ltd (Toonflow)", license: "MIT", sourceUrl, stageScale };
    const bytes = Buffer.from(content);
    const provenance = { id, toonflowAssetId: assetId, ...(asset.blueprint ? { blueprint: asset.blueprint } : {}),
      physicalBounds: dimensions.map((size) => Number(size.toFixed(4))), bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    compiled.push({ metadata, bytes, provenance });
  }
}

const totalBytes = compiled.reduce((total, artifact) => total + artifact.bytes.length, 0);
if (totalBytes > maxPackBytes) throw new Error(`Generated pack exceeds its ${maxPackBytes} byte size budget`);
if (!args.includes("--measure-only")) {
  await mkdir(out, { recursive: true });
  for (const { bytes, metadata } of compiled) await writeFile(path.join(out, `${metadata.id}.glb`), bytes);
  await writeFile(path.join(out, "catalog.json"), `${JSON.stringify(compiled.map(({ metadata }) => metadata), null, 2)}\n`);
  const sourceMap = { repository: "https://github.com/HBAI-Ltd/Toonflow-app", revision: sourceRevision,
    path: "packages/nodes/trumanMap/src", assets: compiled.map(({ provenance }) => provenance) };
  await writeFile(path.join(out, "source-map.json"), `${JSON.stringify(sourceMap, null, 2)}\n`);
  await writeFile(path.join(out, "LICENSE.toonflow.txt"), sourceLicense.replaceAll("\r\n", "\n"));
}
console.log(JSON.stringify({ models: compiled.length, totalBytes, categories: Object.fromEntries(Object.entries(selection).map(([category, ids]) => [category, ids.length])) }));
