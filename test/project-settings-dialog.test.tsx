// @vitest-environment happy-dom
import path from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectState } from "../src/shared/contracts.js";
const setProjectAppearance = vi.fn<(id: string, appearance: object) => Promise<ProjectState>>();
const getCheckpointHistory = vi.fn<(...args: unknown[]) => Promise<{ bytes: number; removableBytes?: number; turns?: number }>>();
const clearCheckpointHistory = vi.fn<(...args: unknown[]) => Promise<void>>();
const getFileHistorySettings = vi.fn(async () => ({ autoClearDays: 0 }));
const setFileHistorySettings = vi.fn(async (autoClearDays: number) => ({ autoClearDays }));
vi.doMock(path.resolve("src/renderer/api.ts"), () => ({
  getProjectCover: vi.fn(async () => undefined),
  getProjectCoverState: vi.fn(async () => ({ mode: "auto" })),
  getProjectLogo: vi.fn(async () => undefined),
  getCheckpointHistory,
  clearCheckpointHistory,
  getFileHistorySettings,
  setFileHistorySettings,
  setProjectAppearance,
  setProjectCover: vi.fn(),
  setProjectCoverMode: vi.fn(),
  setProjectLogo: vi.fn(),
}));
const { ProjectGeneralSettings } =
  await import("../src/renderer/project-appearance-settings.js");
const { ProjectSettings } = await import("../src/renderer/project-settings.js");
const { FileHistoryAutoClear } = await import("../src/renderer/project-file-history.js");

describe("the project's settings", () => {
  const project = { id: "named", name: "Old name", type: "web-game", updatedAt: new Date(0).toISOString(), workspacePath: "/tmp/named" } as ProjectState;
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.clearAllMocks();
    getCheckpointHistory.mockResolvedValue({ bytes: 0 });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  const type = (value: string) => act(async () => {
    const input = host.querySelector<HTMLInputElement>("input:not([type=file])")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const general = (onRename: (name: string) => void, shown = project) => act(async () => root.render(createElement(ProjectGeneralSettings, { project: shown, onRename })));
  const closeTab = () => act(async () => root.render(null));

  it("saves an edited name as the settings close", async () => {
    const onRename = vi.fn();
    await general(onRename);
    await type("  New name ");
    expect(onRename).not.toHaveBeenCalled();
    await closeTab();
    expect(onRename).toHaveBeenCalledWith("New name");
    expect(onRename).toHaveBeenCalledTimes(1);
  });

  it("leaves an empty or unedited name alone, and a name the project got meanwhile", async () => {
    const onRename = vi.fn();
    await general(onRename);
    await type("   ");
    await closeTab();
    await general(onRename);
    await general(onRename, { ...project, name: "Space gardener" });
    await closeTab();
    expect(onRename).not.toHaveBeenCalled();
  });

  it("saves a chosen icon and the template cover at once", async () => {
    vi.mocked(setProjectAppearance).mockImplementation(async (_id, appearance) => ({ ...project, appearance }));
    await general(() => {});
    const radio = (name: string) => host.querySelector<HTMLButtonElement>(`[role="radio"][aria-label="${name}"]`)!;
    // The default icons stay folded until asked for.
    expect(radio("Rocket")).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>(".project-appearance-library-toggle")!.click());
    await act(async () => radio("Rocket").click());
    expect(setProjectAppearance).toHaveBeenLastCalledWith(project.id, { icon: "rocket" });
    expect(radio("Rocket").getAttribute("aria-checked")).toBe("true");
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((button) => button.textContent === "Template")!.click());
    expect(setProjectAppearance).toHaveBeenLastCalledWith(project.id, { icon: "rocket", cover: "template" });
  });

  it("shows what the file history takes, and clears older history only after saying what that takes", async () => {
    getCheckpointHistory.mockResolvedValue({ bytes: 19133 });
    await general(() => {});
    const section = host.querySelector<HTMLElement>(".project-file-history")!;
    const free = section.querySelector<HTMLButtonElement>("button")!;
    expect(section.textContent).toContain("19 KB used");
    expect(free.disabled).toBe(false);

    // What the choice would free is read before the clear can be chosen.
    getCheckpointHistory.mockImplementation(async (_id, before) => before === undefined ? { bytes: 19133 } : { bytes: 19133, removableBytes: 15360, turns: 12 });
    const dialog = () => document.querySelector<HTMLElement>(".ui-dialog-sm")!;
    const clear = () => [...dialog().querySelectorAll<HTMLButtonElement>(".ui-dialog-footer button")].at(-1)!;
    await act(async () => free.click());
    expect(getCheckpointHistory).toHaveBeenLastCalledWith(project.id, expect.any(Number));
    expect(dialog().textContent).toContain("12turns lose Undo");
    expect(dialog().textContent).toContain("15 KBfreed");
    expect(dialog().textContent).toContain("can't be reversed");
    expect(clear().textContent).toBe("Clear 15 KB");
    expect(clear().disabled).toBe(false);
    expect(clearCheckpointHistory).not.toHaveBeenCalled();
    await act(async () => clear().click());
    expect(clearCheckpointHistory).toHaveBeenCalledWith(project.id, expect.any(Number));
    // The size is read again, and the dialog is gone.
    expect(getCheckpointHistory).toHaveBeenLastCalledWith(project.id);
    expect(dialog()).toBeNull();

    // Nothing to remove leaves the clear off, and so does a project without file history.
    getCheckpointHistory.mockImplementation(async (_id, before) => before === undefined ? { bytes: 19133 } : { bytes: 19133, removableBytes: 0, turns: 0 });
    await act(async () => free.click());
    expect(clear().textContent).toBe("Nothing to clear");
    expect(clear().disabled).toBe(true);

    // A custom date is picked on a calendar that opens over the dialog, up to today, and clears from that day's midnight.
    const custom = [...dialog().querySelectorAll<HTMLButtonElement>("[role=radio]")].find((button) => button.textContent === "Custom")!;
    await act(async () => custom.click());
    const calendar = () => document.querySelector<HTMLElement>(".project-file-history-popover");
    const days = [...calendar()!.querySelectorAll<HTMLButtonElement>(".project-file-history-calendar-grid button")];
    const start = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    expect(days.find((button) => button.getAttribute("aria-pressed") === "true")?.textContent).toBe(String(start.getDate()));
    const today = new Date();
    const sameMonth = start.getMonth() === today.getMonth();
    expect(days.filter((button) => button.disabled).length).toBe(sameMonth ? days.length - today.getDate() : 0);
    await act(async () => days[0]!.click());
    expect(getCheckpointHistory).toHaveBeenLastCalledWith(project.id, new Date(start.getFullYear(), start.getMonth(), 1).getTime());
    // The calendar closes, and the choice names the date.
    expect(calendar()).toBeNull();
    expect(custom.textContent).not.toBe("Custom");
  });

  it("asks before clearing the file history automatically, and the project says that it is", async () => {
    await act(async () => root.render(createElement(FileHistoryAutoClear)));
    const select = host.querySelector<HTMLButtonElement>('button[aria-label="Clear old history automatically"]')!;
    expect(select.textContent).toContain("Off");
    const choose = async (label: string) => {
      await act(async () => select.click());
      await act(async () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent === label)!.click());
    };
    const dialog = () => document.querySelector<HTMLElement>(".ui-dialog-sm");
    const footer = () => [...dialog()!.querySelectorAll<HTMLButtonElement>(".ui-dialog-footer button")];
    // Turning it on asks first, and nothing changes until it is confirmed.
    await choose("30 days");
    expect(dialog()!.textContent).toContain("older than 30 days");
    await act(async () => footer()[0]!.click());
    expect(dialog()).toBeNull();
    expect(setFileHistorySettings).not.toHaveBeenCalled();
    await choose("30 days");
    await act(async () => footer().at(-1)!.click());
    expect(setFileHistorySettings).toHaveBeenCalledWith(30);
    expect(select.textContent).toContain("30 days");
    // Keeping more needs no confirmation; keeping less asks again.
    await choose("1 year");
    expect(dialog()).toBeNull();
    expect(setFileHistorySettings).toHaveBeenLastCalledWith(365);
    await choose("7 days");
    expect(dialog()).not.toBeNull();

    getFileHistorySettings.mockResolvedValueOnce({ autoClearDays: 7 });
    await general(() => {});
    expect(host.querySelector(".project-file-history")!.textContent).toContain("older than 7 days is cleared automatically");
  });

  it("leaves the clear off for a project without file history", async () => {
    await general(() => {});
    const section = host.querySelector<HTMLElement>(".project-file-history")!;
    expect(section.textContent).toContain("0 B used");
    expect(section.querySelector<HTMLButtonElement>("button")!.disabled).toBe(true);
  });

  it("opens the project's appearance and file history and can be dismissed", async () => {
    const onClose = vi.fn();
    await act(async () => root.render(createElement(ProjectSettings, { project, onRename: () => {}, onClose })));
    const dialog = document.querySelector<HTMLElement>(".project-settings")!;
    expect(dialog.querySelector(".project-appearance")).not.toBeNull();
    expect(dialog.querySelector(".project-file-history")).not.toBeNull();
    await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
