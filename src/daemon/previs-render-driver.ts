import { randomUUID } from "node:crypto";
import { PREVIS_RENDER_CHANNEL, type PrevisRender, type PrevisRenderResult } from "../shared/previs-render.js";

const PREVIS_RENDER_TIMEOUT_MS = 30_000;
const PREVIS_CLIP_TIMEOUT_MS = 180_000;

export function createProcessPrevisRenderer(): PrevisRender | undefined {
  if (process.env.OHMYGAME_PREVIS_RENDER_IPC !== "1" || !process.connected || !process.send) return undefined;
  let rendering = false;

  return async (request, signal) => {
    if (rendering) throw new Error("Another whitebox preview is already rendering. Try again shortly.");
    if (!process.connected) throw new Error("The desktop whitebox renderer disconnected.");
    signal?.throwIfAborted();
    rendering = true;
    const id = randomUUID();
    const cancel = AbortSignal.timeout(request.clip ? PREVIS_CLIP_TIMEOUT_MS : PREVIS_RENDER_TIMEOUT_MS);
    const stop = signal ? AbortSignal.any([signal, cancel]) : cancel;
    try {
      return await new Promise<PrevisRenderResult>((resolve, reject) => {
        const cleanUp = () => {
          process.off("message", onMessage);
          process.off("disconnect", onDisconnect);
          stop.removeEventListener("abort", onAbort);
        };
        const fail = (cause: unknown) => {
          cleanUp();
          reject(cause);
        };
        const onDisconnect = () => fail(new Error("The desktop whitebox renderer disconnected."));
        const onAbort = () => {
          try {
            if (process.connected) process.send?.({ channel: `${PREVIS_RENDER_CHANNEL}-cancel`, id }, () => {});
          } catch {
            // The desktop may have disconnected just before its cancellation arrived.
          }
          fail(cancel.aborted ? new Error("The desktop whitebox preview timed out.") : stop.reason);
        };
        const onMessage = (message: unknown) => {
          const response = message as { channel?: unknown; id?: unknown; result?: PrevisRenderResult; error?: unknown } | null;
          if (response?.channel !== `${PREVIS_RENDER_CHANNEL}-response` || response.id !== id) return;
          if (!response.result) {
            fail(new Error(typeof response.error === "string" ? response.error : "The desktop whitebox renderer returned no images."));
            return;
          }
          cleanUp();
          resolve(response.result);
        };
        process.on("message", onMessage);
        process.on("disconnect", onDisconnect);
        stop.addEventListener("abort", onAbort, { once: true });
        try {
          process.send?.({ channel: `${PREVIS_RENDER_CHANNEL}-request`, id, request }, (error) => { if (error) fail(error); });
        } catch (cause) {
          fail(cause);
        }
      });
    } finally {
      rendering = false;
    }
  };
}
