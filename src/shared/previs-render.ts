import type { FilmStage, StageCameraPose, StageObjectOverride } from "./film-stage.js";

export const PREVIS_RENDER_MAX_VIEWS = 12;
export const PREVIS_RENDER_MAX_WIDTH = 1280;
export const PREVIS_RENDER_MAX_HEIGHT = 720;
export const PREVIS_RENDER_MAX_PIXELS = 7_000_000;
export const PREVIS_RENDER_MAX_IMAGE_CHARS = 4 * 1024 * 1024;
export const PREVIS_RENDER_CHANNEL = "ohmygame:previs-render";

export type PrevisRenderView =
  | { kind: "overview"; pose?: StageCameraPose }
  | { kind: "top" }
  | { kind: "shot"; pose: StageCameraPose; avoidNearOcclusion?: boolean; objectOverrides?: StageObjectOverride[] };

export interface PrevisRenderRequest {
  projectId: string;
  stage: FilmStage;
  views: PrevisRenderView[];
  width: number;
  height: number;
  showGrid: boolean;
  /** Catalog IDs the caller resolved for an unsaved template preview. */
  builtinModelIds?: string[];
}

export interface PrevisRenderResult {
  /** Base64 JPEGs in the same order as the requested views. */
  images: string[];
}

export type PrevisRender = (request: PrevisRenderRequest, signal?: AbortSignal) => Promise<PrevisRenderResult>;

export interface PrevisWorkerRequest {
  request: PrevisRenderRequest;
  daemonUrl: string;
  token: string;
}

export type PrevisWorkerReply = PrevisRenderResult | { error: string };
