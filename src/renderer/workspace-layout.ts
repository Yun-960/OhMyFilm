import { movePanel, type AreaId, type AreaState, type Layout } from "./panel-layout.js";
import type { ProjectState, ProjectType } from "../shared/contracts.js";
import { t } from "./i18n.js";

// Each project keeps its own layout. A project type only names the panels it
// offers, in the order they open (the shape of a plugin's
// `projectTypes[].panels`); the host decides where they go. A project without
// a layout of its own starts from the latest one any project kept, fitted to
// its panels. New projects start with their own initial layout.

/** The latest layout; before projects kept their own, the one every project shared. */
const LATEST_KEY = "ohmygame-workspace-layout";
const projectKey = (projectId: string) => `${LATEST_KEY}:${projectId}`;
const VERSION = 3;
const AREAS = ["left", "center", "right", "bottom"] as const;

export type WorkspacePanel = "chat" | "film" | "previs" | "code" | "assets" | "canvas" | "plugin" | "browser";
/** What a built-in panel is called, on its tab and wherever it says something about itself. */
export function panelTitle(panel: WorkspacePanel): string {
  return panel === "code" || panel === "assets" ? t(`workspace.tab.${panel}`) : t(`panels.${panel}`);
}
/** A built-in panel, or a plugin's as `plugin:<publisher/name>:<panel>`. */
export type PanelId = WorkspacePanel | `plugin:${string}`;
/** Where plugin panels open, from their manifests; built-in panels need none. */
export type PanelHomes = Readonly<Record<string, AreaId>>;
/** Plugin panels whose manifests say they open only when asked to. */
export type OnRequestPanels = ReadonlySet<PanelId>;
export type Preset = "default" | "art" | "code";

const TYPE_PANELS: Record<ProjectType, readonly WorkspacePanel[]> = {
  film: ["chat", "film", "previs", "canvas", "assets", "code"],
  "web-game": ["chat", "canvas", "assets", "code"],
  general: ["chat", "canvas", "assets", "code"],
  "godot-game": ["chat", "canvas", "assets", "code"],
  "asset-canvas": ["chat", "canvas", "assets", "code"],
  // A plugin workspace: its Overview, then its files.
  plugin: ["chat", "plugin", "code"],
};

export function panelsOf(project: Pick<ProjectState, "type">): WorkspacePanel[] {
  const panels = TYPE_PANELS[project.type];
  return browserAvailable() ? [...panels, "browser"] : [...panels];
}

/** The Browser panel shows pages in native views, which only the desktop app has. */
function browserAvailable(): boolean {
  return typeof window !== "undefined" && !!window.ohMyGameDesktop?.browser;
}

/** Panels every project offers but none opens until the person does, from a + menu or the agent. */
const OPENED_ON_REQUEST: ReadonlySet<PanelId> = new Set<PanelId>(["browser"]);

const TYPE_ON_REQUEST: Partial<Record<ProjectType, readonly WorkspacePanel[]>> = {
  film: ["code"],
  "web-game": ["code"],
  general: ["code"],
  "godot-game": ["code"],
};

/** The type's panels that open on request, to join the plugins' in `OnRequestPanels`. */
export const typeOnRequest = (project: Pick<ProjectState, "type">): readonly WorkspacePanel[] => TYPE_ON_REQUEST[project.type] ?? [];
const opensOnRequest = (panel: PanelId, onRequest?: OnRequestPanels) => OPENED_ON_REQUEST.has(panel) || !!onRequest?.has(panel);

/** Where a panel opens when it isn't in the layout. */
export const homeOf = (panel: PanelId, homes?: PanelHomes): AreaId => homes?.[panel] ?? (panel === "chat" ? "left" : "center");

/** The presets that make sense for these panels: Art and Code put the canvas or the code first. */
export function presetsFor(offered: readonly PanelId[]): Preset[] {
  const code = offered.includes("code");
  return ["default", ...(code && offered.includes("canvas") ? ["art" as const] : []), ...(code ? ["code" as const] : [])];
}

const area = (panels: PanelId[], size: number): AreaState => ({ panels, active: panels[0], size });

/**
 * The chat on the left and the rest in the middle in the type's order, the
 * first in front. Art and Code bring the canvas or the code forward, opening
 * it if it waits to be asked for. Plugin panels open in the areas their
 * plugins name, except those that open on request.
 */
export function presetLayout(preset: Preset, allOffered: readonly PanelId[], homes?: PanelHomes, onRequest?: OnRequestPanels): Layout {
  const first: PanelId | undefined = preset === "art" ? "canvas" : preset === "code" ? "code" : undefined;
  const offered = allOffered.filter((panel) => panel === first || !opensOnRequest(panel, onRequest));
  let middle = offered.filter((panel) => homeOf(panel, homes) === "center");
  if (first && middle.includes(first)) middle = [first, ...middle.filter((panel) => panel !== first)];
  return {
    left: area(offered.filter((panel) => homeOf(panel, homes) === "left"), 380),
    center: area(middle, 0),
    right: area(offered.filter((panel) => homeOf(panel, homes) === "right"), 280),
    bottom: area(offered.filter((panel) => homeOf(panel, homes) === "bottom"), 240),
  };
}

/** While the project loads: the chat where it opens, and nothing in the middle yet. */
export function loadingLayout(): Layout {
  return presetLayout("default", ["chat"]);
}

/** A saved arrangement, with every panel it knew about, closed ones included. */
export interface SavedLayout {
  layout: Layout;
  known: readonly string[];
}

function readSaved(key: string): SavedLayout | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "{}") as { version?: number } & Partial<SavedLayout>;
    return saved.version === VERSION && saved.layout && validLayout(saved.layout) && Array.isArray(saved.known)
      ? { layout: saved.layout, known: saved.known }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Keeps a project's layout, and it as the latest, which projects without their own start from. */
export function saveLayout(projectId: string, saved: SavedLayout): void {
  writeLayout(projectId, saved, true);
}

/** Starts a new project on the default layout. Plugin panels join when they load. */
export function saveNewProjectLayout(project: Pick<ProjectState, "id" | "type">): void {
  const onRequest = typeOnRequest(project);
  // An asset canvas or a plugin opens as the latest layout or the default has it.
  if (!onRequest.length) return;
  const panels = panelsOf(project);
  const layout = presetLayout("default", panels, undefined, new Set(onRequest));
  // General projects open on the Canvas route when created.
  if (project.type === "general") layout.center.active = "canvas";
  writeLayout(project.id, { layout, known: panels }, false);
}

function writeLayout(projectId: string, saved: SavedLayout, latest: boolean): void {
  try {
    const value = JSON.stringify({ version: VERSION, ...saved });
    localStorage.setItem(projectKey(projectId), value);
    if (latest) localStorage.setItem(LATEST_KEY, value);
  } catch { /* The layout still works without storage. */ }
}

/**
 * What a project opens with: its own layout, the latest one, or the default.
 * The latest may be another type's, so each area's front tab is left to this
 * project's default.
 */
export function openingLayout(projectId: string, offered: readonly PanelId[], homes?: PanelHomes, onRequest?: OnRequestPanels): SavedLayout {
  const own = readSaved(projectKey(projectId));
  if (own) return own;
  const latest = offered.includes("film") ? undefined : readSaved(LATEST_KEY);
  if (latest) return { layout: Object.fromEntries(AREAS.map((id) => [id, { ...latest.layout[id], active: undefined }])) as Layout, known: latest.known };
  const layout = presetLayout("default", offered, homes, onRequest);
  // compat: since beta.5.1, remove from beta.7 and 2026-12-03. The ohmygame:chat-layout setting.
  // The chat-side setting this replaced still decides where the chat first opens.
  if (!legacyChatRight() || !layout.left.panels.includes("chat")) return { layout, known: [] };
  const moved = movePanel(layout, "chat", "right");
  return { layout: { ...moved, right: { ...moved.right, size: layout.left.size } }, known: [] };
}

function legacyChatRight(): boolean {
  try {
    return localStorage.getItem("ohmygame:chat-layout") === "right";
  } catch {
    return false;
  }
}

function validLayout(layout: Layout): boolean {
  return AREAS.every((id) => {
    const value = layout[id] as AreaState | undefined;
    return !!value && Array.isArray(value.panels) && typeof value.size === "number";
  });
}

/**
 * The saved layout with the panels this project offers. Panels it doesn't offer
 * are left out, and an area whose tab was one of them shows the default's tab.
 * A newly offered panel opens where the default puts it, unless it opens on
 * request; panels the person closed stay closed.
 */
export function fitLayout(saved: SavedLayout, offered: readonly PanelId[], fallback: Layout, onRequest?: OnRequestPanels): Layout {
  const placed = new Set<string>();
  const next = { ...saved.layout };
  for (const id of AREAS) {
    const panels = saved.layout[id].panels.filter((panel) => offered.includes(panel as PanelId) && !placed.has(panel));
    panels.forEach((panel) => placed.add(panel));
    const active = [saved.layout[id].active, fallback[id].active].find((panel) => panel && panels.includes(panel));
    next[id] = { ...saved.layout[id], panels, active };
  }
  // New panels follow the default's order.
  const order = new Set([...AREAS.flatMap((id) => fallback[id].panels as PanelId[]), ...offered]);
  for (const panel of order) {
    if (!offered.includes(panel) || placed.has(panel) || saved.known.includes(panel) || opensOnRequest(panel, onRequest)) continue;
    const home = AREAS.find((id) => fallback[id].panels.includes(panel)) ?? homeOf(panel);
    next[home] = { ...next[home], panels: [...next[home].panels, panel] };
  }
  // Where the saved layout doesn't say, the default's front tab leads.
  for (const id of AREAS) {
    const { panels, active } = next[id];
    const front = fallback[id].active && panels.includes(fallback[id].active) ? fallback[id].active : panels[0];
    next[id] = { ...next[id], active: active ?? front };
  }
  return next;
}

/** Keep the new layout and the slots of open plugin panels that are temporarily unavailable. */
export function keepLayout(saved: SavedLayout | undefined, next: Layout, offered: readonly PanelId[]): SavedLayout {
  const accountedFor = new Set<string>([...offered, ...AREAS.flatMap((id) => next[id].panels)]);
  const layout = { ...next };
  for (const id of AREAS) {
    const panels = [...next[id].panels];
    for (const [index, panel] of saved?.layout[id].panels.entries() ?? []) {
      if (typeof panel !== "string" || !panel.startsWith("plugin:") || accountedFor.has(panel)) continue;
      panels.splice(index, 0, panel);
      accountedFor.add(panel);
    }
    layout[id] = { ...next[id], panels };
  }
  return { layout, known: [...new Set([...(saved?.known ?? []), ...offered])] };
}
