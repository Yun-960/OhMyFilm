import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";

const library = new URL("../src/renderer/assets/previs-library/", import.meta.url);
const recipes = JSON.parse(await readFile(new URL("previs-editable-objects.json", import.meta.url), "utf8"));
const check = process.argv.includes("--check");
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Each authored range identifies a source mesh node and inclusive triangle indices.
// A recipe's source fingerprint prevents ranges from being reused on reordered geometry.
function meshNodes(document) {
  return document.getRoot().listNodes().flatMap((node, index) => {
    const mesh = node.getMesh();
    if (!mesh) return [];
    const primitives = mesh.listPrimitives();
    if (!node.getWorldMatrix().every((value, index) => value === identity[index])) {
      throw new Error("Unexpected world transform in authored mesh " + node.getName());
    }
    if (primitives.some((primitive) => primitive.getMode() !== 4 || !primitive.getIndices() ||
      !primitive.getAttribute("POSITION") || primitive.listTargets().length || primitive.listExtensions().length)) {
      throw new Error("Expected indexed, static triangle geometry in " + node.getName());
    }
    return [{ index, node, mesh, primitives }];
  });
}

// Compare each ordered triangle's material and vertex attributes, independent of the node hierarchy.
function geometryHash(document) {
  const materials = document.getRoot().listMaterials();
  const triangles = [];
  for (const { primitives } of meshNodes(document)) {
    for (const primitive of primitives) {
      const indices = primitive.getIndices().getArray();
      const material = materials.indexOf(primitive.getMaterial());
      const attributes = primitive.listSemantics().sort().map((semantic) => {
        const accessor = primitive.getAttribute(semantic);
        return { semantic, array: accessor.getArray(), width: accessor.getElementSize() };
      });
      for (let index = 0; index < indices.length; index += 3) {
        const vertices = [indices[index], indices[index + 1], indices[index + 2]];
        triangles.push(JSON.stringify([material, ...attributes.map(({ semantic, array, width }) =>
          [semantic, ...vertices.flatMap((vertex) => Array.from(array.subarray(vertex * width, (vertex + 1) * width)))])]));
      }
    }
  }
  const hash = createHash("sha256");
  for (const triangle of triangles.sort()) hash.update(triangle).update("\n");
  return hash.digest("hex");
}

function primitiveSubset(document, source, triangles) {
  const sourceIndices = source.getIndices().getArray();
  const vertices = new Map();
  const vertexIndices = [];
  const indices = [];
  for (const triangle of triangles) {
    for (let index = 3 * triangle; index < 3 * triangle + 3; index++) {
      const vertex = sourceIndices[index];
      if (!vertices.has(vertex)) {
        vertices.set(vertex, vertices.size);
        vertexIndices.push(vertex);
      }
      indices.push(vertices.get(vertex));
    }
  }

  const buffer = source.getIndices().getBuffer();
  const indexArray = vertices.size > 65536 ? new Uint32Array(indices) : new Uint16Array(indices);
  const indexAccessor = document.createAccessor().setType("SCALAR").setArray(indexArray).setBuffer(buffer);
  const primitive = document.createPrimitive().setMode(source.getMode()).setMaterial(source.getMaterial()).setIndices(indexAccessor);
  for (const semantic of source.listSemantics()) {
    const attribute = source.getAttribute(semantic);
    const array = attribute.getArray();
    const width = attribute.getElementSize();
    const selected = new array.constructor(vertexIndices.length * width);
    for (const [index, vertex] of vertexIndices.entries()) {
      selected.set(array.subarray(vertex * width, (vertex + 1) * width), index * width);
    }
    const accessor = document.createAccessor().setType(attribute.getType()).setArray(selected)
      .setNormalized(attribute.getNormalized()).setBuffer(buffer);
    primitive.setAttribute(semantic, accessor);
  }
  return primitive;
}

function getPivot(parts) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const primitive of parts) {
    const position = primitive.getAttribute("POSITION");
    const partMin = position.getMinNormalized([0, 0, 0]);
    const partMax = position.getMaxNormalized([0, 0, 0]);
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], partMin[axis]);
      max[axis] = Math.max(max[axis], partMax[axis]);
    }
  }
  return [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2];
}

function groupModel(document, groups) {
  const root = document.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  if (!scene || root.listScenes().length !== 1 || root.listSkins().length || root.listAnimations().length) {
    throw new Error("Expected a single static scene");
  }
  const meshes = new Map(meshNodes(document).map((mesh) => [mesh.index, mesh]));
  const remaining = new Map();

  for (const group of groups) {
    const category = document.createNode(group.name);
    scene.addChild(category);
    for (const { name, triangles } of group.objects) {
      const byNode = new Map();
      for (const [index, first, last] of triangles) {
        const entry = meshes.get(index);
        if (entry?.primitives.length !== 1) throw new Error("Unexpected primitive layout for " + name);
        const primitive = entry.primitives[0];
        const count = primitive.getIndices().getCount() / 3;
        if (!remaining.has(index)) remaining.set(index, new Set(Array.from({ length: count }, (_, i) => i)));
        if (!byNode.has(index)) byNode.set(index, []);
        for (let triangle = first; triangle <= last; triangle++) {
          if (!remaining.get(index).delete(triangle)) throw new Error("Invalid or already assigned triangle in " + name);
          byNode.get(index).push(triangle);
        }
      }

      const part = document.createNode(name);
      category.addChild(part);
      const prepared = [...byNode].map(([index, selected]) => {
        const { node, primitives } = meshes.get(index);
        return { label: node.getName(), primitive: primitiveSubset(document, primitives[0], selected) };
      });
      // Moving the named parent rotates around the physical object's base. The inverse
      // translation on every child leaves undeformed world-space vertices unchanged.
      const pivot = getPivot(prepared.map(({ primitive }) => primitive));
      part.setTranslation(pivot);
      for (const { label, primitive } of prepared) {
        const mesh = document.createMesh(label).addPrimitive(primitive);
        part.addChild(document.createNode(label).setMesh(mesh).setTranslation(pivot.map((value) => -value)));
      }
    }
  }

  for (const [index, triangles] of remaining) {
    const { node, mesh, primitives } = meshes.get(index);
    if (!triangles.size && !node.listChildren().length) node.dispose();
    else if (!triangles.size) node.setMesh(null);
    else node.setMesh(document.createMesh(node.getName()).addPrimitive(primitiveSubset(document, primitives[0], triangles)));
    if (mesh.listParents().every((parent) => parent === root)) {
      for (const primitive of primitives) primitive.dispose();
      mesh.dispose();
    }
  }
  for (const accessor of root.listAccessors()) {
    if (accessor.listParents().every((parent) => parent === root)) accessor.dispose();
  }
}

const outputIds = new Set(Object.keys(recipes).map((id) => "editable-architecture-" + id));
const catalogFile = new URL("catalog.json", library);
const sourceMapFile = new URL("source-map.json", library);
const catalogText = await readFile(catalogFile, "utf8");
const sourceMapText = await readFile(sourceMapFile, "utf8");
const catalog = JSON.parse(catalogText).filter(({ id }) => !outputIds.has(id));
const sourceMap = JSON.parse(sourceMapText);
sourceMap.assets = sourceMap.assets.filter(({ id }) => !outputIds.has(id));
const files = [];

for (const [id, { sourceSha256, groups }] of Object.entries(recipes)) {
  const sourceAssetId = "master-architecture-" + id;
  const source = await readFile(new URL(sourceAssetId + ".glb", library));
  if (digest(source) !== sourceSha256) throw new Error("Update the " + id + " recipe for the revised source triangles.");
  const document = await io.readBinary(source);
  const originalGeometry = geometryHash(document);
  groupModel(document, groups);
  const output = await io.writeBinary(document);
  const reopened = await io.readBinary(output);
  if (geometryHash(reopened) !== originalGeometry) throw new Error("Grouping changed geometry for " + id);
  const assetId = "editable-architecture-" + id;
  const destination = new URL(assetId + ".glb", library);
  const metadata = catalog.find(({ id }) => id === sourceAssetId);
  const provenance = sourceMap.assets.find(({ id }) => id === sourceAssetId);
  if (!metadata || !provenance || provenance.sha256 !== sourceSha256) throw new Error("Missing source metadata for " + sourceAssetId);
  const componentNames = groups.flatMap(({ objects }) => objects.map(({ name }) => name));
  const sha256 = digest(output);
  catalog.push({ ...metadata, id: assetId, name: { en: metadata.name.en + " (named parts)", zh: metadata.name.zh + "（可拆分部件）" },
    sourceAssetId, componentNames });
  sourceMap.assets.push({ ...provenance, id: assetId, bytes: output.length, sha256, sourceAssetId, sourceSha256 });
  files.push({ destination, output });
  console.log(JSON.stringify({
    assetId, sha256, bytes: output.length, names: componentNames,
  }));
}

for (const [destination, contents, original] of [
  [catalogFile, catalog, catalogText], [sourceMapFile, sourceMap, sourceMapText],
]) {
  const output = JSON.stringify(contents, null, 2);
  if (check && output !== JSON.stringify(JSON.parse(original), null, 2)) throw new Error("Regenerate " + destination.pathname);
  if (!check) files.push({ destination, output: Buffer.from(output + "\n") });
}
for (const { destination, output } of files) {
  if (check) {
    const existing = await readFile(destination);
    if (!existing.equals(output)) throw new Error("Regenerate " + destination.pathname);
  } else await writeFile(destination, output);
}
