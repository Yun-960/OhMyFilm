import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export async function writeStudioPlugin(root: string, name: string, fields: Record<string, unknown> = {}): Promise<string> {
  await mkdir(path.join(root, ".ohmygame-plugin"), { recursive: true });
  await mkdir(path.join(root, "skills", name), { recursive: true });
  await writeFile(path.join(root, "skills", name, "SKILL.md"),
    `---\nname: ${name}\ndescription: Help with film production.\n---\n\nWrite production notes.\n`);
  await writeFile(path.join(root, ".ohmygame-plugin", "plugin.json"), JSON.stringify({
    id: `ohmygame/${name}`,
    version: "1.0.0",
    engines: { "ohmygame-api": "^2.0.0" },
    displayName: "Studio Tools",
    description: "Production tools for a film studio.",
    contributes: { skills: "./skills/" },
    ...fields,
  }));
  return root;
}
