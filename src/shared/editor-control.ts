import type { PanelCapture } from "./plugin-setup.js";

/** Built-in workbench panels that an agent can switch to, inspect, or capture. */
export const EDITOR_BUILT_IN_PANELS = [
  "film",
  "previs",
  "canvas",
  "assets",
  "code",
  "browser",
  "chat",
] as const;

export type EditorBuiltInPanel = typeof EDITOR_BUILT_IN_PANELS[number];

export const EDITOR_CONTROL_START_MS = 10_000;
export const EDITOR_CONTROL_RUN_MS = 22_000;

/** Maps friendly aliases (such as `"stage"` -> `"previs"`) to canonical workspace panel IDs. */
export function normalizeEditorPanelId(panel: string): string {
  const trimmed = panel.trim();
  if (trimmed === "stage" || trimmed === "film-previs" || trimmed === "3d") return "previs";
  if (trimmed === "media") return "assets";
  return trimmed;
}

export type EditorMediaFilter = "all" | "image" | "video" | "audio" | "model";
export type EditorPlaybackAction = "play" | "pause" | "toggle" | "seek" | "step-frame" | "close";
export type CanvasReloadUnsavedPolicy = "save-first" | "abort-if-dirty" | "discard";

export type EditorControlCommand =
  | { command: "get_state" }
  | { command: "switch_panel"; panel: string }
  | {
      command: "select_items";
      panel: "film" | "previs" | "canvas" | "assets" | "code";
      sceneId?: string;
      shotId?: string;
      objectId?: string;
      viewportMode?: "overview" | "shot";
      frame?: number;
      boardId?: string;
      nodeIds?: string[];
      path?: string | null;
      mediaFilter?: EditorMediaFilter;
      query?: string;
      line?: number;
    }
  | {
      command: "focus_item";
      panel: "film" | "previs" | "canvas" | "assets" | "code";
      sceneId?: string;
      shotId?: string;
      objectId?: string;
      viewportMode?: "overview" | "shot";
      frame?: number;
      boardId?: string;
      nodeIds?: string[];
      fitAll?: boolean;
      path?: string;
      line?: number;
    }
  | {
      command: "capture_panel";
      panel: string;
      keepOpen?: boolean;
      maxWidth?: number;
      restoreIfMinimized?: boolean;
    }
  | {
      command: "restore_window";
      focus?: boolean;
    }
  | {
      command: "minimize_window";
    }
  | {
      command: "reload_canvas_board";
      boardId?: string;
      unsavedChanges?: CanvasReloadUnsavedPolicy;
    }
  | {
      command: "control_playback";
      action: EditorPlaybackAction;
      shotId?: string;
      seconds?: number;
      deltaFrames?: number;
      fps?: number;
    };

export interface EditorPlaybackState {
  active: boolean;
  playing: boolean;
  shotId?: string;
  shotTitle?: string;
  shotIndex?: number;
  totalShots: number;
  currentTimeSeconds: number;
  durationSeconds: number;
}

export interface EditorStateSnapshot {
  projectId: string;
  activePanel?: string;
  visiblePanels: string[];
  offeredPanels: string[];
  windowMinimized?: boolean;
  windowVisible?: boolean;
  documentVisibilityState?: "visible" | "hidden";
  film?: {
    sceneId?: string;
    sceneTitle?: string;
    shotId?: string;
    shotTitle?: string;
    shotIndex?: number;
    shotCount: number;
    previs?: {
      selectedObjectId?: string;
      viewportMode: "overview" | "shot";
      frame: number;
      playing: boolean;
    };
    playback?: EditorPlaybackState;
  };
  canvas?: {
    activeBoardId?: string;
    activeBoardName?: string;
    loadStatus?: "loading" | "ready" | "error";
    loadError?: string;
    selectedNodeIds: string[];
    openDocumentId?: string;
    openTableId?: string;
    viewport?: { x: number; y: number; zoom: number };
  };
  assets?: {
    selectedPath?: string;
    mediaFilter: string;
    query: string;
  };
  code?: {
    selectedPath?: string;
    requestedLine?: number;
    visibleStartLine?: number;
    visibleEndLine?: number;
    loadedStartLine?: number;
    loadedEndLine?: number;
    totalLines?: number;
    truncated?: boolean;
    targetVisible?: boolean;
  };
  browser?: {
    activeTabId?: string;
    tabCount: number;
    url?: string;
    title?: string;
  };
}

export interface EditorControlOutcome {
  result: unknown;
  image?: PanelCapture;
}

export type EditorControlAnswer =
  | { started: true }
  | { declined: string }
  | EditorControlOutcome
  | { error: string };
