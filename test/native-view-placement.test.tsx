// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { browserViewLayout } from "../src/renderer/native-view-placement.js";

function bounds(element: Element, x: number, y: number, width: number, height: number) {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({ x, y, left: x, top: y, right: x + width, bottom: y + height, width, height, toJSON: () => ({}) });
}
function stage() {
  const parent = document.createElement("div");
  const frame = document.createElement("div");
  parent.append(frame);
  document.body.append(parent);
  bounds(frame, 300, 100, 600, 500);
  return { parent, frame };
}
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("native browser placement", () => {
  it("clips the browser to scrollable ancestors and the renderer viewport", () => {
    const { parent, frame } = stage();
    parent.style.overflowX = "hidden";
    parent.style.overflowY = "auto";
    bounds(parent, 350, 120, 400, 300);
    expect(browserViewLayout(frame, true)).toEqual({ bounds: { x: 350, y: 120, width: 400, height: 300 }, visible: true });
  });
  it.each(["dialog", "alertdialog"])("hides the native view under a modal %s and restores it when closed", (role) => {
    const { frame } = stage();
    const dialog = document.createElement("section");
    dialog.setAttribute("role", role);
    dialog.setAttribute("aria-modal", "true");
    bounds(dialog, 10, 10, 100, 100);
    document.body.append(dialog);
    expect(browserViewLayout(frame, true).visible).toBe(false);
    dialog.remove();
    expect(browserViewLayout(frame, true).visible).toBe(true);
  });
  it("hides for overlapping menus and diagnostics while leaving unrelated popups alone", () => {
    const { frame } = stage();
    const menu = document.createElement("section");
    menu.setAttribute("role", "menu");
    document.body.append(menu);
    bounds(menu, 10, 10, 100, 100);
    expect(browserViewLayout(frame, true).visible).toBe(true);
    bounds(menu, 400, 200, 100, 100);
    expect(browserViewLayout(frame, true).visible).toBe(false);
    menu.style.visibility = "hidden";
    expect(browserViewLayout(frame, true).visible).toBe(true);
    expect(browserViewLayout(frame, false).visible).toBe(false);
  });
});

