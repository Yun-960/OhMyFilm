import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const directory = await mkdtemp(path.join(tmpdir(), "ohmygame-background-"));
const environment = {
  ...process.env,
  // The desktop bootstrap reads this before it takes the singleton lock.
  OHMYFILM_USER_DATA_DIR: path.join(directory, "profile"),
  OHMYGAME_DATA_DIR: path.join(directory, "data"),
  PI_CODING_AGENT_DIR: path.join(directory, "agent"),
  SENTRY_DSN: "",
};
delete environment.ELECTRON_RUN_AS_NODE;
const watchdogLog = path.join(directory, "logs", "desktop-watchdog.log");
const stallStarted = path.join(directory, "stall-started");
const stallFinished = path.join(directory, "stall-finished");
let observedStall = false;
let monitor;
try {
  // Keep this window test independent of installing the packaged plugins.
  const prepared = await readFile(path.join(import.meta.dirname, "../.runtime/film-plugins/index.json"), "utf8").then(JSON.parse, (cause) => {
    if (cause.code !== "ENOENT") throw cause;
  });
  if (prepared) {
    const receipts = Object.fromEntries(prepared.plugins.map(({ pluginId, releaseId }) => [pluginId, { seededReleaseId: releaseId, removed: true }]));
    const plugins = path.join(environment.OHMYGAME_DATA_DIR, "plugins");
    await mkdir(plugins, { recursive: true });
    await writeFile(path.join(plugins, "preinstalled-plugins.json"), JSON.stringify({ version: 1, plugins: receipts }));
  }
  const child = spawn(
    require("electron"),
    [path.join(import.meta.dirname, "desktop-background-check.cjs"), directory],
    { stdio: "inherit", env: environment },
  );
  if (process.platform === "win32") {
    // This wrapper keeps running while the Electron main loop is blocked.
    monitor = setInterval(() => {
      if (observedStall || !existsSync(stallStarted) || existsSync(stallFinished)) return;
      try {
        observedStall = readFileSync(watchdogLog, "utf8").includes("Desktop main heartbeat missing");
      } catch (error) {
        if (error.code !== "ENOENT") console.warn("Could not sample the desktop watchdog log", error);
      }
    }, 200);
  }
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
  if (code !== 0)
    throw new Error(`Desktop background check exited with ${code}`);
  // A premature successful exit must not pass this check.
  const result = JSON.parse(
    await readFile(path.join(directory, "passed.json"), "utf8"),
  );
  if (process.platform === "win32") {
    assert(result.watchdogRestored && observedStall, "The desktop watchdog must report the stall before the main loop resumes");
    const mainLog = await readFile(path.join(directory, "logs", "main.log"), "utf8");
    assert.match(mainLog, /source=ready-to-show phase=end[^\n]*visible=true/);
    assert.match(mainLog, /source=event-minimize phase=end[^\n]*minimized=true/);
    assert.match(mainLog, /source=second-instance phase=restore:end[^\n]*stepMs=\d+/);
    assert.match(mainLog, /source=second-instance phase=end[^\n]*visible=true minimized=false focused=(?:true|false)/);
    assert.match(mainLog, /source=close-to-background phase=hide:end/);
    const watchdog = await readFile(watchdogLog, "utf8");
    assert.match(watchdog, /Desktop main heartbeat missing[^\n]*"lastWindowTrace":/);
  }
  console.log("Desktop background check passed", result);
} finally {
  clearInterval(monitor);
  await rm(directory, { recursive: true, force: true });
}
