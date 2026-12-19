import { lstat } from "node:fs/promises";
import type { WebContents } from "electron";
import type {
  BrowserDriver,
  BrowserPage,
  BrowserUseRequest,
  BrowserUseResult,
} from "../shared/browser-use.js";
import type { PlaytestTarget } from "../shared/playtest.js";
import { isBrowserUrl } from "../shared/browser.js";
import type { BrowserViews } from "./browser-views.js";
import {
  abortableDelay,
  FIND_FILE_INPUT_SCRIPT,
  FOCUS_TARGET_SCRIPT,
  keyboardEvent,
  TARGET_HELPERS,
  TARGET_POINT_SCRIPT,
  WAIT_CONDITION_SCRIPT,
} from "./page-input.js";

const INSPECT = `(() => { ${TARGET_HELPERS}
  return { url: location.href, title: document.title, viewport: { width: innerWidth, height: innerHeight }, text: visibleText(), elements: listElements() };
})()`;

/** Operates only the visible project's own Browser panel; never opens a separate hidden browser. */
export class ElectronBrowserDriver implements BrowserDriver {
  readonly available = true;
  readonly #busy = new Set<string>();
  readonly #controllers = new Set<AbortController>();
  constructor(
    private readonly views: BrowserViews,
    private readonly reveal: (projectId: string, options?: { restoreWindow?: boolean }) => void,
  ) {}

  async request(
    input: BrowserUseRequest,
    signal?: AbortSignal,
  ): Promise<BrowserUseResult> {
    if (this.#busy.has(input.projectId))
      throw new Error(
        "Another agent is using this project's browser; wait for it to finish",
      );
    const controller = new AbortController();
    const cancellation = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(25_000),
      ...(signal ? [signal] : []),
    ]);
    this.#controllers.add(controller);
    this.#busy.add(input.projectId);
    try {
      cancellation.throwIfAborted();
      if (
        (input.operation === "open" || input.operation === "navigate" || input.operation === "download") &&
        (!input.url || !isBrowserUrl(input.url))
      )
        throw new Error("Provide an HTTP or HTTPS URL without credentials");
      const metadataOnly =
        input.operation === "tabs" ||
        input.operation === "downloads" ||
        input.operation === "pause-download" ||
        input.operation === "resume-download" ||
        input.operation === "cancel-download";
      if (!metadataOnly) {
        this.reveal(input.projectId);
      } else if (!this.views.attached(input.projectId)) {
        // Attach browser panel metadata in the renderer without restoring a minimized OS window.
        this.reveal(input.projectId, { restoreWindow: false });
      }
      await this.#wait(
        () => this.views.attached(input.projectId),
        cancellation,
        "Open this project in the desktop app to use its browser",
      );
      if (input.operation === "tabs")
        return { state: this.views.state(input.projectId) };
      if (input.operation === "downloads")
        return { state: this.views.state(input.projectId), downloads: this.views.downloads(input.projectId) };
      if (input.operation === "pause-download" || input.operation === "resume-download" || input.operation === "cancel-download") {
        if (!input.downloadId) throw new Error("downloadId is required for this operation");
        this.views.manageDownload(input.projectId, input.downloadId, input.operation);
        return { state: this.views.state(input.projectId), downloads: this.views.downloads(input.projectId) };
      }
      let tabId = input.tabId;
      if (input.operation === "open")
        tabId = this.views.open(input.projectId, input.url).active;
      if (!tabId)
        throw new Error(
          "tabId is required; use tabs to see the project's tabs",
        );
      if (input.operation === "close") {
        this.views.close(input.projectId, tabId);
        return { state: this.views.state(input.projectId) };
      }
      this.views.select(input.projectId, tabId);
      if (input.operation === "select") return { state: this.views.state(input.projectId) };
      switch (input.operation) {
        case "navigate": this.views.navigate(input.projectId, tabId, input.url!); break;
        case "back": this.views.back(input.projectId, tabId); break;
        case "forward": this.views.forward(input.projectId, tabId); break;
        case "reload": this.views.reload(input.projectId, tabId); break;
        case "stop":
          this.views.reload(input.projectId, tabId, true);
          return { state: this.views.state(input.projectId) };
      }
      const contents = this.views.page(input.projectId, tabId);
      const selectionRevision = this.views.selectionRevision(input.projectId);
      await this.#wait(
        () => this.views.pageVisible(input.projectId, tabId!),
        cancellation,
        "The browser page must be visible; open its panel and try again",
      );
      // Return the current page after a bounded load wait; scripts may keep fetching indefinitely.
      for (
        let attempt = 0;
        attempt < 100 && contents.isLoadingMainFrame();
        attempt++
      )
        await abortableDelay(50, cancellation);
      const check = () => {
        cancellation.throwIfAborted();
        if (
          contents.isDestroyed() ||
          this.views.selectionRevision(input.projectId) !== selectionRevision ||
          !this.views.pageVisible(input.projectId, tabId!)
        )
          throw new Error(
            "The user closed or switched the browser tab; inspect tabs before continuing",
          );
        const error = this.views
          .state(input.projectId)
          .tabs.find((tab) => tab.id === tabId)?.error;
        if (error) throw new Error(error);
      };
      check();
      if (input.operation === "download") {
        contents.downloadURL(input.url!);
        return { state: this.views.state(input.projectId), downloads: this.views.downloads(input.projectId) };
      }
      if (input.operation === "act") {
        if (!input.actions?.length || input.actions.length > 20)
          throw new Error("Provide 1 to 20 browser actions");
        const debuggerApi = contents.debugger;
        const send = (method: string, params: Record<string, unknown>) =>
          cancellable(debuggerApi.sendCommand(method, params), cancellation);
        const resolvePoint = async (target: PlaytestTarget): Promise<{ x: number; y: number }> => {
          const point =
            "x" in target
              ? target
              : await cancellable(
                  contents.executeJavaScript(
                    `(${TARGET_POINT_SCRIPT})(${JSON.stringify(target)})`,
                    true,
                  ),
                  cancellation,
                );
          if (!point) {
            throw new Error(
              "The target was not found; read the page again or use screenshot coordinates",
            );
          }
          return point;
        };
        const owned = !debuggerApi.isAttached();
        if (owned) debuggerApi.attach("1.3");
        let emulatedFocus = false;
        const ensureInteractionFocus = async () => {
          if (emulatedFocus) return;
          if (typeof contents.focus === "function") contents.focus();
          try {
            await send("Emulation.setFocusEmulationEnabled", { enabled: true });
            emulatedFocus = true;
          } catch {
            // Older/mocked debuggers may not implement Emulation.setFocusEmulationEnabled.
          }
        };
        try {
          for (const action of input.actions) {
            check();
            if (action.type === "click") {
              await ensureInteractionFocus();
              check();
              const point = await resolvePoint(action.target);
              await send("Input.dispatchMouseEvent", {
                type: "mouseMoved",
                ...point,
              });
              check();
              try {
                await send("Input.dispatchMouseEvent", {
                  type: "mousePressed",
                  ...point,
                  button: "left",
                  buttons: 1,
                  clickCount: 1,
                });
              } finally {
                await release("Input.dispatchMouseEvent", {
                  type: "mouseReleased",
                  ...point,
                  button: "left",
                  clickCount: 1,
                });
              }
            } else if (action.type === "drag") {
              await ensureInteractionFocus();
              check();
              const from = await resolvePoint(action.from);
              const to = await resolvePoint(action.to);
              const steps = Math.max(2, Math.min(30, Math.round(action.steps ?? 10)));
              let current = from;
              await send("Input.dispatchMouseEvent", {
                type: "mouseMoved",
                x: from.x,
                y: from.y,
              });
              check();
              try {
                await send("Input.dispatchMouseEvent", {
                  type: "mousePressed",
                  x: from.x,
                  y: from.y,
                  button: "left",
                  buttons: 1,
                  clickCount: 1,
                });
                for (let step = 1; step <= steps; step += 1) {
                  check();
                  const t = step / steps;
                  current = {
                    x: from.x + (to.x - from.x) * t,
                    y: from.y + (to.y - from.y) * t,
                  };
                  await send("Input.dispatchMouseEvent", {
                    type: "mouseMoved",
                    x: current.x,
                    y: current.y,
                    button: "left",
                    buttons: 1,
                  });
                  await abortableDelay(16, cancellation);
                }
              } finally {
                await release("Input.dispatchMouseEvent", {
                  type: "mouseReleased",
                  x: current.x,
                  y: current.y,
                  button: "left",
                  clickCount: 1,
                });
              }
            } else if (action.type === "upload") {
              const files = action.resolvedPaths;
              if (!files?.length || files.length > 10) {
                throw new Error("Upload requires 1 to 10 validated workspace files");
              }
              for (const filePath of files) {
                const info = await lstat(filePath).catch(() => undefined);
                if (!info?.isFile()) {
                  throw new Error("Upload file is unavailable or not a regular file");
                }
              }
              await send("DOM.getDocument", { depth: 0 });
              const evaluated = (await send("Runtime.evaluate", {
                expression: `(${FIND_FILE_INPUT_SCRIPT})(${JSON.stringify(action.target)})`,
                returnByValue: false,
              })) as { result?: { objectId?: string; subtype?: string } };
              const objectId = evaluated.result?.subtype === "null" ? undefined : evaluated.result?.objectId;
              if (!objectId) {
                throw new Error(
                  "The file input target was not found or is disabled; target an <input type=\"file\"> selector or its label",
                );
              }
              try {
                const requested = (await send("DOM.requestNode", { objectId })) as { nodeId?: number };
                if (!requested.nodeId) {
                  throw new Error("Could not resolve DOM node for file input");
                }
                check();
                await send("DOM.setFileInputFiles", { nodeId: requested.nodeId, files });
              } finally {
                await send("Runtime.releaseObject", { objectId }).catch(() => {});
              }
            } else if (action.type === "wait_for") {
              if (!action.text && !action.selector) {
                throw new Error("wait_for requires text or selector");
              }
              const state = action.state ?? "visible";
              const timeoutMs = Math.max(100, Math.min(15_000, action.timeoutMs ?? 10_000));
              const deadline = Date.now() + timeoutMs;
              const conditionJson = JSON.stringify({
                ...(action.selector ? { selector: action.selector } : {}),
                ...(action.text ? { text: action.text } : {}),
                state,
              });
              let satisfied = false;
              while (true) {
                check();
                satisfied = Boolean(
                  await cancellable(
                    contents.executeJavaScript(`(${WAIT_CONDITION_SCRIPT})(${conditionJson})`, true),
                    cancellation,
                  ),
                );
                if (satisfied) break;
                const remaining = deadline - Date.now();
                if (remaining <= 0) break;
                await abortableDelay(Math.min(100, remaining), cancellation);
              }
              if (!satisfied) {
                throw new Error(`Timed out waiting for browser condition (${state}) after ${timeoutMs}ms`);
              }
            } else if (action.type === "type") {
              const focused = await cancellable(
                contents.executeJavaScript(
                  `(${FOCUS_TARGET_SCRIPT})(${JSON.stringify(action.target)})`,
                  true,
                ),
                cancellation,
              );
              if (!focused)
                throw new Error("The target was not found or is not editable");
              check();
              await send("Input.insertText", { text: action.text });
            } else if (action.type === "press") {
              const event = keyboardEvent(action.key);
              try {
                await send("Input.dispatchKeyEvent", {
                  type: "keyDown",
                  ...event,
                });
                await abortableDelay(action.duration ?? 0, cancellation);
              } finally {
                await release("Input.dispatchKeyEvent", {
                  type: "keyUp",
                  ...event,
                });
              }
            } else if (action.type === "scroll") {
              await send("Input.dispatchMouseEvent", {
                type: "mouseWheel",
                x: action.x,
                y: action.y,
                deltaX: action.deltaX ?? 0,
                deltaY: action.deltaY,
              });
            } else await abortableDelay(action.milliseconds, cancellation);
            await abortableDelay(50, cancellation);
          }
        } finally {
          if (emulatedFocus && !contents.isDestroyed() && debuggerApi.isAttached()) {
            await release("Emulation.setFocusEmulationEnabled", { enabled: false }).catch(() => {});
          }
          if (owned && !contents.isDestroyed() && debuggerApi.isAttached())
            debuggerApi.detach();
        }
        async function release(
          method: string,
          params: Record<string, unknown>,
        ) {
          // Release input even after cancellation, but do not hang on a stopped page.
          await cancellable(
            debuggerApi.sendCommand(method, params),
            AbortSignal.timeout(1_000),
          ).catch((error: unknown) => {
            if (!cancellation.aborted && !contents.isDestroyed()) throw error;
          });
        }
      }
      check();
      const page = await cancellable(inspect(contents), cancellation);
      check();
      if (input.operation === "capture") {
        let screenshot: { data: string; width: number; height: number } | undefined;
        try {
          let image = await cancellable(contents.capturePage(), cancellation);
          check();
          const size = image.getSize();
          if (size.width > 0 && size.height > 0) {
            if (size.width > page.viewport.width)
              image = image.resize({ width: page.viewport.width });
            screenshot = {
              ...image.getSize(),
              data: image.toJPEG(80).toString("base64"),
            };
          }
        } catch (cause) {
          if (cancellation.aborted) throw cause;
          // Fall back to CDP Page.captureScreenshot when Electron reports no OS display surface (background/occluded window).
        }
        if (!screenshot) {
          const debuggerApi = contents.debugger;
          const owned = !debuggerApi.isAttached();
          if (owned) debuggerApi.attach("1.3");
          try {
            const shot = (await cancellable(
              debuggerApi.sendCommand("Page.captureScreenshot", { format: "jpeg", quality: 80 }),
              cancellation,
            )) as { data?: string };
            check();
            if (!shot?.data) {
              throw new Error("The browser display surface is unavailable for capture.");
            }
            screenshot = {
              data: shot.data,
              width: page.viewport.width,
              height: page.viewport.height,
            };
          } finally {
            if (owned && !contents.isDestroyed() && debuggerApi.isAttached())
              debuggerApi.detach();
          }
        }
        return {
          state: this.views.state(input.projectId),
          page,
          screenshot,
        };
      }
      return { state: this.views.state(input.projectId), page };
    } finally {
      this.#busy.delete(input.projectId);
      this.#controllers.delete(controller);
    }
  }

  close(): void {
    for (const controller of this.#controllers) controller.abort();
  }

  async #wait(
    ready: () => boolean,
    signal: AbortSignal,
    error: string,
  ): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
      signal.throwIfAborted();
      if (ready()) return;
      await abortableDelay(50, signal);
    }
    throw new Error(error);
  }
}

async function inspect(contents: WebContents): Promise<BrowserPage> {
  return contents.executeJavaScript(INSPECT, true) as Promise<BrowserPage>;
}

/** A page can stop responding; cancellation must still release this request's ownership. */
function cancellable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}
