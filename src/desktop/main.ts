import { ElectronBrowserDriver } from "./browser-driver.js";
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { readFile, rmdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerSaveBlocker, session, shell, Tray } from "electron";
import { clipboardFilePaths, loadClipboardFiles } from "./file-clipboard.js";
import { installExternalMcpLauncher, markExternalMcpApp } from "./external-mcp-install.js";
import { DaemonSupervisor } from "./daemon-supervisor.js";
import { isOAuthAuthorizationUrl, OAuthCallbackFlow } from "./oauth.js";
import { setGlobalDispatcher } from "undici/index.js";
import { SYSTEM_PROXY_TARGET } from "../shared/network-settings.js";
import { createNetworkDispatcher } from "../daemon/proxy.js";
import { electronProxyConfig, prepareDesktopNetwork, proxyCredentials } from "./network.js";
import { loadEnvironmentFiles } from "../daemon/environment.js";
import { readUsageData, updateUsageData } from "./usage-data.cjs";
import { GpuCrashCounter, isGpuCrash, readGpuFallback, setGpuFallback } from "./gpu-fallback.js";
import { ignoreBrokenStdio } from "./stdio.js";
import { RotatingLogFile } from "./log-file.js";
import { createLogRedactor } from "../shared/log-redaction.js";
import { desktopDiagnosticsArchive } from "./diagnostics-export.js";
import { saveServiceDownload, serviceDownloadPath } from "./service-download.js";
import { recordConsole, recordUncaughtErrors, rendererConsoleLines, runtimeStateLine, updateFailureLine } from "./console-log.js";
import { MainLoopMonitor } from "./main-loop-monitor.js";
import { createDesktopWindow, waitForRenderer } from "./window.js";
import { applicationMenuTemplate, isApplicationMenuLabels, windowContextMenuTemplate } from "./application-menu.js";
import { openStartupWindow } from "./startup-window.js";
import { openInBrowser } from "./open-in-browser.js";
import { DesktopUpdatePreparationError, DesktopUpdater } from "./updater.js";
import { DesktopUpdateCheckScheduler } from "./update-check-scheduler.js";
import { BrowserViews } from "./browser-views.js";
import { isBrowserMenuLabels, isBrowserUrl, type BrowserViewLayout, type ProjectBrowser } from "../shared/browser.js";
import { BackgroundRunning } from "./background-running.js";
import { RendererCloseRequest } from "./renderer-close.js";
import { AgentNotifications, trayBadgeBitmap, waitingDotBitmap } from "./agent-notifications.js";
import { NotificationPermission } from "./notification-permission.js";
import type { AgentNoticesResponse } from "../shared/agent-notices.js";
import { parseAgentNotificationPreferences, parseAgentNotificationTarget, parseAgentResultRead, type AgentNotificationTarget } from "../shared/agent-notifications.js";
import { PROJECT_FILE_EDITORS, PROJECT_FILE_OPEN_MODES, type ProjectFileEditor, type ProjectFileOpenMode } from "../shared/contracts.js";
import { isAccountRuntimeId } from "../shared/agent-runtimes.js";
import { createDesktopPrevisRenderer } from "./previs-render.js";

ignoreBrokenStdio();

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(moduleDirectory, "../..");
const brandDirectory = app.isPackaged ? path.join(process.resourcesPath, "brand") : path.join(repositoryRoot, "build");
loadEnvironmentFiles(repositoryRoot, app.isPackaged ? "production" : "development");
const developmentRendererUrl = process.env.OHMYGAME_RENDERER_URL ?? "http://127.0.0.1:43120";
const useBuiltRenderer = app.isPackaged || process.argv.includes("--built-renderer");
let daemon: DaemonSupervisor | undefined;
const logDirectory = app.getPath("logs");
const redactLog = createLogRedactor();
const mainLog = new RotatingLogFile({ directory: logDirectory, name: "main", redact: redactLog });
const daemonLog = new RotatingLogFile({ directory: logDirectory, name: "daemon", redact: redactLog });
// On Windows, writing to an inherited console/pipe can block the main thread synchronously
// (e.g. Console QuickEdit selection or a full pipe). Always log asynchronously to disk instead.
const mirrorWindowsConsole = process.platform !== "win32" || process.env.OHMYGAME_DESKTOP_CONSOLE === "1";
recordConsole(mainLog, console, { mirrorToConsole: mirrorWindowsConsole });
recordUncaughtErrors(mainLog);
const mainLoopMonitor = new MainLoopMonitor({
  report: (line) => mainLog.line(line),
  trace: (line) => daemon?.recordDesktopWindowTrace(line),
});
mainLog.line(`OhMyFilm ${app.getVersion()} starting on ${process.platform} ${process.arch}`);
// Windows shows notifications only for the app ID of the installer's Start menu shortcut, the `appId` in electron-builder.yml.
if (process.platform === "win32") {
  app.setAppUserModelId("ai.ohmyfilm.desktop");
  const build = app.isPackaged ? "packaged" : useBuiltRenderer ? "source-built-renderer" : "source-dev-renderer";
  mainLog.line(`Desktop build: pid=${process.pid} electron=${process.versions.electron} mode=${build}`);
  void readFile(fileURLToPath(import.meta.url)).then((source) => {
    mainLog.line(`Desktop build: pid=${process.pid} mainSha256=${createHash("sha256").update(source).digest("hex")}`);
  }).catch(() => {});
}
let mainWindow: BrowserWindow | undefined;
let startupWindow: BrowserWindow | undefined;
let backgroundRunning: BackgroundRunning | undefined;
let backgroundTray: Tray | undefined;
/** The tray icon without a badge, restored once nothing waits or stays unread. */
let trayIcon: Electron.NativeImage | undefined;
let menuLabels: Record<string, string> = {};
let nextWindowTraceId = 0;

type WindowTrace = (phase: string, detail?: string) => void;
const ignoreWindowTrace: WindowTrace = () => {};

function beginWindowTrace(source: string): WindowTrace {
  if (process.platform !== "win32") return ignoreWindowTrace;
  const id = ++nextWindowTraceId;
  const started = performance.now();
  const trace: WindowTrace = (phase, detail) => {
    const line = `[window] id=${id} source=${source} phase=${phase} elapsedMs=${Math.round(performance.now() - started)}${detail ? ` ${detail}` : ""}`;
    mainLog.line(line);
    daemon?.recordDesktopWindowTrace(line);
  };
  trace("begin");
  return trace;
}

function windowStep<T>(trace: WindowTrace, step: string, operation: () => T): T {
  trace(`${step}:begin`);
  const started = performance.now();
  try {
    const result = operation();
    trace(`${step}:end`, `stepMs=${Math.round(performance.now() - started)}`);
    return result;
  } catch (cause) {
    trace(`${step}:error`, `stepMs=${Math.round(performance.now() - started)}`);
    throw cause;
  }
}

function finishWindowTrace(trace: WindowTrace, window: BrowserWindow): void {
  if (trace === ignoreWindowTrace) return;
  const state = windowStep(trace, "read-state", () => window.isDestroyed() ? "window=closed" :
    `window=${window.id} visible=${window.isVisible()} minimized=${window.isMinimized()} focused=${window.isFocused()}`);
  trace("end", state);
}

function presentWindow(window: BrowserWindow, trace: WindowTrace): void {
  const minimized = windowStep(trace, "is-minimized", () => window.isMinimized());
  trace("state-before", `window=${window.id} minimized=${minimized}`);
  if (minimized) windowStep(trace, "restore", () => window.restore());
  windowStep(trace, "show", () => window.show());
  windowStep(trace, "focus", () => window.focus());
  finishWindowTrace(trace, window);
}

function traceWindowEvent(window: BrowserWindow, event: string, operation: (trace: WindowTrace) => void): void {
  const trace = beginWindowTrace(`event-${event}`);
  operation(trace);
  finishWindowTrace(trace, window);
}

function refreshTrayMenu(): void {
  if (!backgroundTray || backgroundTray.isDestroyed()) return;
  backgroundTray.setContextMenu(Menu.buildFromTemplate([
    { label: menuLabels.openApp ?? "Open OhMyFilm", click: () => { void showMainWindow("tray-menu"); } },
    { label: menuLabels.quit ?? "Exit", click: () => app.quit() },
  ]));
}

async function createBackgroundTray(): Promise<Tray> {
  const icon = nativeImage.createFromPath(path.join(brandDirectory, "icon.png")).resize({ width: 16, height: 16 });
  if (icon.isEmpty()) throw new Error("Could not load the background tray icon");
  trayIcon = icon;
  badgedTrayIcon = undefined;
  const tray = new Tray(icon);
  try {
    tray.setToolTip("OhMyFilm");
    tray.on("click", () => { void showMainWindow("tray-click"); });
    backgroundTray = tray;
    refreshTrayMenu();
    // Notices may have arrived before the tray existed; carry their badge over.
    if (process.platform === "win32") updateBadges();
    return tray;
  } catch (cause) {
    tray.destroy();
    throw cause;
  }
}

async function showMainWindow(source: string): Promise<void> {
  const trace = beginWindowTrace(source);
  if (!daemon || !startupComplete || quitting) {
    trace("skipped", `reason=${quitting ? "quitting" : !daemon ? "no-daemon" : "startup-in-progress"}`);
    return;
  }
  try {
    if (!mainWindow || mainWindow.isDestroyed()) {
      trace("create:begin");
      await openMainWindow();
      trace("create:end");
    }
    if (mainWindow && !mainWindow.isDestroyed()) presentWindow(mainWindow, trace);
    else trace("skipped", "reason=no-window");
  } catch (cause) {
    trace("error");
    console.error(cause);
    dialog.showErrorBox("OhMyFilm could not open a window", cause instanceof Error ? cause.message : String(cause));
  }
}
function handle(channel: string, listener: Parameters<typeof ipcMain.handle>[1]): void {
  ipcMain.handle(channel, mainLoopMonitor.trackIpc(channel, listener));
}
const browserViews = new BrowserViews({
  onState: (state) => mainWindow?.webContents.send("ohmygame:browser-state", state),
  onCommand: (projectId, command) => mainWindow?.webContents.send("ohmygame:browser-command", projectId, command),
  openExternal: (url) => void shell.openExternal(url).catch(() => {}),
});
const agentBrowser = new ElectronBrowserDriver(browserViews, (projectId, options) => {
  const window = mainWindow;
  if (!window || window.isDestroyed()) return;
  if (options?.restoreWindow === false) {
    // Metadata queries (tabs/downloads) should attach the browser panel without un-minimizing the window.
    window.webContents.send("ohmygame:browser-command", projectId, "reveal");
    return;
  }
  const trace = beginWindowTrace("browser-reveal");
  if (windowStep(trace, "is-minimized", () => window.isMinimized())) {
    windowStep(trace, "restore", () => window.restore());
  }
  windowStep(trace, "show", () => window.show());
  windowStep(trace, "sync-browser", () => browserViews.synchronize());
  windowStep(trace, "notify-renderer", () => window.webContents.send("ohmygame:browser-command", projectId, "reveal"));
  finishWindowTrace(trace, window);
});
let quitting = false;
// Startup opens the main window itself; until then a macOS `activate` (sent when
// the app is relaunched, e.g. after an update) finds the service still starting.
let startupComplete = false;
let quitPending = false;
let restartPending = false;
let rendererClose: RendererCloseRequest | undefined;
let shutdown: Promise<void> | undefined;
let updater: DesktopUpdater | undefined;
/** Set when the GPU process kept crashing; software rendering takes its place on the next launch. */
const gpuFallbackFile = path.join(app.getPath("userData"), "gpu-fallback.json");
const gpuCrashes = new GpuCrashCounter(gpuFallbackFile);
if (gpuCrashes.startedWithFallback) app.disableHardwareAcceleration();
let gpuRestartPending = false;
app.on("child-process-gone", (_event, details) => {
  if (!isGpuCrash(details) || gpuRestartPending) return;
  mainLog.line(`GPU process gone: ${details.reason}${details.exitCode !== undefined ? ` (exit ${details.exitCode})` : ""}`);
  try {
    if (!gpuCrashes.recordGpuCrash()) return;
  } catch (cause) {
    // The fallback flag could not be saved; relaunching would only repeat the crashes.
    mainLog.line(`Could not save the software-rendering fallback: ${cause instanceof Error ? cause.message : String(cause)}`);
    return;
  }
  mainLog.line("The GPU process kept crashing; restarting with software rendering.");
  gpuRestartPending = true;
  // The crashes happen within seconds of launch, likely before the daemon is
  // ready, so the relaunch is asked for here instead of the shutdown path.
  app.relaunch();
  app.quit();
});
let updateChecks: DesktopUpdateCheckScheduler | undefined;
const oauth = new OAuthCallbackFlow(() => mainWindow?.webContents.send("ohmygame:auth-callback"));
/** The conversation a clicked notification opens, kept until the main window takes it. */
let notificationTarget: AgentNotificationTarget | undefined;
const notificationPermission = new NotificationPermission({
  platform: process.platform,
  packaged: app.isPackaged,
  openExternal: (url) => shell.openExternal(url),
  log: (message) => console.warn(message),
});
const agentNotifications = new AgentNotifications({
  notices: async (after) => {
    if (!daemon) return undefined;
    const { url, token } = daemon.runtime;
    const response = await fetch(`${url}/agent-notices?after=${after}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    });
    return response.ok ? await response.json() as AgentNoticesResponse : undefined;
  },
  focused: () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()),
  permission: () => notificationPermission.status(),
  show: (options, onClick) => {
    if (!Notification.isSupported()) return undefined;
    const notification = new Notification(options);
    notification.on("click", onClick);
    // macOS refuses notifications from an unsigned app, such as Electron in development.
    notification.on("failed", (_event, error) => console.warn(`Could not show a notification: ${error}`));
    // Accepted is not shown: the system still drops it when its settings allow no banners.
    notification.on("show", () => console.log("Notification accepted by the system"));
    notification.show();
    return notification;
  },
  showWaiting: (count, description) => {
    waiting = { count, description };
    updateBadges();
  },
  showUnread: (count, description) => {
    unread = { count, description };
    updateBadges();
  },
  requestAttention: () => {
    if (process.platform === "darwin") app.dock?.bounce("informational");
    else if (mainWindow && !mainWindow.isDestroyed()) {
      const window = mainWindow;
      const trace = beginWindowTrace("notification-attention");
      windowStep(trace, "flash-frame", () => window.flashFrame(true));
      trace("end");
    }
  },
  log: (message) => console.log(message),
  open: (target) => {
    notificationTarget = target;
    const window = mainWindow;
    if (!window || window.isDestroyed()) {
      // The new window takes the target once its page has loaded.
      void showMainWindow("notification-click");
      return;
    }
    const trace = beginWindowTrace("notification-click");
    windowStep(trace, "notify-renderer", () => window.webContents.send("ohmygame:notification-target"));
    presentWindow(window, trace);
  },
});

/** What waits for the user and what finished unread, kept so badges stay in step on every surface. */
let waiting = { count: 0, description: "" };
let unread = { count: 0, description: "" };
let waitingOverlay: Electron.NativeImage | undefined;
let badgedTrayIcon: Electron.NativeImage | undefined;

function badgeCount(): number {
  return waiting.count + unread.count;
}

function badgeDescription(): string {
  return [waiting, unread].filter((part) => part.count).map((part) => `${part.description} (${part.count})`).join(" · ");
}

/** Publishes the waiting and unread counts to whichever surfaces this platform has. */
function updateBadges(): void {
  if (process.platform !== "win32") {
    app.setBadgeCount(badgeCount());
    return;
  }
  // Windows taskbar buttons carry no count, and the overlay vanishes once the window hides to the tray.
  showWaitingOverlay();
  if (!backgroundTray || backgroundTray.isDestroyed() || !trayIcon) return;
  if (!badgeCount()) {
    backgroundTray.setImage(trayIcon);
    backgroundTray.setToolTip("OhMyFilm");
    return;
  }
  if (!badgedTrayIcon) {
    const size = trayIcon.getSize();
    badgedTrayIcon = nativeImage.createFromBitmap(trayBadgeBitmap(trayIcon.toBitmap(), size), size);
  }
  backgroundTray.setImage(badgedTrayIcon);
  backgroundTray.setToolTip(`OhMyFilm (${badgeDescription()})`);
}

/** Windows has no count on taskbar buttons, so a dot on the main window's button marks that something waits. */
function showWaitingOverlay(): void {
  const window = mainWindow;
  if (!window || window.isDestroyed()) return;
  const icon = waitingOverlay ??= nativeImage.createFromBitmap(waitingDotBitmap(), { width: 16, height: 16 });
  const count = badgeCount();
  const trace = beginWindowTrace("taskbar-overlay");
  windowStep(trace, "set-overlay", () => window.setOverlayIcon(count ? icon : null, count ? badgeDescription() : ""));
  trace("end");
}

/** Removes the record that tells `ohmygame-mcp` the app is already running. */
let clearExternalMcpApp: (() => Promise<void>) | undefined;

async function stopServices(): Promise<void> {
  mainLoopMonitor.setPhase("quitting");
  mainLoopMonitor.stop();
  closeStartupWindow();
  updateChecks?.stop();
  agentNotifications.stop();
  agentBrowser.close();
  browserViews.dispose();
  await Promise.all([daemon?.stop(), oauth.cancel()]);
  await clearExternalMcpApp?.().catch(() => undefined);
  await Promise.all([daemonLog.close(), mainLog.close()]);
}

/** The editor owns its save dialog. Leave it running until the person closes it. */
async function editorShutdownRefusal(): Promise<string | undefined> {
  let editor: string | undefined;
  try {
    editor = await daemon?.prepareEditorShutdown();
  } catch (cause) {
    // A hung service must still be recoverable, including through Restart in Safe Mode.
    const answer = await dialog.showMessageBox({
      type: "warning",
      message: menuLabels.editorCheckFailed ?? "The background service did not respond. Stopping it may discard unsaved editor changes.",
      buttons: [menuLabels.cancel ?? "Cancel", menuLabels.stopService ?? "Stop service"],
      defaultId: 0, cancelId: 0,
    });
    if (answer.response !== 0) return;
    return cause instanceof Error ? cause.message : String(cause);
  }
  if (editor) {
    const message = menuLabels.closeNativeEditor ?? "Save your changes in the editor and close it, then try again.";
    await dialog.showMessageBox({ type: "info", message, detail: editor });
    return message;
  }
}

function prepareShutdown(forUpdate = false): Promise<void> {
  shutdown ??= (async () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        await rendererClose?.request();
      } catch (cause) {
        if (forUpdate) throw new DesktopUpdatePreparationError("save", cause instanceof Error ? cause.message : String(cause));
        throw cause;
      }
    }
    try {
      const refusal = await editorShutdownRefusal();
      if (refusal !== undefined) throw new Error(refusal);
    } catch (cause) {
      // Saving succeeded, but the quit was declined. Restore editing in the window.
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("ohmygame:cancel-close", undefined);
      if (forUpdate) throw new DesktopUpdatePreparationError("save", cause instanceof Error ? cause.message : String(cause));
      throw cause;
    }
    quitting = true;
    try {
      await stopServices();
    } catch (cause) {
      console.error("Could not stop desktop services", cause);
      if (forUpdate) {
        quitting = false;
        throw new DesktopUpdatePreparationError("shutdown", cause instanceof Error ? cause.message : String(cause));
      }
    }
  })().catch((cause) => { shutdown = undefined; throw cause; });
  return shutdown;
}

ipcMain.on("ohmygame:ready-to-close", (event, id: unknown, error: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || typeof id !== "number" ||
      (error !== undefined && typeof error !== "string")) return;
  rendererClose?.complete(id, error);
});

async function openProjectFile(filePath: string, mode: ProjectFileOpenMode): Promise<void> {
  if (mode === "reveal") {
    shell.showItemInFolder(filePath);
    return;
  }
  if (mode === "default") {
    const error = await shell.openPath(filePath);
    if (error) throw new Error(error);
    return;
  }
  if (process.platform === "darwin") {
    const application = mode === "vscode" ? "Visual Studio Code" : mode === "zed" ? "Zed" : "TextEdit";
    await executeFile("/usr/bin/open", ["-a", application, filePath]);
    return;
  }
  if (mode === "text-editor") {
    if (process.platform !== "win32") throw new Error("A system text editor is not available on this platform");
    await executeFile("notepad.exe", [filePath]);
    return;
  }
  const target = new URL(`${mode}://file`);
  target.pathname = filePath.replaceAll("\\", "/");
  await shell.openExternal(target.toString());
}

function executeFile(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(command, args, (error) => error ? reject(error) : resolve());
  });
}

handle("ohmygame:open-auth-url", async (_event, url: unknown) => {
  if (typeof url !== "string" || !isOAuthAuthorizationUrl(url)) throw new Error("Invalid OAuth authorization URL");
  await shell.openExternal(url);
});
handle("ohmygame:take-auth-callback", () => oauth.takeCallback());
handle("ohmygame:auth-callback-url", () => oauth.callbackUrl());
handle("ohmygame:cancel-auth", () => oauth.cancel());
handle("ohmygame:clipboard-files", async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid clipboard source");
  const paths = await clipboardFilePaths(clipboard);
  const files = await loadClipboardFiles(paths);
  if (paths.length && !files.length) throw new Error("The copied folder does not contain any files.");
  return files;
});
handle("ohmygame:paste-native", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid clipboard source");
  event.sender.paste();
});
handle("ohmygame:set-appearance", (event, appearance: unknown) => {
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  if (!senderWindow || senderWindow.isDestroyed()) throw new Error("Invalid appearance source");
  if (appearance !== "system" && appearance !== "light" && appearance !== "dark") {
    throw new Error("Invalid appearance");
  }
  nativeTheme.themeSource = appearance;
});
if (process.platform === "win32") {
  handle("ohmygame:window-control", (event, action: unknown) => {
    const window = mainWindow;
    if (!window || window.isDestroyed() || event.sender !== window.webContents) {
      throw new Error("Invalid window control source");
    }
    if (action !== "minimize" && action !== "toggle-maximize" && action !== "close") throw new Error("Invalid window control");
    const trace = beginWindowTrace("ipc-window-control");
    windowStep(trace, action, () => {
      if (action === "minimize") window.minimize();
      else if (action === "close") window.close();
      else if (window.isMaximized()) window.unmaximize();
      else window.maximize();
    });
    finishWindowTrace(trace, window);
  });
  handle("ohmygame:window-state", (event) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      throw new Error("Invalid window state source");
    }
    return { maximized: mainWindow.isMaximized() };
  });
}
handle("ohmygame:set-application-menu-labels", (event, labels: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || !isApplicationMenuLabels(labels)) {
    throw new Error("Invalid application menu labels");
  }
  menuLabels = labels;
  Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenuTemplate(labels, process.platform)));
  refreshTrayMenu();
});
handle("ohmygame:browse-plugin-directory", async (event, pluginId: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid browse source");
  if (!validPluginId(pluginId) || !daemon) throw new Error("Invalid plugin");
  const response = await fetch(`${daemon.runtime.url}/plugins/${encodeURIComponent(pluginId)}/directory`, {
    headers: { authorization: `Bearer ${daemon.runtime.token}` },
  });
  if (!response.ok) throw new Error("Plugin directory is not available");
  const result = await response.json() as { path?: unknown };
  if (typeof result.path !== "string" || !path.isAbsolute(result.path)) throw new Error("Invalid plugin directory");
  const error = await shell.openPath(result.path);
  if (error) throw new Error(error);
});
handle("ohmygame:browse-account-directory", async (event, runtime: unknown, profileId: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid browse source");
  if (!isAccountRuntimeId(runtime) || !validRouteId(profileId) || !daemon) throw new Error("Invalid account");
  const response = await fetch(`${daemon.runtime.url}/agent-runtimes/${runtime}/profiles/${encodeURIComponent(profileId)}/directory`, {
    headers: { authorization: `Bearer ${daemon.runtime.token}` },
  });
  if (!response.ok) throw new Error("Account directory is not available");
  const result = await response.json() as { path?: unknown };
  if (typeof result.path !== "string" || !path.isAbsolute(result.path)) throw new Error("Invalid account directory");
  const error = await shell.openPath(result.path);
  if (error) throw new Error(error);
});
// The code editors that can open a project's files here: the ones that took
// their link scheme, which is how they install on every platform.
handle("ohmygame:installed-editors", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid editor source");
  return (Object.keys(PROJECT_FILE_EDITORS) as ProjectFileEditor[])
    .filter((editor) => app.getApplicationNameForProtocol(`${editor}://`) !== "");
});
handle("ohmygame:open-project-file", async (event, projectId: unknown, filePath: unknown, mode: unknown = "default") => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid file open source");
  if (!validRouteId(projectId) || typeof filePath !== "string" || !filePath || filePath.length > 1_000 ||
    typeof mode !== "string" || !PROJECT_FILE_OPEN_MODES.includes(mode as ProjectFileOpenMode) || !daemon) {
    throw new Error("Invalid project file");
  }
  const response = await fetch(`${daemon.runtime.url}/projects/${encodeURIComponent(projectId)}/files/location?path=${encodeURIComponent(filePath)}`, {
    headers: { authorization: `Bearer ${daemon.runtime.token}` },
  });
  if (!response.ok) throw new Error("Project file is not available");
  const result = await response.json() as { path?: unknown };
  if (typeof result.path !== "string" || !path.isAbsolute(result.path)) throw new Error("Invalid project file path");
  await openProjectFile(result.path, mode as ProjectFileOpenMode);
});
handle("ohmygame:reveal-plugin-skill", async (event, pluginId: unknown, skillId: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid browse source");
  if (!validPluginId(pluginId) || typeof skillId !== "string" || !skillId || skillId.length > 1_000 || !daemon) {
    throw new Error("Invalid Plugin Skill");
  }
  const response = await fetch(`${daemon.runtime.url}/plugins/${encodeURIComponent(pluginId)}/skill-file?id=${encodeURIComponent(skillId)}`, {
    headers: { authorization: `Bearer ${daemon.runtime.token}` },
  });
  if (!response.ok) throw new Error("Plugin Skill is not available");
  const result = await response.json() as { path?: unknown };
  if (typeof result.path !== "string" || !path.isAbsolute(result.path)) throw new Error("Invalid Plugin Skill path");
  shell.showItemInFolder(result.path);
});
// Removes a project from the studio. The daemon moves the files of a project in
// its own storage aside and says where; they go to the Trash from there, so
// removing never deletes what the person made.
handle("ohmygame:remove-project", async (event, projectId: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid project source");
  if (!validRouteId(projectId) || !daemon) throw new Error("Invalid project");
  const response = await fetch(`${daemon.runtime.url}/projects/${encodeURIComponent(projectId)}?keep=1`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${daemon.runtime.token}` },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => undefined) as { error?: unknown; message?: unknown; editor?: string } | undefined;
    if (response.status === 409 && body?.editor && menuLabels.closeNativeEditor)
      throw new Error(`${body.editor} — ${menuLabels.closeNativeEditor}`);
    const reason = typeof body?.message === "string" && body.message
      ? body.message
      : typeof body?.error === "string" && body.error
        ? body.error
        : "The project could not be removed";
    throw new Error(reason);
  }
  const result = await response.json() as { movedTo?: unknown };
  if (result.movedTo === undefined) return;
  if (typeof result.movedTo !== "string" || !path.isAbsolute(result.movedTo)) throw new Error("Invalid removed project folder");
  try {
    await shell.trashItem(result.movedTo);
  } catch {
    throw new Error(`The project was removed, but its files could not be moved to the Trash. They are in ${result.movedTo}`);
  }
  await rmdir(path.dirname(result.movedTo)).catch(() => {});
});
handle("ohmygame:read-usage-data", () => readUsageData());
handle("ohmygame:update-usage-data", (event, enabled: unknown, initialize: unknown) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents ||
      event.senderFrame !== mainWindow.webContents.mainFrame ||
      typeof enabled !== "boolean" || typeof initialize !== "boolean") {
    throw new Error("Invalid usage data request");
  }
  return updateUsageData(enabled, initialize);
});
handle("ohmygame:open-logs-directory", async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid logs folder source");
  mkdirSync(logDirectory, { recursive: true, mode: 0o700 });
  const error = await shell.openPath(logDirectory);
  if (error) throw new Error(error);
});
handle("ohmygame:export-diagnostics", async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid diagnostics source");
  return desktopDiagnosticsArchive({ logDirectory, logs: [mainLog, daemonLog], service: () => daemon?.state(), redact: redactLog });
});
// A project file or web build goes from the service straight to disk; the window never holds it.
handle("ohmygame:save-service-download", async (event, route: unknown, version: unknown, fileName: unknown) => {
  const window = mainWindow;
  const servicePath = serviceDownloadPath(route);
  if (!window || event.sender !== window.webContents || !servicePath || typeof fileName !== "string" ||
      (version !== undefined && typeof version !== "string")) throw new Error("Invalid download request");
  return saveServiceDownload({
    runtime: daemon?.state().runtime,
    path: servicePath,
    version,
    fileName,
    chooseFile: async (name) => {
      const result = await dialog.showSaveDialog(window, { defaultPath: path.join(app.getPath("downloads"), name) });
      return result.canceled ? undefined : result.filePath;
    },
  });
});
handle("ohmygame:select-plugin-directory", async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid directory selection source");
  const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory"] });
  return result.canceled ? undefined : result.filePaths[0];
});
handle("ohmygame:select-project-directory", async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid directory selection source");
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Select project workspace",
    buttonLabel: "Use this folder",
    properties: ["openDirectory", "createDirectory"],
  });
  return result.canceled ? undefined : result.filePaths[0];
});
handle("ohmygame:capture-page", async (event, rectangle: unknown) => {
  const window = mainWindow && event.sender === mainWindow.webContents ? mainWindow : undefined;
  if (!window) throw new Error("Invalid capture source");
  const bounds = captureBounds(rectangle, window.getContentBounds());
  return window.webContents.capturePage(bounds).then((image) => image.toPNG());
});
handle("ohmygame:clear-browser-data", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame)
    throw new Error("Invalid browser data source");
  return browserViews.clearData();
});
handle("ohmygame:attach-browser", (event, projectId: unknown, attachment: unknown, layout: unknown, saved: unknown, labels: unknown) => {
  requireBrowserSource(event.sender, projectId);
  if (!validRouteId(attachment) || !isBrowserMenuLabels(labels)) throw new Error("Invalid browser attachment");
  return browserViews.attach(projectId, attachment, mainWindow!, requireBrowserLayout(layout), requireSavedBrowser(saved), labels);
});
handle("ohmygame:layout-browser", (event, projectId: unknown, attachment: unknown, layout: unknown) => {
  requireBrowserSource(event.sender, projectId);
  if (!validRouteId(attachment)) throw new Error("Invalid browser attachment");
  browserViews.layout(projectId, attachment, requireBrowserLayout(layout));
});
handle("ohmygame:browser-ready", (event, projectId: unknown, attachment: unknown) => {
  requireBrowserSource(event.sender, projectId);
  if (!validRouteId(attachment)) throw new Error("Invalid browser attachment");
  browserViews.ready(projectId, attachment);
});
handle("ohmygame:detach-browser", (event, projectId: unknown, attachment: unknown) => {
  requireBrowserSource(event.sender, projectId);
  if (!validRouteId(attachment)) throw new Error("Invalid browser attachment");
  browserViews.detach(projectId, attachment);
});
handle("ohmygame:capture-browser", (event, projectId: unknown) => {
  requireBrowserSource(event.sender, projectId);
  return browserViews.capture(projectId);
});
handle("ohmygame:browser-open", (event, projectId: unknown, url: unknown) => {
  requireBrowserSource(event.sender, projectId);
  if (url !== undefined && typeof url !== "string") throw new Error("Invalid browser address");
  return browserViews.open(projectId, url);
});
handle("ohmygame:browser-tab", (event, projectId: unknown, tabId: unknown, action: unknown, value: unknown) => {
  requireBrowserSource(event.sender, projectId);
  if (!validRouteId(tabId)) throw new Error("Invalid browser tab");
  if (action === "navigate") {
    if (typeof value !== "string") throw new Error("Invalid browser address");
    return browserViews.navigate(projectId, tabId, value);
  }
  if (action === "select") return browserViews.select(projectId, tabId);
  if (action === "close") return browserViews.close(projectId, tabId);
  if (action === "back") return browserViews.back(projectId, tabId);
  if (action === "forward") return browserViews.forward(projectId, tabId);
  if (action === "reload") return browserViews.reload(projectId, tabId, value === true);
  throw new Error("Invalid browser action");
});
handle("ohmygame:runtime-state", (event) => {
  if (!BrowserWindow.fromWebContents(event.sender) || !daemon) throw new Error("Invalid background service source");
  return daemon.state();
});
handle("ohmygame:restart-runtime", async (event, options: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || !daemon || quitting) throw new Error("Invalid background service source");
  if ((await editorShutdownRefusal()) !== undefined) return daemon.state();
  return daemon.restart({ safeMode: (options as { safeMode?: unknown } | undefined)?.safeMode === true });
});

function requireBrowserSource(sender: Electron.WebContents, projectId: unknown): asserts projectId is string {
  if (!mainWindow || sender !== mainWindow.webContents || !validRouteId(projectId) || !daemon) {
    throw new Error("Invalid project browser source");
  }
}

/** A project's saved tabs, from the panel; only their addresses and titles are used. */
function requireSavedBrowser(value: unknown): ProjectBrowser {
  const saved = value as Partial<ProjectBrowser> | null;
  if (!saved || !Array.isArray(saved.tabs) || saved.tabs.length > 100) throw new Error("Invalid browser tabs");
  const tabs = saved.tabs.flatMap((tab) => tab && validRouteId(tab.id) && typeof tab.url === "string" && typeof tab.title === "string" && (!tab.url || isBrowserUrl(tab.url))
    ? [{ id: tab.id, url: tab.url, title: tab.title.slice(0, 500) }] : []);
  return { tabs, ...(typeof saved.active === "string" ? { active: saved.active } : {}), visits: [] };
}

function requireBrowserLayout(value: unknown): BrowserViewLayout {
  const layout = value as Partial<BrowserViewLayout> | null;
  const bounds = layout?.bounds;
  if (!bounds || typeof layout.visible !== "boolean" ||
      ![bounds.x, bounds.y, bounds.width, bounds.height].every((entry) => Number.isFinite(entry) && entry >= 0 && entry <= 32_768)) {
    throw new Error("Invalid browser bounds");
  }
  return layout as BrowserViewLayout;
}

handle("ohmygame:notification-preferences", (event, value: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid notification source");
  const preferences = parseAgentNotificationPreferences(value);
  if (!preferences) throw new Error("Invalid notification preferences");
  agentNotifications.setPreferences(preferences);
});
handle("ohmygame:notification-view", (event, value: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid notification source");
  const view = parseAgentNotificationTarget(value);
  if (view === undefined) throw new Error("Invalid conversation");
  agentNotifications.setView(view);
});
handle("ohmygame:notification-result-read", (event, value: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
    throw new Error("Invalid notification source");
  }
  const result = parseAgentResultRead(value);
  if (!result) throw new Error("Invalid result cursor");
  agentNotifications.markResultRead(result);
});
handle("ohmygame:take-notification-target", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid notification source");
  const target = notificationTarget;
  notificationTarget = undefined;
  return target;
});
handle("ohmygame:notification-permission", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid notification source");
  return notificationPermission.status();
});
handle("ohmygame:request-notification-permission", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid notification source");
  return notificationPermission.request();
});
handle("ohmygame:notification-prompt-sent", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid notification source");
  return notificationPermission.requestOncePerLaunch();
});
handle("ohmygame:open-notification-settings", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid notification source");
  return notificationPermission.openSettings();
});
handle("ohmygame:update-state", () => updater?.state() ?? null);
handle("ohmygame:check-for-update", () => (updateChecks ? updateChecks.manual() : updater?.check()));
handle("ohmygame:download-update", () => updater?.download());
handle("ohmygame:install-update", () => updater?.install());
// Settings → General: the main window says when an agent is working and the person wants no sleep.
let keepAwakeBlocker: number | undefined;
function setKeepAwake(enabled: boolean): void {
  if (enabled && keepAwakeBlocker === undefined) keepAwakeBlocker = powerSaveBlocker.start("prevent-app-suspension");
  else if (!enabled && keepAwakeBlocker !== undefined) {
    powerSaveBlocker.stop(keepAwakeBlocker);
    keepAwakeBlocker = undefined;
  }
}
handle("ohmygame:set-keep-awake", (event, enabled: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid keep-awake source");
  setKeepAwake(enabled === true);
});
handle("ohmygame:focus-window", (event) => {
  const window = mainWindow;
  if (!window || window.isDestroyed() || event.sender !== window.webContents) throw new Error("Invalid focus source");
  presentWindow(window, beginWindowTrace("ipc-focus-window"));
});
handle("ohmygame:window-visibility", (event) => {
  const window = mainWindow;
  if (!window || window.isDestroyed() || event.sender !== window.webContents) throw new Error("Invalid window visibility source");
  return {
    visible: window.isVisible(),
    minimized: window.isMinimized(),
    focused: window.isFocused(),
  };
});
handle("ohmygame:restore-window", (event, options?: unknown) => {
  const window = mainWindow;
  if (!window || window.isDestroyed() || event.sender !== window.webContents) throw new Error("Invalid window restore source");
  const focus = !(options && typeof options === "object" && (options as { focus?: unknown }).focus === false);
  const trace = beginWindowTrace("ipc-restore-window");
  const minimized = windowStep(trace, "is-minimized", () => window.isMinimized());
  if (minimized) windowStep(trace, "restore", () => window.restore());
  if (focus) {
    windowStep(trace, "show", () => window.show());
    windowStep(trace, "focus", () => window.focus());
  } else {
    windowStep(trace, "show-inactive", () => window.showInactive());
  }
  windowStep(trace, "sync-browser", () => browserViews.synchronize());
  finishWindowTrace(trace, window);
  return {
    visible: window.isVisible(),
    minimized: window.isMinimized(),
    focused: window.isFocused(),
  };
});
handle("ohmygame:minimize-window", (event) => {
  const window = mainWindow;
  if (!window || window.isDestroyed() || event.sender !== window.webContents) throw new Error("Invalid window minimize source");
  const trace = beginWindowTrace("ipc-minimize-window");
  if (!windowStep(trace, "is-minimized", () => window.isMinimized())) {
    windowStep(trace, "minimize", () => window.minimize());
  }
  windowStep(trace, "sync-browser", () => browserViews.synchronize());
  finishWindowTrace(trace, window);
  return {
    visible: window.isVisible(),
    minimized: window.isMinimized(),
    focused: window.isFocused(),
  };
});
handle("ohmygame:set-automatic-updates", (event, enabled: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid update source");
  if (typeof enabled !== "boolean") throw new Error("Invalid automatic update setting");
  updater?.setAutomatic(enabled);
});
handle("ohmygame:restart-app", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid restart source");
  if (quitting) return;
  restartPending = true;
  app.quit();
});

handle("ohmygame:background-running", async (event, enabled?: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame)
    throw new Error("Invalid background-running source");
  if (process.platform !== "darwin" && process.platform !== "win32") throw new Error("Background running is unavailable on this platform");
  if (!backgroundRunning) throw new Error("Background running is not ready");
  if (enabled === undefined) return backgroundRunning.read();
  if (typeof enabled !== "boolean") throw new Error("Invalid background-running setting");
  const value = await backgroundRunning.set(enabled);
  // A setting change that finishes after Close must not leave an unreachable hidden window.
  if (!value && mainWindow && !mainWindow.isVisible()) await showMainWindow("background-setting");
  return value;
});

// Settings → General: the GPU falls back to software rendering after repeated crashes.
handle("ohmygame:gpu-fallback", (event, disabled: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid GPU fallback source");
  if (disabled === undefined) return { disabled: readGpuFallback(gpuFallbackFile) };
  if (typeof disabled !== "boolean") throw new Error("Invalid GPU fallback setting");
  setGpuFallback(gpuFallbackFile, disabled);
  return { disabled: readGpuFallback(gpuFallbackFile) };
});

// Keep each platform's default when the opt-in is off. Explicit Quit always shuts down.
app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && !backgroundRunning?.enabled) app.quit();
});
app.on("activate", () => { void showMainWindow("activate"); });
app.on("second-instance", () => { void showMainWindow("second-instance"); });
app.on("will-quit", () => backgroundRunning?.dispose());
app.on("before-quit", (event) => {
  if (quitting || !daemon) return;
  event.preventDefault();
  if (quitPending) return;
  quitPending = true;
  void prepareShutdown().then(() => {
    if (restartPending) app.relaunch();
    app.quit();
  }).catch(() => { quitPending = false; restartPending = false; void showMainWindow("quit-cancelled"); });
});

const startupTrace = beginWindowTrace("startup");
try {
  await app.whenReady();
  startupWindow = windowStep(startupTrace, "show-splash", () => openStartupWindow(brandDirectory));
  // English until the main window's renderer sends the app's language.
  Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenuTemplate({}, process.platform)));
  nativeTheme.themeSource = "system";
  const rendererOrigin = useBuiltRenderer ? "null" : new URL(developmentRendererUrl).origin;
  const dataDirectory = process.env.OHMYGAME_DATA_DIR ?? path.join(app.getPath("userData"), "data");
  if (process.platform === "darwin" || process.platform === "win32") {
    backgroundRunning = new BackgroundRunning(
      path.join(dataDirectory, "background-running.json"),
      process.platform === "win32" ? createBackgroundTray : undefined,
    );
    await backgroundRunning.initialize().catch((cause) => console.warn("Background running is unavailable", cause));
  }
  const systemProxySession = session.fromPartition("ohmygame-system-proxy", { cache: false });
  await systemProxySession.setProxy({ mode: "system" });
  const network = await prepareDesktopNetwork({
    dataDirectory,
    environment: app.isPackaged ? packagedEnvironment() : { ...process.env },
    resolveProxy: (url) => systemProxySession.resolveProxy(url),
  });
  // Main uses the same local bypasses; preserve the original environment for daemon policy resolution.
  setGlobalDispatcher(createNetworkDispatcher(network.active));
  let activeNetwork = network.active;
  let proxyConfig = electronProxyConfig(activeNetwork);
  const updaterSession = session.fromPartition("electron-updater", { cache: false });
  const startupSessions = [session.defaultSession, updaterSession];
  const refreshUpdaterProxy = async (): Promise<void> => {
    await systemProxySession.forceReloadProxyConfig();
    const refreshed = await prepareDesktopNetwork({
      dataDirectory,
      environment: app.isPackaged ? packagedEnvironment() : { ...process.env },
      resolveProxy: (url) => systemProxySession.resolveProxy(url),
    });
    const refreshedProxyConfig = electronProxyConfig(refreshed.active);
    await updaterSession.setProxy(refreshedProxyConfig);
    activeNetwork = refreshed.active;
    proxyConfig = refreshedProxyConfig;
  };
  app.on("login", (event, _contents, _request, authInfo, callback) => {
    if (!authInfo.isProxy) return;
    const credentials = proxyCredentials(activeNetwork, authInfo.host, authInfo.port);
    if (!credentials) return;
    event.preventDefault();
    callback(credentials.username, credentials.password);
  });
  app.on("session-created", (createdSession) => {
    void createdSession.setProxy(proxyConfig).catch((error) => console.warn("Could not configure session proxy", error));
  });
  await Promise.all(startupSessions.map((startupSession) => startupSession.setProxy(proxyConfig)));
  // A missing launcher only leaves external agents unable to connect; the app still starts.
  const externalMcpLauncher = await installExternalMcpLauncher({
    binDirectory: path.join(app.getPath("userData"), "bin"),
    executable: process.execPath,
    entry: path.join(moduleDirectory, "external-mcp-main.js"),
    dataDirectory,
    ...(app.isPackaged ? {} : { appPath: repositoryRoot }),
  }).catch((error) => { console.warn("Could not install the OhMyFilm MCP launcher", error); return undefined; });
  clearExternalMcpApp = await markExternalMcpApp(dataDirectory).catch(() => undefined);
  const renderPrevis = createDesktopPrevisRenderer({
    pageUrl: useBuiltRenderer
      ? pathToFileURL(path.join(moduleDirectory, "../renderer/film-stage-render.html")).href
      : new URL("film-stage-render.html", developmentRendererUrl).href,
    preloadPath: path.join(moduleDirectory, "previs-render-preload.cjs"),
    runtime: () => {
      if (!daemon) throw new Error("The background service is unavailable.");
      return daemon.runtime;
    },
  });
  daemon = new DaemonSupervisor({
    // `--safe-mode` starts with no plugins running, for a plugin that breaks the app.
    safeMode: process.argv.includes("--safe-mode"),
    daemonEntry: path.join(moduleDirectory, "../daemon/server.js"),
    dataDirectory,
    token: randomBytes(32).toString("base64url"),
    allowedOrigins: [rendererOrigin],
    // A `file://` page sends the origin `null`, but CSP only matches it as `file:`.
    pluginFrameAncestors: [useBuiltRenderer ? "file:" : rendererOrigin],
    piAgentDirectory: process.env.PI_CODING_AGENT_DIR ?? path.join(app.getPath("userData"), "pi-agent"),
    pluginUiDirectory: app.isPackaged ? path.join(process.resourcesPath, "plugin-ui") : undefined,
    bundledPluginsDirectory: path.join(app.isPackaged ? process.resourcesPath : repositoryRoot, "integrations", "film-plugins"),
    bundledToonflowPluginsDirectory: path.join(app.isPackaged ? process.resourcesPath : repositoryRoot, "integrations", "toonflow-plugins"),
    preinstalledPluginsDirectory: app.isPackaged
      ? path.join(process.resourcesPath, "preinstalled-plugins")
      : path.join(repositoryRoot, ".runtime", "film-plugins"),
    ...(externalMcpLauncher ? { externalMcpLauncher } : {}),
    externalSkillDirectory: app.isPackaged
      ? path.join(process.resourcesPath, "integrations", "skills", "ohmyfilm-production")
      : path.join(repositoryRoot, "integrations", "skills", "ohmyfilm-production"),
    runtimeBin: app.isPackaged
      ? process.platform === "win32"
        ? path.join(process.resourcesPath, "runtime", "node")
        : path.join(process.resourcesPath, "runtime", "node", "bin")
      : undefined,
    environment: network.environment,
    resolveSystemProxy: async () => {
      // A separate system-configured session keeps detection independent of a manual app proxy.
      await systemProxySession.forceReloadProxyConfig();
      return systemProxySession.resolveProxy(SYSTEM_PROXY_TARGET);
    },
    development: !useBuiltRenderer,
    healthTimeoutMs: 60_000,
    log: daemonLog,
    logDirectory,
    mirrorStdio: process.platform !== "win32" || process.env.OHMYGAME_MIRROR_DAEMON_STDIO === "1",
    heartbeatState: () => mainLoopMonitor.snapshot(),
    handleBrowserRequest: (request, signal) => agentBrowser.request(request, signal),
    handlePrevisRequest: renderPrevis,
    onState: (state) => {
      mainLog.line(runtimeStateLine(state));
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send("ohmygame:runtime-state", state);
      }
    },
  });
  mainLoopMonitor.setPhase("startup:daemon");
  startupTrace("daemon:begin");
  await daemon.start();
  startupTrace("daemon:end");
  agentNotifications.start();
  if (!useBuiltRenderer) {
    mainLoopMonitor.setPhase("startup:dev-renderer");
    startupTrace("dev-renderer:begin");
    await waitForRenderer(developmentRendererUrl);
    startupTrace("dev-renderer:end");
  }
  const updateUrl = process.env.OHMYFILM_UPDATE_URL?.trim();
  if (app.isPackaged && updateUrl) {
    updater = new DesktopUpdater(app.getVersion(), () => prepareShutdown(true), refreshUpdaterProxy, updateUrl);
    updater.subscribe((state) => mainWindow?.webContents.send("ohmygame:update-state", state));
    let updateFailure: string | undefined;
    updater.subscribe((state) => {
      const failure = updateFailureLine(state);
      if (failure && failure !== updateFailure) mainLog.line(failure);
      updateFailure = failure;
    });
  }
  mainLoopMonitor.setPhase("startup:main-window");
  startupTrace("main-window:begin");
  await openMainWindow();
  startupComplete = true;
  mainLoopMonitor.setPhase("ready");
  startupTrace("end");
  if (updater) {
    updateChecks = new DesktopUpdateCheckScheduler(updater);
    updateChecks.start();
  }
} catch (error) {
  startupTrace("error");
  const message = error instanceof Error ? error.message : String(error);
  console.error(error);
  closeStartupWindow();
  if (app.isReady()) dialog.showErrorBox("OhMyFilm could not start", message);
  await stopServices();
  app.exit(1);
}

function closeStartupWindow(): void {
  if (startupWindow && !startupWindow.isDestroyed()) startupWindow.destroy();
  startupWindow = undefined;
}

async function openMainWindow(): Promise<void> {
  if (!daemon) throw new Error("The daemon is not running");
  // beforeLoad runs before the first await, so a second activate sees mainWindow already set.
  await createDesktopWindow({
    runtime: daemon.runtime,
    preloadPath: path.join(moduleDirectory, "preload.cjs"),
    rendererUrl: useBuiltRenderer ? undefined : developmentRendererUrl,
    rendererFile: useBuiltRenderer ? path.join(moduleDirectory, "../renderer/index.html") : undefined,
    sidebarVibrancy: true,
    integratedWindowControls: true,
    ...(process.platform === "win32" ? { showWhenReady: (window: BrowserWindow) => {
      const trace = beginWindowTrace("ready-to-show");
      windowStep(trace, "show", () => window.show());
      finishWindowTrace(trace, window);
    } } : {}),
    beforeLoad: (window) => {
      mainWindow = window;
      window.once("ready-to-show", closeStartupWindow);
      if (process.platform === "win32") showWaitingOverlay();
      window.webContents.on("console-message", (details) => {
        for (const line of rendererConsoleLines(details)) mainLog.line(line);
      });
      window.webContents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) browserViews.dispose();
      });
      window.webContents.on("unresponsive", () => {
        mainLog.line(`[renderer] window=${window.id} state=unresponsive`);
      });
      window.webContents.on("responsive", () => {
        mainLog.line(`[renderer] window=${window.id} state=responsive`);
      });
      window.webContents.on("render-process-gone", (_event, { reason, exitCode }) => {
        mainLog.line(`[renderer] window=${window.id} state=gone reason=${reason} exitCode=${exitCode}`);
        browserViews.dispose();
      });
      // Electron shows no menu of its own, so text could not be copied or a link's address taken.
      window.webContents.on("context-menu", (_event, params) => {
        const items = windowContextMenuTemplate(params, menuLabels, {
          openLink: (url) => void openInBrowser(url),
          copy: (text) => clipboard.writeText(text),
        });
        if (items.length) Menu.buildFromTemplate(items).popup({ window });
      });
      window.on("show", () => {
        traceWindowEvent(window, "show", (trace) => {
          windowStep(trace, "sync-browser", () => browserViews.synchronize());
          updateChecks?.onFocus();
        });
      });
      if (process.platform === "win32") {
        const sendWindowState = () => {
          if (!window.isDestroyed()) window.webContents.send("ohmygame:window-state", { maximized: window.isMaximized() });
        };
        window.on("maximize", sendWindowState);
        window.on("unmaximize", sendWindowState);
      }
      window.on("focus", () => {
        traceWindowEvent(window, "focus", (trace) => {
          updateChecks?.onFocus();
          if (process.platform !== "darwin") windowStep(trace, "flash-frame", () => window.flashFrame(false));
          agentNotifications.focusChanged();
        });
      });
      if (process.platform === "win32") {
        window.on("blur", () => {
          const trace = beginWindowTrace("event-blur");
          finishWindowTrace(trace, window);
        });
      }
      const synchronizeBrowserOn = (event: string) => () => {
        traceWindowEvent(window, event, (trace) => windowStep(trace, "sync-browser", () => browserViews.synchronize()));
      };
      window.on("hide", synchronizeBrowserOn("hide"));
      window.on("minimize", synchronizeBrowserOn("minimize"));
      window.on("restore", synchronizeBrowserOn("restore"));
      window.on("resize", () => { browserViews.synchronize(); });
      const close = new RendererCloseRequest(
        (id) => window.webContents.send("ohmygame:prepare-close", id),
        (id, error) => { if (!window.isDestroyed()) window.webContents.send("ohmygame:cancel-close", id, error); },
      );
      rendererClose = close;
      let allowClose = false;
      window.on("close", (event) => {
        if (quitting || allowClose) return;
        event.preventDefault();
        if (backgroundRunning?.enabled && !quitPending) {
          // Hiding keeps the renderer and its workspace alive; do not enter its closing state.
          const trace = beginWindowTrace("close-to-background");
          windowStep(trace, "hide", () => window.hide());
          finishWindowTrace(trace, window);
          agentNotifications.focusChanged();
          return;
        }
        void close.request().then(() => {
          if (quitPending || quitting || allowClose || window.isDestroyed()) return;
          allowClose = true;
          window.close();
        }).catch(() => {});
      });
      window.once("closed", () => {
        if (mainWindow === window) {
          mainWindow = undefined;
          rendererClose = undefined;
          agentNotifications.setView(null);
          setKeepAwake(false);
        }
        browserViews.dispose();
      });
    },
  });
}

function packagedEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  // esbuild spawns a native binary, which cannot run from inside app.asar.
  environment.ESBUILD_BINARY_PATH ??= packagedEsbuildBinary();
  return environment;
}

function captureBounds(value: unknown, content: Electron.Rectangle): Electron.Rectangle {
  if (!value || typeof value !== "object") throw new Error("Invalid capture bounds");
  const candidate = value as Partial<Electron.Rectangle>;
  const numbers = [candidate.x, candidate.y, candidate.width, candidate.height];
  if (!numbers.every((number) => typeof number === "number" && Number.isFinite(number))) {
    throw new Error("Invalid capture bounds");
  }
  const bounds = {
    x: Math.max(0, Math.round(candidate.x!)),
    y: Math.max(0, Math.round(candidate.y!)),
    width: Math.round(candidate.width!),
    height: Math.round(candidate.height!),
  };
  if (bounds.width < 1 || bounds.height < 1 || bounds.width > 4096 || bounds.height > 4096 ||
      bounds.x + bounds.width > content.width || bounds.y + bounds.height > content.height) {
    throw new Error("Invalid capture bounds");
  }
  return bounds;
}

/** `publisher/name`, encoded into the route. */
function validPluginId(value: unknown): value is string {
  return typeof value === "string" && /^[^/]{1,200}\/[^/]{1,200}$/.test(value);
}

function validRouteId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200 && !value.includes("/");
}

function packagedEsbuildBinary(): string {
  // Resolve the platform package from esbuild's own directory, as esbuild does, because packaging
  // may nest it when another dependency brings a different esbuild version.
  const esbuildPackage = createRequire(import.meta.url).resolve("esbuild/package.json");
  const platformPackage = createRequire(esbuildPackage).resolve(`@esbuild/${process.platform}-${process.arch}/package.json`);
  const packageDirectory = path.dirname(platformPackage)
    .replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
  return path.join(packageDirectory, process.platform === "win32" ? "esbuild.exe" : path.join("bin", "esbuild"));
}

