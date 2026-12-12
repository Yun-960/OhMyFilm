import {
  AmbientLight, Box3, BoxGeometry, Color, CylinderGeometry, DirectionalLight, GridHelper,
  Group, LoadingManager, Mesh, MeshStandardMaterial, OrthographicCamera, PerspectiveCamera, PlaneGeometry, Raycaster, Scene,
  SphereGeometry, Vector2, Vector3, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DEFAULT_STAGE_CAMERA, FILM_STAGE_COORDINATE_LIMIT, FILM_STAGE_FOCAL_LENGTHS, sampleStageCamera } from "../shared/film-stage.js";
import { encodeFilmStageClip, STAGE_CLIP_HEIGHT, STAGE_CLIP_WIDTH } from "./film-stage-encode.js";

const ASPECT = 16 / 9;
const STILL_WIDTH = 1920;
const STILL_HEIGHT = 1080;

export function createFilmStageView(host, onModelState) {
  const renderer = new WebGLRenderer({ antialias: true, powerPreference: "low-power" });
  const scene = new Scene();
  scene.background = new Color(0x263243);
  const camera = new PerspectiveCamera(42, ASPECT, 0.05, 400);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.minDistance = 0.2;
  controls.maxDistance = 155;
  controls.maxPolarAngle = Math.PI / 2 - 0.01;
  const ground = new Mesh(new PlaneGeometry(300, 300), new MeshStandardMaterial({ color: 0x596271, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  const grid = new GridHelper(30, 30, 0xb9ccdf, 0x808e9e);
  grid.position.y = 0.006;
  const key = new DirectionalLight(0xfff1db, 2.5);
  key.position.set(5, 9, 4);
  const fill = new DirectionalLight(0xc5dbff, 1.25);
  fill.position.set(-6, 5, -3);
  scene.add(ground, grid, new AmbientLight(0xffffff, 1.2), key, fill);

  const entries = new Map();
  let baseObjects = [];
  let encoding = false;
  let disposed = false;
  const sceneTarget = new Vector3();
  const render = () => renderer.render(scene, camera);
  const resize = () => {
    if (encoding || disposed) return;
    const width = Math.max(1, Math.min(1280, host.clientWidth));
    renderer.setSize(width, Math.round(width / ASPECT), false);
    render();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  controls.addEventListener("change", () => {
    if (controls.enabled) sceneTarget.copy(controls.target);
    render();
  });
  host.replaceChildren(renderer.domElement);

  const setView = (pose, orbit) => {
    positionCamera(camera, pose, sceneTarget);
    controls.enabled = orbit;
    grid.visible = orbit;
    if (orbit) {
      controls.target.copy(sceneTarget);
      controls.update();
    } else {
      camera.lookAt(sceneTarget);
    }
    render();
  };
  setView(DEFAULT_STAGE_CAMERA, true);
  resize();

  function remove(id, entry) {
    entries.delete(id);
    scene.remove(entry.group);
    disposeNode(entry.group);
  }

  function setObjects(objects, sources) {
    baseObjects = objects;
    const ids = new Set(objects.map(({ id }) => id));
    for (const [id, entry] of entries) if (!ids.has(id)) remove(id, entry);
    for (const prop of objects) {
      const source = prop.path && sources.get(prop.path);
      const dimensions = prop.size && `${prop.size.x}:${prop.size.y}:${prop.size.z}`;
      let entry = entries.get(prop.id);
      if (!entry || entry.kind !== prop.kind || entry.source !== source || entry.color !== prop.color || entry.scaleMode !== prop.scaleMode || dimensions !== entry.dimensions) {
        if (entry) remove(prop.id, entry);
        const group = new Group();
        entry = { group, kind: prop.kind, color: prop.color, source, scaleMode: prop.scaleMode, dimensions };
        entries.set(prop.id, entry);
        scene.add(group);
        if (source) {
          const owner = entry;
          onModelState(prop.id, "loading");
          void loadModel(source, prop.scaleMode).then((model) => {
            if (entries.get(prop.id) !== owner) { disposeNode(model); return; }
            group.add(model);
            onModelState(prop.id, "ready");
            render();
          }).catch(() => {
            if (entries.get(prop.id) === owner) onModelState(prop.id, "failed");
          });
        } else if (prop.kind !== "model") {
          group.add(primitive(prop.kind, prop.color, prop.size));
        }
      }
      placeStageObject(entry.group, prop);
    }
    render();
  }

  function setPreviewObjects(objects) {
    const byId = new Map(objects.map((prop) => [prop.id, prop]));
    for (const [id, { group }] of entries) {
      const prop = byId.get(id);
      if (prop) placeStageObject(group, prop);
      else group.visible = false;
    }
  }

  return {
    setObjects,
    setView(pose, orbit) { if (!encoding) setView(pose, orbit); },
    getPose() {
      const point = (vector) => {
        const bound = FILM_STAGE_COORDINATE_LIMIT;
        const limit = (value) => Math.round(Math.min(bound, Math.max(-bound, value)) * 1000) / 1000;
        return { x: limit(vector.x), y: limit(vector.y), z: limit(vector.z) };
      };
      return { position: point(camera.position), target: point(sceneTarget),
        focalLength: Math.round(Math.min(FILM_STAGE_FOCAL_LENGTHS.max, Math.max(FILM_STAGE_FOCAL_LENGTHS.min, camera.getFocalLength())) * 100) / 100 };
    },
    capture() {
      grid.visible = false;
      renderer.setSize(STILL_WIDTH, STILL_HEIGHT, false);
      render();
      try {
        return new Promise((resolve, reject) => renderer.domElement.toBlob((blob) => {
          if (blob?.size) resolve(blob);
          else reject(new Error("The scene preview could not capture a frame."));
        }, "image/png"));
      } finally {
        grid.visible = controls.enabled;
        resize();
      }
    },
    capturePreviews(views, width, height, showGrid, objectsByView) {
      if (disposed || encoding) throw new Error("The scene is unavailable for whitebox previews.");
      const priorGrid = grid.visible;
      grid.visible = showGrid;
      renderer.setSize(width, height, false);
      try {
        return views.map((view, index) => {
          if (objectsByView) setPreviewObjects(objectsByView[index]);
          const visible = [...entries.values()].filter(({ group }) => group.visible);
          const preview = view.kind === "top"
            ? topCamera(visible, width / height)
            : view.kind === "shot" && view.avoidNearOcclusion
              ? clearEyeLevelCamera(view.pose, width / height, visible)
              : previewCamera(view.pose ?? DEFAULT_STAGE_CAMERA, width / height);
          renderer.render(scene, preview);
          const uri = renderer.domElement.toDataURL("image/jpeg", 0.85);
          const prefix = "data:image/jpeg;base64,";
          if (!uri.startsWith(prefix)) throw new Error("The whitebox preview could not capture a frame.");
          return uri.slice(prefix.length);
        });
      } finally {
        if (objectsByView) setPreviewObjects(baseObjects);
        grid.visible = priorGrid;
        resize();
      }
    },
    async encodeClip(track, duration, signal) {
      if (disposed || encoding) throw new Error("The scene is unavailable for video export.");
      encoding = true;
      const before = this.getPose(), orbit = controls.enabled;
      try {
        controls.enabled = false;
        renderer.setSize(STAGE_CLIP_WIDTH, STAGE_CLIP_HEIGHT, false);
        return await encodeFilmStageClip(renderer.domElement, duration, (fraction) => setView(sampleStageCamera(track, fraction), false), signal);
      } finally {
        encoding = false;
        if (!disposed) {
          setView(before, orbit);
          resize();
        }
      }
    },
    dispose() {
      disposed = true;
      observer.disconnect();
      controls.dispose();
      entries.clear();
      disposeNode(scene);
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}

function placeStageObject(group, prop) {
  group.visible = prop.visible !== false;
  group.position.set(prop.position.x, prop.position.y, prop.position.z);
  const radians = Math.PI / 180;
  group.rotation.set((prop.pitch ?? 0) * radians, prop.yaw * radians, (prop.roll ?? 0) * radians, "YXZ");
  group.scale.setScalar(prop.scale);
}

function previewCamera(pose, aspect) {
  const camera = new PerspectiveCamera(42, aspect, 0.05, 400);
  const aim = new Vector3();
  positionCamera(camera, pose, aim);
  camera.lookAt(aim);
  return camera;
}

function clearEyeLevelCamera(pose, aspect, entries) {
  const { position, target } = pose;
  const inward = new Vector3(target.x - position.x, 0, target.z - position.z).normalize();
  const right = new Vector3(-inward.z, 0, inward.x);
  const groups = entries.map(({ group }) => group);
  for (const group of groups) group.updateMatrixWorld(true);
  // A ray can start inside a person's single-sided geometry without hitting it.
  const people = entries.filter(({ kind }) => kind === "person").map(({ group }) => new Box3().setFromObject(group).expandByScalar(0.08));
  const rays = new Raycaster(undefined, undefined, 0.04, 1.3);
  const samples = [[0, 0, 3], [-0.32, 0, 1], [0.32, 0, 1], [0, 0.32, 1], [0, -0.32, 1]];
  const offsets = [[0, 0], [0.65, 0], [-0.65, 0], [0.6, 0.6], [-0.6, 0.6], [0, 1], [0.95, 0], [-0.95, 0]];
  let best;
  let bestScore = Infinity;
  for (const [side, forward] of offsets) {
    const point = new Vector3(position.x, position.y, position.z).addScaledVector(right, side).addScaledVector(inward, forward);
    const camera = previewCamera({ ...pose, position: point }, aspect);
    camera.updateMatrixWorld(true);
    let score = people.some((bounds) => bounds.containsPoint(point)) ? 8 : 0;
    for (const [x, y, weight] of samples) {
      rays.setFromCamera(new Vector2(x, y), camera);
      if (rays.intersectObjects(groups, true).length) score += weight;
    }
    if (!score) return camera;
    if (score < bestScore) { best = camera; bestScore = score; }
  }
  return best;
}

function positionCamera(camera, pose, aim) {
  const { position, target, focalLength } = pose;
  camera.position.set(position.x, position.y, position.z);
  camera.setFocalLength(focalLength);
  aim.set(target.x, target.y, target.z);
  // A camera path can pass through its aim point while positions are interpolated.
  if (camera.position.distanceToSquared(aim) < 1e-8) aim.z -= 0.01;
}

function topCamera(entries, aspect) {
  const bounds = new Box3();
  for (const { group } of entries) bounds.expandByObject(group);
  if (bounds.isEmpty()) bounds.set(new Vector3(-5, 0, -5), new Vector3(5, 0, 5));
  const center = bounds.getCenter(new Vector3());
  const { x: length, z: depth } = bounds.getSize(new Vector3());
  const height = Math.max(4, length / aspect, depth) * 1.2;
  const width = height * aspect;
  const elevation = Math.max(2, bounds.max.y + 2);
  const camera = new OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 0.05, elevation - Math.min(0, bounds.min.y) + 2);
  camera.up.set(0, 0, -1);
  camera.position.set(center.x, elevation, center.z);
  camera.lookAt(center.x, bounds.min.y, center.z);
  return camera;
}

function primitive(kind, color, size) {
  const base = new MeshStandardMaterial({ color, roughness: 0.82 });
  if (kind === "block") {
    const { x, y, z } = size ?? { x: 1, y: 1, z: 1 };
    const mesh = new Mesh(new BoxGeometry(x, y, z), base);
    mesh.position.y = y / 2;
    return mesh;
  }
  if (kind === "sphere") {
    const mesh = new Mesh(new SphereGeometry(0.55, 24, 12), base);
    mesh.position.y = 0.55;
    return mesh;
  }
  const figure = new Group();
  const body = new Mesh(new CylinderGeometry(0.23, 0.28, 1.35, 14), base);
  body.position.y = 0.675;
  const head = new Mesh(new SphereGeometry(0.21, 18, 12), base);
  head.position.y = 1.56;
  const facing = new Mesh(new SphereGeometry(0.07, 12, 8), new MeshStandardMaterial({ color: 0xd9e4ee }));
  facing.position.set(0, 1.54, 0.19);
  figure.add(body, head, facing);
  return figure;
}

async function loadModel(source, scaleMode) {
  const manager = new LoadingManager();
  // GLB embeds its resources. A local file may not make the preview contact other hosts.
  manager.setURLModifier((url) => /^(blob:|data:)/i.test(url) ? url : "data:application/octet-stream,unsupported-external-resource");
  const response = await fetch(source);
  if (!response.ok) throw new Error("Model could not be read.");
  const gltf = await new GLTFLoader(manager).parseAsync(await response.arrayBuffer(), "");
  const bounds = new Box3().setFromObject(gltf.scene);
  const extent = bounds.getSize(new Vector3());
  if (bounds.isEmpty() || !Number.isFinite(extent.length()) || extent.length() <= 0) {
    disposeNode(gltf.scene);
    throw new Error("Model has no visible geometry.");
  }
  if (scaleMode === "native") return gltf.scene;
  const center = bounds.getCenter(new Vector3());
  const model = new Group();
  const scale = 1.8 / Math.max(extent.x, extent.y, extent.z);
  gltf.scene.position.add(new Vector3(-center.x, -bounds.min.y, -center.z));
  model.add(gltf.scene);
  model.scale.setScalar(scale);
  return model;
}

function disposeNode(node) {
  const resources = new Set();
  node.traverse((item) => {
    if (item.geometry) resources.add(item.geometry);
    if (item.skeleton) resources.add(item.skeleton);
    for (const material of [item.material].flat()) {
      if (!material) continue;
      for (const value of Object.values(material)) if (value?.isTexture) resources.add(value);
      resources.add(material);
    }
  });
  for (const resource of resources) resource.dispose();
}
