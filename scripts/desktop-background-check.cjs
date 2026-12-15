const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const { writeFileSync } = require("node:fs");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const directory = process.argv[2];
assert.equal(process.env.OHMYFILM_USER_DATA_DIR, path.join(directory, "profile"));
app.setAppLogsPath(path.join(directory, "logs"));
process.argv.push("--built-renderer");
const rendererUrl = pathToFileURL(path.join(__dirname, "../dist/renderer/index.html")).href;
const deadline = setTimeout(() => {
  console.error("Desktop background check timed out");
  app.exit(2);
}, 180_000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, label = "Desktop state did not settle") {
  for (let attempt = 0; attempt < 750; attempt++) {
    if (await check()) return;
    await sleep(100);
  }
  throw new Error(label);
}

async function openSecondInstance() {
  const second = spawn(
    process.execPath,
    [path.resolve(__dirname, ".."), "--built-renderer"],
    { env: process.env, stdio: "inherit", windowsHide: true },
  );
  const code = await new Promise((resolve, reject) => {
    second.once("error", reject);
    second.once("exit", resolve);
  });
  assert.equal(code, 0);
}

// Exercise the actual entry point, renderer preload, main IPC and native tray on Windows.
require("../dist/desktop/bootstrap.cjs");
(async () => {
  try {
    let window;
    await until(() => {
      window = BrowserWindow.getAllWindows().find((candidate) => candidate.isVisible()
        && candidate.webContents.getURL().split("#", 1)[0] === rendererUrl);
      return window;
    }, "The main renderer window did not open");
    const evaluate = (script) => window.webContents.executeJavaScript(script);
    await until(() =>
      evaluate("Boolean(document.querySelector('.desktop-close-content'))"), "The main renderer did not load",
    );
    assert.equal(
      await evaluate("window.ohMyGameDesktop.backgroundRunning.get()"),
      false,
    );
    assert.equal(
      await evaluate("window.ohMyGameDesktop.backgroundRunning.set(true)"),
      true,
    );
    await evaluate(
      "window.backgroundSentinel = 'same renderer'; location.hash = '#/settings'",
    );
    window.minimize();
    await until(() => window.isMinimized());
    await openSecondInstance();
    await until(() => window.isVisible() && !window.isMinimized());
    const focusedAfterMinimize = window.isFocused();
    assert.equal(await evaluate("window.backgroundSentinel"), "same renderer");
    window.close();
    await until(() => !window.isVisible());
    assert.equal(window.isDestroyed(), false);
    assert.equal(await evaluate("window.backgroundSentinel"), "same renderer");
    assert.equal(
      await evaluate(
        "Boolean(document.querySelector('.desktop-close-content[inert]'))",
      ),
      false,
    );
    await openSecondInstance();
    await until(() => window.isVisible());
    assert.equal(
      BrowserWindow.getAllWindows().filter((item) => item.isVisible()).length,
      1,
    );
    assert.equal(await evaluate("window.backgroundSentinel"), "same renderer");
    let watchdogRestored = false;
    if (process.platform === "win32") {
      const log = path.join(directory, "logs", "desktop-watchdog.log");
      const readLog = () => readFile(log, "utf8").catch((cause) => {
        if (cause.code === "ENOENT") return "";
        throw cause;
      });
      assert.equal((await readLog()).includes("Desktop main heartbeat missing"), false);
      writeFileSync(path.join(directory, "stall-started"), "");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 22_000);
      writeFileSync(path.join(directory, "stall-finished"), "");
      await until(async () => (await readLog()).includes("Desktop main heartbeat restored"), "The desktop watchdog did not record heartbeat recovery");
      assert.equal(await evaluate("window.backgroundSentinel"), "same renderer");
      watchdogRestored = true;
    }
    window.webContents.reload();
    await until(() => !window.webContents.isLoading());
    await until(() =>
      evaluate("Boolean(document.querySelector('.desktop-close-content'))"),
    );
    assert.equal(
      await evaluate("window.ohMyGameDesktop.backgroundRunning.get()"),
      true,
    );
    assert.equal(
      await evaluate("window.ohMyGameDesktop.backgroundRunning.set(false)"),
      false,
    );
    assert.equal(
      await evaluate("window.ohMyGameDesktop.backgroundRunning.set(true)"),
      true,
    );
    window.close();
    await until(() => !window.isVisible());
    // Explicit Quit must save and stop services even while the window is hidden.
    app.once("will-quit", () => {
      clearTimeout(deadline);
      writeFileSync(
        path.join(directory, "passed.json"),
        JSON.stringify({
          platform: process.platform,
          electron: process.versions.electron,
          minimized: true,
          focusedAfterMinimize,
          hidden: true,
          restored: true,
          watchdogRestored,
          reloaded: true,
          quit: true,
        }),
      );
    });
    app.quit();
  } catch (cause) {
    console.error(cause);
    clearTimeout(deadline);
    setTimeout(() => app.exit(1), 30_000).unref();
    app.quit();
  }
})();
