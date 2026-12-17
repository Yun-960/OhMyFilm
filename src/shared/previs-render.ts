import type { FilmStage, StageCameraKey, StageCameraPose, StageObjectOverride, StageObjectTrack } from "./film-stage.js";

export const PREVIS_RENDER_MAX_VIEWS = 12;
export const PREVIS_RENDER_MAX_WIDTH = 1280;
export const PREVIS_RENDER_MAX_HEIGHT = 720;
export const PREVIS_RENDER_MAX_PIXELS = 7_000_000;
export const PREVIS_RENDER_MAX_IMAGE_CHARS = 4 * 1024 * 1024;
export const PREVIS_RENDER_MAX_CLIP_BYTES = 32 * 1024 * 1024;
export const PREVIS_RENDER_CHANNEL = "ohmygame:previs-render";

export type PrevisRenderView =
  | { kind: "overview"; pose?: StageCameraPose }
  | { kind: "top" }
  | {
    kind: "shot";
    pose: StageCameraPose;
    avoidNearOcclusion?: boolean;
    objectOverrides?: StageObjectOverride[];
    objectTracks?: StageObjectTrack[];
    frame?: number;
  };

export interface PrevisRenderRequest {
  projectId: string;
  stage: FilmStage;
  views: PrevisRenderView[];
  width: number;
  height: number;
  showGrid: boolean;
  /** Catalog IDs the caller resolved for an unsaved template preview. */
  builtinModelIds?: string[];
  /** Render a saved camera track (and optional animated object tracks) as a clip instead of requesting still views. */
  clip?: { cameraTrack: StageCameraKey[]; durationSeconds: number; objectTracks?: StageObjectTrack[] };
}

export type PrevisRenderClipMediaType = "video/mp4" | "video/webm";

export interface PrevisRenderClip {
  data: string;
  mediaType: PrevisRenderClipMediaType;
}

export interface PrevisRenderResult {
  /** Base64 JPEGs in the same order as the requested views. */
  images: string[];
  clip?: PrevisRenderClip;
}

export function isPrevisRenderClipMediaType(value: unknown): value is PrevisRenderClipMediaType {
  return value === "video/mp4" || value === "video/webm";
}

export function isPrevisRenderClip(value: unknown): value is PrevisRenderClip {
  const clip = value as Partial<PrevisRenderClip> | undefined;
  return !!clip && isPrevisRenderClipMediaType(clip.mediaType) && typeof clip.data === "string" &&
    clip.data.length > 0 && clip.data.length <= Math.ceil(PREVIS_RENDER_MAX_CLIP_BYTES / 3) * 4;
}

export type PrevisRender = (request: PrevisRenderRequest, signal?: AbortSignal) => Promise<PrevisRenderResult>;

export interface PrevisWorkerRequest {
  request: PrevisRenderRequest;
  daemonUrl: string;
  token: string;
}

export type PrevisWorkerReply = PrevisRenderResult | { error: string };
