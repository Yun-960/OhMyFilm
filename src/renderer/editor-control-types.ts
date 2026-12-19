import type {
  CanvasReloadUnsavedPolicy,
  EditorMediaFilter,
  EditorPlaybackAction,
  EditorPlaybackState,
  EditorStateSnapshot,
} from "../shared/editor-control.js";

export interface FilmPlaybackControlInput {
  action: EditorPlaybackAction;
  shotId?: string;
  seconds?: number;
  deltaFrames?: number;
  fps?: number;
}

export interface FilmPlaybackController {
  getState(): EditorPlaybackState;
  controlPlayback(input: FilmPlaybackControlInput): Promise<EditorPlaybackState>;
}

export interface FilmStageControlInput {
  objectId?: string;
  viewportMode?: "overview" | "shot";
  frame?: number;
}

export interface FilmStageController {
  readonly sceneId?: string;
  readonly shotId?: string;
  getState(): NonNullable<NonNullable<EditorStateSnapshot["film"]>["previs"]>;
  select(input: FilmStageControlInput): NonNullable<NonNullable<EditorStateSnapshot["film"]>["previs"]>;
  focus(input: FilmStageControlInput): NonNullable<NonNullable<EditorStateSnapshot["film"]>["previs"]>;
}

export interface FilmEditorControlInput {
  sceneId?: string;
  shotId?: string;
  objectId?: string;
  viewportMode?: "overview" | "shot";
  frame?: number;
}

export interface FilmEditorController {
  getState(): EditorStateSnapshot["film"];
  select(input: FilmEditorControlInput): Promise<EditorStateSnapshot["film"]>;
  focus(input: FilmEditorControlInput): Promise<EditorStateSnapshot["film"]>;
  controlPlayback(input: FilmPlaybackControlInput): Promise<EditorPlaybackState>;
}

export interface CanvasBoardController {
  readonly boardId: string;
  getStatus(): {
    status: "loading" | "ready" | "error";
    error?: string;
    dirty?: boolean;
  };
  reload(options?: { unsavedChanges?: CanvasReloadUnsavedPolicy }): Promise<void>;
  discardPending?(): void;
  getState(): {
    loadStatus: "loading" | "ready" | "error";
    loadError?: string;
    selectedNodeIds: string[];
    viewport?: { x: number; y: number; zoom: number };
  };
  selectNodes(nodeIds: readonly string[]): {
    selectedNodeIds: string[];
    missingNodeIds: string[];
  };
  focusNodes(nodeIds?: readonly string[], fitAll?: boolean): Promise<{
    selectedNodeIds: string[];
    missingNodeIds: string[];
    viewport?: { x: number; y: number; zoom: number };
  }>;
}

export interface CanvasEditorControlInput {
  boardId?: string;
  nodeIds?: string[];
  fitAll?: boolean;
}

export interface CanvasEditorController {
  getState(): EditorStateSnapshot["canvas"];
  select(input: CanvasEditorControlInput): Promise<{
    canvas: EditorStateSnapshot["canvas"];
    missingNodeIds?: string[];
  }>;
  focus(input: CanvasEditorControlInput): Promise<{
    canvas: EditorStateSnapshot["canvas"];
    missingNodeIds?: string[];
  }>;
  reloadBoard(boardId?: string, options?: { unsavedChanges?: CanvasReloadUnsavedPolicy }): Promise<EditorStateSnapshot["canvas"]>;
}

export interface AssetsEditorControlInput {
  path?: string | null;
  mediaFilter?: EditorMediaFilter;
  query?: string;
}

export interface AssetsEditorController {
  getState(): EditorStateSnapshot["assets"];
  select(input: AssetsEditorControlInput): EditorStateSnapshot["assets"];
}

export interface CodeEditorControlInput {
  path?: string | null;
  line?: number;
}

export interface CodeEditorController {
  getState(): EditorStateSnapshot["code"];
  select(input: CodeEditorControlInput): Promise<EditorStateSnapshot["code"]>;
}
