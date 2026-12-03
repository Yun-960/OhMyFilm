import { describe, expect, it } from "vitest";
import { defaultProjectName, PROJECT_TYPES, projectTypeLabel } from "../src/renderer/project-types.js";

describe("project types", () => {
  it("keeps the shared labels and display order", () => {
    expect(PROJECT_TYPES).toEqual([
      { label: "Film", value: "film" },
      { label: "Asset Canvas", value: "asset-canvas" },
      { label: "General Workspace", value: "general" },
    ]);
  });

  it("provides labels and default names", () => {
    expect(projectTypeLabel("film")).toBe("Film");
    expect(defaultProjectName("film")).toBe("Untitled film");
    expect(projectTypeLabel("general")).toBe("General Workspace");
    expect(defaultProjectName("general")).toBe("Untitled project");
    expect(defaultProjectName("web-game")).toBe("Untitled project");
  });
});
