import { describe, expect, it } from "vitest";
import { appendSystemPromptForProject } from "../src/daemon/agent-prompts.js";

function prompt(project: Parameters<typeof appendSystemPromptForProject>[0]): string {
  return appendSystemPromptForProject(project).join("\n\n");
}

describe("OhMyFilm Studio system prompt", () => {
  it("preserves shared interaction guidance for every project type", () => {
    for (const type of ["film", "general", "asset-canvas"] as const) {
      const text = prompt({ type });

      expect(text).toContain("brief commentary update before the first tool call");
      expect(text).toContain("update_plan");
      expect(text).toContain("Do not create or change files for casual conversation");
      expect(text).toContain("do not revert changes you did not make");
      expect(text).toContain("relevant boards/documents before canvas, design or asset work");
      expect(text).not.toContain("may be empty");
    }
  });

  it("gives film agents the production skill and preserves selected takes", () => {
    const text = prompt({ type: "film" });
    expect(text).toContain("ohmyfilm-production");
    expect(text).toContain("save_film_storyboard");
    expect(text).toContain("selected takes");
    expect(text).toContain("paid generation within the requested scope");
  });

  it("explains how an explicitly referenced design revision should be used", () => {
    const text = prompt({ type: "general" });

    expect(text).toContain("explicitly referenced document snapshots");
    expect(text).toContain("canvas/AGENTS.md");
    expect(text).toContain("read/edit/write");
    expect(text).toContain("canvas_check");
    expect(text).toContain("Read actual image files");
    expect(text).toContain("Editing a prompt or reference does not request generation");
    expect(text).toContain("For Canvas generation progress and failed jobs, use list_canvas_jobs.");
    expect(text).toContain("resume_canvas_job");
    expect(text).toContain("trim_film_video");
    expect(text).toContain("crop_film_video");
  });
});
