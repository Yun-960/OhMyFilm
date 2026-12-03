import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pluginSkillFolders } from "../src/daemon/plugin-runtime.js";
import { stageSkills } from "../src/daemon/agent-runtimes/skills.js";
import { PluginServices } from "../src/daemon/plugin-services.js";

const directories: string[] = [];
const services: PluginServices[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function studioSkills() {
  const directory = await mkdtemp(path.join(tmpdir(), "studio-runtime-"));
  directories.push(directory);
  const bundled = path.join(directory, "bundled");
  for (const [name, displayName, projectType] of [
    ["camera-notes", "Camera Notes", "film"],
    ["research-notes", "Research Notes", "general"],
  ] as const) {
    const root = path.join(bundled, name);
    await mkdir(path.join(root, ".ohmygame-plugin"), { recursive: true });
    await mkdir(path.join(root, "skills", name), { recursive: true });
    await writeFile(path.join(root, ".ohmygame-plugin", "plugin.json"), JSON.stringify({
      id: `ohmygame/${name}`, version: "1.0.0", engines: { "ohmygame-api": "^2.0.0" },
      displayName, description: displayName, appliesTo: [projectType],
      contributes: { skills: "./skills/" },
    }));
    await writeFile(path.join(root, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: ${displayName}.\n---\n\nWrite project notes.\n`);
  }
  const service = new PluginServices({
    directory: path.join(directory, "store"),
    bundled,
    bundledOff: ["ohmygame/camera-notes"],
  });
  services.push(service);
  await service.ready();
  return { service, directory };
}

describe("plugin runtime", () => {
  it("exposes a film Skill once enabled and keeps it out of other project types", async () => {
    const { service } = await studioSkills();
    expect(await service.everyProjectSkills({ type: "film" })).toEqual([]);
    await service.setEveryProject("ohmygame/camera-notes", true);
    expect(await service.everyProjectSkills({ type: "film" })).toEqual([
      expect.objectContaining({ pluginDisplayName: "Camera Notes" }),
    ]);
    expect(await service.everyProjectSkills({ type: "general" })).toEqual([
      expect.objectContaining({ pluginDisplayName: "Research Notes" }),
    ]);
    await service.setEveryProject("ohmygame/camera-notes", false);
    expect(await service.everyProjectSkills({ type: "film" })).toEqual([]);
  });

  it("stages the enabled Skills for coding agent CLIs", async () => {
    const { service, directory } = await studioSkills();
    await service.setEveryProject("ohmygame/camera-notes", true);
    const folders = pluginSkillFolders(await service.everyProjectSkills({ type: "film" }));
    expect(await stageSkills(folders, path.join(directory, "staged"))).toEqual(["camera-notes"]);
  });
});
