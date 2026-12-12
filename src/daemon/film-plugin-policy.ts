// These upstream packages contain the former game studio features. Existing
// packages and project pins can stay on disk without activating in the studio.
const RETIRED_PLUGINS = new Set([
  "muxi0930/pixel-preview",
  "ohmygame/aseprite",
  "ohmygame/blender",
  "ohmygame/claude-code-game-studios",
  "ohmygame/cocos-creator",
  "ohmygame/douyin-minigame",
  "ohmygame/game-studio",
  "ohmygame/game-tests",
  "ohmygame/godot",
  "ohmygame/level-editor",
  "ohmygame/pixel-sprites",
  "ohmygame/pixelfx",
  "ohmygame/pixellab",
  "ohmygame/taptap",
  "ohmygame/taptap-maker",
  "ohmygame/tiled",
  "ohmygame/unity",
  "ohmygame/unreal-engine",
  "ohmygame/web-game-studio",
  "ohmygame/wechat-minigame",
  "xiaoyu-hub/dora",
]);

export function studioPluginAvailable(id: string): boolean {
  return !RETIRED_PLUGINS.has(id);
}

// Different source packages can contribute the same studio workflow. Keep
// the original IDs addressable for saved project choices and conversations.
const SKILL_ALIASES = new Map<string, string>([
  ["ohmygame/film-comic-production", "toonflow-local/script-writing-studio"],
  ["toonflow-local/workflow-shanmao-batch-generate", "toonflow-local/workflow-batch-generate-node"],
  ["toonflow-local/workflow-batch-run", "toonflow-local/workflow-batch-generate-node"],
  ["toonflow-local/workflow-face-shield-node", "toonflow-local/workflow-face-shield"],
  ["toonflow-local/workflow-director3d-node", "ohmygame/film-3d-director"],
]);

/** A project's active choice wins over an inactive equivalent. Otherwise use the primary entry when present. */
export function preferredStudioSkillPluginIds(ids: Iterable<string>, active?: ReadonlySet<string>): Set<string> {
  const entries = new Map<string, string>();
  for (const id of ids) {
    const primary = SKILL_ALIASES.get(id) ?? id;
    const previous = entries.get(primary);
    const isActive = active?.has(id);
    if (!previous || (isActive && !active?.has(previous)) || (id === primary && isActive === active?.has(previous))) {
      entries.set(primary, id);
    }
  }
  return new Set(entries.values());
}
