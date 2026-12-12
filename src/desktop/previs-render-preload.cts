import { contextBridge, ipcRenderer } from "electron";
import type { PrevisWorkerReply, PrevisWorkerRequest } from "../shared/previs-render.js";

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld("previsWorker", Object.freeze({
    receive: (): Promise<PrevisWorkerRequest> => ipcRenderer.invoke("ohmygame:previs-worker-request"),
    reply: (result: PrevisWorkerReply): void => ipcRenderer.send("ohmygame:previs-worker-result", result),
  }));
}
