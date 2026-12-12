import { getWorkspaceAsset, listWorkspaceFiles, uploadProjectMedia } from "./api.js";
import type { BundledStageAsset } from "./film-stage-library-catalog.js";

/** Each model placed on stage gets an ordinary, portable project GLB. Reuse identical imports across sessions. */
export async function importBundledStageAsset(projectId: string, asset: BundledStageAsset, signal: AbortSignal): Promise<string> {
  const response = await fetch(asset.modelUrl, { signal });
  if (!response.ok) throw new Error(`Could not read the local stage model (HTTP ${response.status}).`);
  const bytes = await response.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const fingerprint = Array.from(digest.subarray(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const stem = `stage-${asset.id}-${fingerprint}`;
  const existing = (await listWorkspaceFiles(projectId)).filter((file) => {
    const name = file.path.split("/").at(-1) ?? "";
    return file.mediaType === "model" && file.size === bytes.byteLength && name.startsWith(stem) && /^(?:-\d+)?\.glb$/.test(name.slice(stem.length));
  });

  for (const file of existing) {
    signal.throwIfAborted();
    try {
      const candidate = await getWorkspaceAsset(projectId, file.path, signal);
      const contents = new Uint8Array(await candidate.arrayBuffer());
      const expected = new Uint8Array(bytes);
      if (contents.length === expected.length && contents.every((byte, index) => byte === expected[index])) return file.path;
    } catch {
      // An asset may have moved between listing and reading it. A fresh copy restores the stage link.
      signal.throwIfAborted();
    }
  }
  signal.throwIfAborted();
  const file = new File([bytes], `${stem}.glb`, { type: "model/gltf-binary" });
  return (await uploadProjectMedia(projectId, file, "model/gltf-binary", signal)).path;
}
