import { app, BrowserWindow, screen } from "electron";
import path from "node:path";

export function openStartupWindow(brandDirectory: string): BrowserWindow {
  const { width, height } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workAreaSize;
  const window = new BrowserWindow({
    width: Math.min(760, Math.floor(width * 0.9)),
    height: Math.min(420, Math.floor(height * 0.8)),
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    center: true,
    show: false,
    backgroundColor: "#171614",
    title: "OhMyFilm",
    icon: path.join(brandDirectory, "icon.ico"),
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.once("ready-to-show", () => window.showInactive());
  void window.loadFile(path.join(brandDirectory, "startup.html"), { query: { locale: app.getLocale() } }).catch((error: unknown) => {
    console.warn("Could not load the startup screen", error);
  });
  return window;
}
