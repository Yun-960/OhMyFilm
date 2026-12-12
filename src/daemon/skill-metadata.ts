import { parse as parseYaml } from "yaml";

export interface SkillMetadata {
  name?: string;
  description?: string;
  displayName?: string;
  version?: string;
}

export function parseSkillMetadata(content: string): SkillMetadata {
  const frontmatter = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:[ \t]*\r?\n|$)/.exec(content)?.[1];
  if (!frontmatter) return {};
  const value = parseYaml(frontmatter, { maxAliasCount: 0 });
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const metadata = value as Record<string, unknown>;
  const details = metadata.metadata && typeof metadata.metadata === "object" && !Array.isArray(metadata.metadata)
    ? metadata.metadata as Record<string, unknown> : {};
  const displayName = nonemptyString(details.displayName) ?? nonemptyString(metadata.displayName);
  const version = nonemptyString(details.version) ?? nonemptyString(metadata.version);
  return {
    ...(nonemptyString(metadata.name) ? { name: nonemptyString(metadata.name) } : {}),
    ...(nonemptyString(metadata.description) ? { description: nonemptyString(metadata.description) } : {}),
    ...(displayName ? { displayName } : {}),
    ...(version ? { version } : {}),
  };
}

function nonemptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
