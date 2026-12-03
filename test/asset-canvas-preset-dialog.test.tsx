// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18next from "i18next";
import type { ProjectCanvasPreset } from "../src/shared/plugins.js";

const previews = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../src/renderer/api.js", () => ({ readProjectPluginCanvasPresetPreview: previews.read }));
const { AssetCanvasPresetDialog } = await import("../src/renderer/asset-canvas-preset-dialog.js");

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:wardrobe", revokeObjectURL: vi.fn() }));
  previews.read.mockReset().mockResolvedValue(new Blob(["GIF89a"], { type: "image/gif" }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  await i18next.changeLanguage("en");
});

const PRESETS: ProjectCanvasPreset[] = [
  { id: "acme/shot-design:wardrobe", plugin: "acme/shot-design", pluginName: "Shot Design", title: "Wardrobe", description: "One character in several costume references", preview: true },
  { id: "acme/shot-design:blocking", plugin: "acme/shot-design", pluginName: "Shot Design", title: "Blocking", description: "Actor and camera blocking" },
  { id: "acme/frames:lighting-reel", plugin: "acme/frames", pluginName: "Frames", title: "Lighting reel" },
];

async function render(pluginPresets: ProjectCanvasPreset[]) {
  const handlers = { onClose: vi.fn(), onSelectPlugin: vi.fn() };
  await act(async () => root.render(<AssetCanvasPresetDialog projectId="p1" pluginPresets={pluginPresets} {...handlers} />));
  return handlers;
}
const button = (text: string) => [...document.body.querySelectorAll("button")].find((item) => item.textContent?.startsWith(text))!;
const card = (label: string) => [...document.body.querySelectorAll("button")].find((item) => item.querySelector("strong")?.textContent === label)!;
const click = (element: HTMLElement) => act(async () => element.click());

it.each(["en", "zh-CN"])("groups each plugin's film presets into a pack, in %s", async (language) => {
  await i18next.changeLanguage(language);
  const zh = language === "zh-CN";
  const handlers = await render(PRESETS);
  expect(document.body.querySelector("h2")?.textContent).toBe(zh ? "素材预设" : "Asset presets");
  expect(document.body.textContent).not.toContain("assetCanvas.");
  expect(document.activeElement).toBe(document.body.querySelector(".canvas-preset-search input"));

  expect([...document.body.querySelectorAll("[role=radio]")].map((item) => item.textContent)).toEqual(["Shot Design", "Frames"]);

  // A plugin's pack is named after it, lists its presets in its order, without a category column.
  await click(button("Shot Design"));
  expect(document.body.querySelector("[role=tablist]")).toBeNull();
  expect([...document.body.querySelectorAll(".canvas-preset-grid strong")].map((item) => item.textContent)).toEqual(["Wardrobe", "Blocking"]);
  // Only presets with a preview are read, from the project's plugin.
  expect(previews.read).toHaveBeenCalledOnce();
  expect(previews.read).toHaveBeenCalledWith("p1", "acme/shot-design:wardrobe", expect.any(AbortSignal));
  expect(card("Wardrobe").querySelector("img")?.getAttribute("src")).toBe("blob:wardrobe");
  expect(card("Blocking").querySelector("img")).toBeNull();
  await click(card("Blocking"));
  expect(handlers.onSelectPlugin).toHaveBeenCalledWith(PRESETS[1]);

  // A search looks through every pack.
  const search = document.body.querySelector<HTMLInputElement>("[data-modal-initial-focus]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "lighting");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect([...document.body.querySelectorAll(".canvas-preset-results h3")].map((item) => item.textContent)).toEqual(["Frames"]);
});

it("shows no pack switch when no plugin offers presets", async () => {
  await render([]);
  expect(document.body.querySelector(".canvas-preset-packs")).toBeNull();
  expect(previews.read).not.toHaveBeenCalled();
});

it("uses the shared modal keyboard behavior and restores focus to the trigger", async () => {
  const trigger = document.createElement("button");
  document.body.append(trigger);
  trigger.focus();
  const { onClose } = await render(PRESETS);
  const search = document.body.querySelector<HTMLInputElement>(".canvas-preset-search input")!;
  expect(document.activeElement).toBe(search);

  await act(async () => search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true })));
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(onClose).toHaveBeenCalledOnce();

  await act(async () => root.render(null));
  expect(document.activeElement).toBe(trigger);
  trigger.remove();
});
