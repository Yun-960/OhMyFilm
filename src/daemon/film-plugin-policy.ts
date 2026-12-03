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
