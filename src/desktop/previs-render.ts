import { BrowserWindow } from "electron";
import { VIDEO_MAX_DURATION_SECONDS } from "../shared/contracts.js";
import type { DaemonRuntime } from "../shared/desktop-runtime.js";
import { isFilmMediaPath } from "../shared/film.js";
import { isFilmStage, isStageCameraTrack } from "../shared/film-stage.js";
import {
  isPrevisRenderClip, PREVIS_RENDER_MAX_HEIGHT, PREVIS_RENDER_MAX_IMAGE_CHARS, PREVIS_RENDER_MAX_PIXELS, PREVIS_RENDER_MAX_VIEWS, PREVIS_RENDER_MAX_WIDTH,
  type PrevisRender, type PrevisRenderRequest, type PrevisRenderResult, type PrevisWorkerReply,
} from "../shared/previs-render.js";

interface DesktopPrevisRendererOptions {
  pageUrl: string;
  preloadPath: string;
  runtime(): DaemonRuntime;
}

export function createDesktopPrevisRenderer(options: DesktopPrevisRendererOptions): PrevisRender {
  return async (request, signal) => {
    signal?.throwIfAborted();
    validateRequest(request);
    const runtime = options.runtime();
    const window = new BrowserWindow({
      show: false,
      width: request.width,
      height: request.height,
      webPreferences: {
        preload: options.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    const contents = window.webContents;
    contents.setAudioMuted(true);
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-frame-navigate", (event) => event.preventDefault());
    contents.on("will-redirect", (event) => event.preventDefault());

    const isWorker = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
      !window.isDestroyed() && event.senderFrame === contents.mainFrame && event.senderFrame?.url === options.pageUrl;
    let abort: (() => void) | undefined;
    try {
      return await new Promise<PrevisRenderResult>((resolve, reject) => {
        abort = () => reject(signal?.reason);
        signal?.addEventListener("abort", abort, { once: true });
        contents.ipc.handle("ohmygame:previs-worker-request", (event) => {
          if (!isWorker(event)) throw new Error("Invalid whitebox renderer source.");
          return { request, daemonUrl: runtime.url, token: runtime.token };
        });
        contents.ipc.on("ohmygame:previs-worker-result", (event, reply: PrevisWorkerReply) => {
          if (!isWorker(event)) return;
          if (reply && typeof reply === "object" && "error" in reply && typeof reply.error === "string") {
            reject(new Error(reply.error.slice(0, 1000)));
          } else if (isRenderResult(reply, request)) {
            resolve(reply);
          } else {
            reject(new Error("The whitebox renderer returned an invalid result."));
          }
        });
        contents.once("render-process-gone", (_event, details) => reject(new Error(`The whitebox renderer stopped (${details.reason}).`)));
        window.once("closed", () => reject(new Error("The whitebox renderer closed.")));
        void window.loadURL(options.pageUrl).catch(reject);
      });
    } finally {
      if (abort) signal?.removeEventListener("abort", abort);
      if (!window.isDestroyed()) window.destroy();
    }
  };
}

function validateRequest(request: PrevisRenderRequest): void {
  const { projectId, stage, width, height, views, builtinModelIds, clip } = request;
  if (typeof projectId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(projectId) || !isFilmStage(stage, isFilmMediaPath)) {
    throw new Error("Invalid whitebox project or stage.");
  }
  if (!Number.isInteger(width) || width < 1 || width > PREVIS_RENDER_MAX_WIDTH ||
      !Number.isInteger(height) || height < 1 || height > PREVIS_RENDER_MAX_HEIGHT ||
      !Array.isArray(views) || views.length > PREVIS_RENDER_MAX_VIEWS ||
      width * height * views.length > PREVIS_RENDER_MAX_PIXELS) {
    throw new Error("Invalid whitebox preview size or view count.");
  }
  if (clip) {
    if (views.length || width !== PREVIS_RENDER_MAX_WIDTH || height !== PREVIS_RENDER_MAX_HEIGHT ||
        !isStageCameraTrack(clip.cameraTrack) || !clip.cameraTrack.length ||
        !Number.isFinite(clip.durationSeconds) || clip.durationSeconds < 1 || clip.durationSeconds > VIDEO_MAX_DURATION_SECONDS) {
      throw new Error("Invalid whitebox clip or camera track.");
    }
  } else if (!views.length) {
    throw new Error("Request at least one whitebox preview view.");
  }
  if (builtinModelIds && (!Array.isArray(builtinModelIds) || builtinModelIds.length > stage.objects.length ||
      !builtinModelIds.every((id) => typeof id === "string" && /^[a-z0-9-]{1,100}$/.test(id)))) {
    throw new Error("Invalid whitebox catalog models.");
  }
}

function isRenderResult(value: unknown, request: PrevisRenderRequest): value is PrevisRenderResult {
  const result = value as Partial<PrevisRenderResult> | null;
  const images = result?.images;
  if (!Array.isArray(images) || images.length !== request.views.length) return false;
  if (request.clip) return isPrevisRenderClip(result?.clip);
  return result?.clip === undefined &&
    images.every((image) => typeof image === "string" && image.startsWith("/9j/")) &&
    images.reduce((total, image) => total + image.length, 0) <= PREVIS_RENDER_MAX_IMAGE_CHARS;
}
