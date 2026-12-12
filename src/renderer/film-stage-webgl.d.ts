import type { StageCameraKey, StageCameraPose, StageObject } from "../shared/film-stage.js";
import type { PrevisRenderView } from "../shared/previs-render.js";

export interface FilmStageView {
  setObjects(objects: readonly StageObject[], sources: ReadonlyMap<string, string>): void;
  setView(pose: StageCameraPose, orbit: boolean): void;
  getPose(): StageCameraPose;
  capture(): Promise<Blob>;
  capturePreviews(views: readonly PrevisRenderView[], width: number, height: number, showGrid: boolean, objectsByView?: readonly (readonly StageObject[])[]): string[];
  encodeClip(track: readonly StageCameraKey[], duration: number, signal: AbortSignal): Promise<Blob>;
  dispose(): void;
}

export function createFilmStageView(host: HTMLDivElement, onModelState: (id: string, status: "loading" | "ready" | "failed") => void): FilmStageView;
