import { composeShotStage, composeShotStageAt } from "../shared/film-stage.js";
import { isPrevisRenderClipMediaType, PREVIS_RENDER_MAX_CLIP_BYTES, PREVIS_RENDER_MAX_IMAGE_CHARS, type PrevisWorkerReply, type PrevisWorkerRequest } from "../shared/previs-render.js";
import { createFilmStageView } from "./film-stage-webgl.js";

const MAX_MODEL_BYTES = 64 * 1024 * 1024;
const MAX_MODEL_TOTAL_BYTES = 128 * 1024 * 1024;
const BUILTIN_MODEL = /^previs-library\/([a-z0-9-]+)\.glb$/;

const { previsWorker } = window as Window & {
  previsWorker?: { receive(): Promise<PrevisWorkerRequest>; reply(result: PrevisWorkerReply): void };
};

if (previsWorker) {
  const worker = previsWorker;
  void worker.receive().then(render).then(
    (result) => worker.reply(result),
    (cause: unknown) => worker.reply({ error: cause instanceof Error ? cause.message : "The whitebox preview failed." }),
  );
}

async function render({ request, daemonUrl, token }: PrevisWorkerRequest): Promise<PrevisWorkerReply> {
  const { projectId, stage, views, width, height, showGrid, builtinModelIds = [], clip } = request;
  const host = document.querySelector<HTMLDivElement>("#stage");
  if (!host) throw new Error("The whitebox renderer is missing its viewport.");
  const objectsByView = views.map((view) => view.kind === "shot"
    ? composeShotStageAt(stage, view.objectOverrides, view.objectTracks, view.frame ?? 0).objects
    : composeShotStage(stage).objects);
  const shownIds = new Set(objectsByView.flatMap((objects) => objects.map(({ id }) => id)));
  const objects = clip ? stage.objects : stage.objects.filter(({ id }) => shownIds.has(id));
  const models = objects.filter(({ kind }) => kind === "model");
  const modelPaths = new Map<string, number>();
  for (const { path } of models) modelPaths.set(path!, (modelPaths.get(path!) ?? 0) + 1);
  const sources = new Map<string, string>();
  const builtins = new Set(builtinModelIds);
  let sourceBytes = 0;
  try {
    for (const [path, copies] of modelPaths) {
      const assetId = BUILTIN_MODEL.exec(path)?.[1];
      const endpoint = assetId && builtins.has(assetId)
        ? `/film-stage-library/assets/${assetId}`
        : `/projects/${encodeURIComponent(projectId)}/files/raw?path=${encodeURIComponent(path)}`;
      const response = await fetch(new URL(endpoint, daemonUrl), {
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
      });
      if (!response.ok) throw new Error(`The whitebox renderer could not read model ${path}.`);
      const size = Number(response.headers.get("content-length"));
      if (!Number.isSafeInteger(size) || size < 1 || size > MAX_MODEL_BYTES || sourceBytes + size * copies > MAX_MODEL_TOTAL_BYTES) {
        throw new Error(`The whitebox preview exceeds its model size limit at ${path}.`);
      }
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength !== size) throw new Error(`The whitebox renderer received an incomplete model ${path}.`);
      sourceBytes += size * copies;
      sources.set(path, URL.createObjectURL(new Blob([bytes], { type: "model/gltf-binary" })));
    }

    const loading = new Set(models.map(({ id }) => id));
    let loaded!: () => void;
    let failed!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => { loaded = resolve; failed = reject; });
    if (!loading.size) loaded();
    const scene = createFilmStageView(host, (id, status) => {
      if (status === "failed") failed(new Error(`The whitebox renderer could not load model ${models.find((entry) => entry.id === id)?.path ?? id}.`));
      if (status === "ready") {
        loading.delete(id);
        if (!loading.size) loaded();
      }
    });
    try {
      scene.setObjects(objects, sources);
      await ready;
      if (clip) {
        const blob = await scene.encodeClip(clip.cameraTrack, clip.durationSeconds, new AbortController().signal, clip.objectTracks);
        if (!isPrevisRenderClipMediaType(blob.type) || !blob.size || blob.size > PREVIS_RENDER_MAX_CLIP_BYTES) {
          throw new Error("The rendered whitebox clip has an unsupported format or exceeds its size limit.");
        }
        return { images: [], clip: { mediaType: blob.type, data: await readBase64(blob) } };
      }
      const images = scene.capturePreviews(views.map((view) => view.kind === "overview"
        ? { ...view, pose: view.pose ?? stage.overview }
        : view), width, height, showGrid, objectsByView);
      if (images.reduce((sum, image) => sum + image.length, 0) > PREVIS_RENDER_MAX_IMAGE_CHARS) {
        throw new Error("The whitebox preview is too large. Use fewer views or a lower resolution.");
      }
      return { images };
    } finally {
      scene.dispose();
    }
  } finally {
    for (const url of sources.values()) URL.revokeObjectURL(url);
  }
}

function readBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the whitebox clip."));
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("Could not read the whitebox clip."));
        return;
      }
      resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    };
    reader.readAsDataURL(blob);
  });
}
