import { app, BrowserWindow, nativeTheme, screen } from "electron";
import { openInBrowser } from "./open-in-browser.js";
import { installZoomShortcuts } from "./application-menu.js";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { DaemonRuntime } from "./daemon-process.js";
import { pluginFrameNavigationAllowed } from "../shared/plugin-ui-protocol.js";
import { embedNavigationAllowed, embedOrigin } from "../shared/library-embeds.js";

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(moduleDirectory, "../..");

interface CreateWindowOptions {
  runtime: DaemonRuntime;
  preloadPath: string;
  rendererUrl?: string;
  rendererFile?: string;
  rendererHash?: string;
  sidebarVibrancy?: boolean;
  /** Draws the window's controls in the app on Windows, in place of a native title bar. */
  integratedWindowControls?: boolean;
  contentSize?: { width: number; height: number };
  aspectRatio?: number;
  /** Uses the system window controls. */
  nativeTitleBar?: boolean;
  minWidth?: number;
  minHeight?: number;
  /** Never shown or heard, and keeps rendering while hidden so it can be captured. */
  hidden?: boolean;
  /** Runs before the renderer loads, so the page can reach the window early. */
  beforeLoad?: (window: BrowserWindow) => void;
  /** Handles the first display of a visible window. */
  showWhenReady?: (window: BrowserWindow) => void;
}

function defaultWindowBounds(minWidth = 960, minHeight = 640) {
  const workArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width = Math.min(1200, Math.floor(workArea.width * 0.9));
  const height = Math.min(780, Math.floor(workArea.height * 0.88));
  return {
    width,
    height,
    minWidth: Math.min(minWidth, width),
    minHeight: Math.min(minHeight, height),
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
  };
}

export async function createDesktopWindow(options: CreateWindowOptions): Promise<BrowserWindow> {
  const rendererTarget = options.rendererUrl
    ? new URL(options.rendererUrl).href
    : options.rendererFile
      ? pathToFileURL(path.resolve(options.rendererFile)).href
      : undefined;
  if (!rendererTarget) throw new Error("A renderer URL or file is required");
  const loadTarget = options.rendererHash ? `${rendererTarget}${options.rendererHash}` : rendererTarget;

  const platformWindowOptions = process.platform === "darwin" && !options.nativeTitleBar
    ? {
        titleBarStyle: "hiddenInset" as const,
        ...(options.sidebarVibrancy ? {
          // The buttons' circles start 2px inside this box, so y: 13 centres
          // them on the 42px title bar's middle (21px), and x: 13 leaves the
          // same 15px to their left as above them.
          trafficLightPosition: { x: 13, y: 13 },
          backgroundColor: "#00000000",
          transparent: true,
          vibrancy: "sidebar" as const,
          visualEffectState: "active" as const,
        } : {}),
      }
    : process.platform === "win32" && options.integratedWindowControls
      ? { titleBarStyle: "hidden" as const }
    : {};
  const window = new BrowserWindow({
    icon: app.isPackaged ? path.join(process.resourcesPath, "brand", "icon.ico") : path.join(repositoryRoot, "build", "icon.ico"),
    title: "OhMyFilm",
    ...(options.contentSize ? {
      ...options.contentSize,
      minWidth: options.minWidth ?? 960,
      minHeight: options.minHeight ?? 640,
      useContentSize: true,
    } : defaultWindowBounds(options.minWidth, options.minHeight)),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#171717" : "#ffffff",
    show: false,
    ...platformWindowOptions,
    webPreferences: {
      preload: path.resolve(options.preloadPath),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Keep SSE, React effects, and MCP editor-control timers responsive while minimized/backgrounded.
      backgroundThrottling: false,
    },
  });
  if (options.aspectRatio) window.setAspectRatio(options.aspectRatio);
  // The preload asks for the daemon address and token instead of reading them
  // from its command line, which other processes of the same user can read.
  // Only the renderer page in this window receives them, not a frame embedded
  // in it or a page the window was redirected to. A window closing while its
  // page still asks is destroyed, and reading its webContents would throw.
  window.webContents.ipc.on("ohmygame:desktop-runtime", (event) => {
    const frame = event.senderFrame;
    event.returnValue = frame && !window.isDestroyed() && frame === window.webContents.mainFrame && isRendererPage(frame.url, rendererTarget)
      ? { url: options.runtime.url, token: options.runtime.token }
      : null;
  });

  window.webContents.setWindowOpenHandler((details) => {
    if (isExternalUrl(details.url)) void openInBrowser(details.url);
    return { action: "deny" };
  });
  installZoomShortcuts(window.webContents);
  window.webContents.on("will-navigate", (event, url) => {
    if (!isRendererPage(url, rendererTarget)) event.preventDefault();
  });
  // A page the Library embeds, such as a source's 3D viewer, stays on its own
  // site: going elsewhere inside the frame, by a link or a server redirect, is
  // refused, and its new-window links open in the browser as any page's do.
  // This keeps a named site from becoming another one inside the app; it does
  // not vet what that site shows, which the source's plugin chose. The frame
  // gets no preload or daemon token either way. The renderer names each origin
  // before loading it; only the window's own page may.
  const embedded = new Set<string>();
  // Where each frame's current navigation started, so a redirect is held to
  // the site it was meant for even on a frame's first load.
  const navigationStarts = new Map<number, string>();
  window.webContents.ipc.handle("ohmygame:library-embed", (event, url: unknown) => {
    const frame = event.senderFrame;
    const origin = typeof url === "string" ? embedOrigin(url) : undefined;
    if (!frame || frame !== window.webContents.mainFrame || !isRendererPage(frame.url, rendererTarget) || !origin)
      throw new Error("The Library can only embed an https page");
    embedded.add(origin);
  });
  window.webContents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame || !event.frame) return;
    if (!embedNavigationAllowed(event.frame.url, event.url, embedded)) event.preventDefault();
  });
  window.webContents.on("did-start-navigation", (event) => {
    if (event.isMainFrame || event.isSameDocument || !event.frame) return;
    navigationStarts.set(event.frame.frameTreeNodeId, event.url);
  });
  window.webContents.on("will-redirect", (event) => {
    if (event.isMainFrame || !event.frame) return;
    const start = navigationStarts.get(event.frame.frameTreeNodeId) ?? event.frame.url;
    if (!embedNavigationAllowed(event.frame.url, event.url, embedded) || !embedNavigationAllowed(start, event.url, embedded))
      event.preventDefault();
  });
  // A plugin page's frame stays within its own plugin's files.
  const pluginUiUrl = options.runtime.pluginUiUrl;
  if (pluginUiUrl)
    window.webContents.on("will-frame-navigate", (event) => {
      if (event.isMainFrame || !event.frame) return;
      if (!pluginFrameNavigationAllowed(event.frame.url, event.url, pluginUiUrl)) event.preventDefault();
    });
  // Keep hidden capture windows silent.
  if (options.hidden) window.webContents.setAudioMuted(true);
  else window.once("ready-to-show", () => {
    if (options.showWhenReady) options.showWhenReady(window);
    else window.show();
  });
  options.beforeLoad?.(window);

  await window.loadURL(loadTarget);

  return window;
}

function isRendererPage(value: string, rendererTarget: string): boolean {
  try {
    const url = new URL(value);
    url.hash = "";
    return url.href === rendererTarget;
  } catch {
    return false;
  }
}

/** A web page, or an email address the system's mail app opens. */
function isExternalUrl(value: string): boolean {
  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:" || protocol === "mailto:";
  } catch {
    return false;
  }
}

export async function waitForRenderer(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(500) });
      if (response.ok) return;
    } catch {
      // Vite may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Renderer did not become ready within ${timeoutMs}ms`);
}
