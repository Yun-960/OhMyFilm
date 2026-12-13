import type { BrowserState } from "./browser.js";
import type { PlaytestAction, PlaytestElement } from "./playtest.js";

export type BrowserAction =
  | Extract<PlaytestAction, { type: "click" | "type" | "press" | "wait" }>
  | { type: "scroll"; x: number; y: number; deltaX?: number; deltaY: number };
export const BROWSER_USE_OPERATIONS = [
  "tabs", "open", "select", "navigate", "back", "forward", "reload", "stop",
  "read", "act", "capture", "close", "download", "downloads",
  "pause-download", "resume-download", "cancel-download",
] as const;
export type BrowserUseOperation = typeof BROWSER_USE_OPERATIONS[number];
export interface BrowserUseRequest {
  projectId: string;
  operation: BrowserUseOperation;
  tabId?: string;
  url?: string;
  downloadId?: string;
  actions?: BrowserAction[];
}

export interface BrowserDownload {
  id: string;
  name: string;
  state: "progressing" | "completed" | "cancelled" | "interrupted";
  receivedBytes: number;
  totalBytes: number;
  paused: boolean;
  canResume: boolean;
}
export interface BrowserPage {
  url: string;
  title: string;
  viewport: { width: number; height: number };
  text: string;
  elements: PlaytestElement[];
}
export interface BrowserUseResult {
  state: BrowserState;
  page?: BrowserPage;
  downloads?: BrowserDownload[];
  screenshot?: { data: string; width: number; height: number };
}
export interface BrowserDriver {
  readonly available: boolean;
  request(
    request: BrowserUseRequest,
    signal?: AbortSignal,
  ): Promise<BrowserUseResult>;
  close(): void;
}
