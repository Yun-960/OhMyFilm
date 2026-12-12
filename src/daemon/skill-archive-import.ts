import { mkdir, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { isPluginVersion, PLUGIN_ARCHIVE_MAX_BYTES, PLUGIN_ARCHIVE_MAX_ENTRIES, PLUGIN_SKILL_CONTENT_MAX_BYTES } from "../shared/plugins.js";
import { extractArchive, type ArchiveExtractionFailure } from "./archive-extraction.js";
import { packageSkills, PluginConversionError, skillName } from "./plugin-conversion.js";
import { parseSkillMetadata } from "./skill-metadata.js";

const DOCUMENT_EXTENSIONS = new Set([".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".csv", ".tsv", ".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const PACKAGE_FILENAMES = new Set(["package.json", "plugin.json", "team.json"]);
const NOTICE_FILENAME = /^(?:licen[cs]e|notice|readme|copying)$/i;
const INVALID_WINDOWS_SEGMENT = /[<>:"|?*]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/i;

const ZIP_ISSUES: Record<ArchiveExtractionFailure, string> = {
  "invalid-zip": "This file isn't a valid ZIP archive.", unreadable: "The ZIP archive couldn't be read.",
  "too-large": "The Skill ZIP exceeds the plugin archive limit.", "invalid-path": "The Skill ZIP contains an unsafe path.",
  "symbolic-link": "The Skill ZIP contains a symbolic link.", "duplicate-path": "The Skill ZIP contains duplicate or conflicting paths.",
};

interface SkillArchiveSource {
  root: string;
  name: string;
  description: string;
  displayName?: string;
  version?: string;
  omitted: string[];
  text: string;
}

/** Converts a local Skill archive into the same inert package reviewed by the Add dialog. */
export async function importSkillArchive(archive: string, folder: string): Promise<string> {
  const { root, name, description, version, displayName = name } = await extractSkillArchive(archive, folder);
  const target = path.join(folder, "package");
  await packageSkills({ root, manifest: {
    name, description, skills: "SKILL.md", ...(version && isPluginVersion(version) ? { version } : {}),
    interface: { displayName: displayName.slice(0, 100), shortDescription: description.slice(0, 300) },
  } }, target, { id: `imported-skills/${name}` });
  return target;
}

/** In a curated migration, copy guidance while recording unsupported assets. */
export async function extractSkillArchive(archive: string, folder: string, guidanceOnly = false): Promise<SkillArchiveSource> {
  const extracted = path.join(folder, "skill-source");
  await mkdir(extracted);
  const skills: string[] = [];
  const omitted: string[] = [];
  const omit = (relative: string): false => {
    if (!relative.endsWith("/")) omitted.push(relative);
    return false;
  };
  await extractArchive(archive, extracted, {
    maxEntries: PLUGIN_ARCHIVE_MAX_ENTRIES, maxBytes: PLUGIN_ARCHIVE_MAX_BYTES,
    error: (reason) => new PluginConversionError(ZIP_ISSUES[reason]),
    include: (relative, entry) => {
      const segments = relative.split("/").filter(Boolean);
      const filename = segments.at(-1)!;
      if (segments[0] === "__MACOSX" || filename === ".DS_Store") return false;
      if (segments.some((segment) => INVALID_WINDOWS_SEGMENT.test(segment) || /[\x00-\x1f]/.test(segment))) {
        throw new PluginConversionError(ZIP_ISSUES["invalid-path"]);
      }
      const mode = entry.externalFileAttributes >>> 16;
      if (guidanceOnly && (mode & 0xf000) === 0xa000) throw new PluginConversionError(ZIP_ISSUES["symbolic-link"]);
      if (segments.some((segment) => segment.startsWith(".") || /^(?:node_modules|__pycache__)$/i.test(segment))) {
        if (guidanceOnly) return omit(relative);
        throw new PluginConversionError("Skill ZIPs can't contain hidden files or bundled plugin code.");
      }
      if (relative.endsWith("/")) return true;
      const isDocument = DOCUMENT_EXTENSIONS.has(path.extname(filename).toLowerCase()) || NOTICE_FILENAME.test(filename);
      const executable = Boolean(mode & 0o111);
      if (PACKAGE_FILENAMES.has(filename.toLowerCase()) || !isDocument || executable) {
        if (guidanceOnly && filename.toLowerCase() !== "skill.md") return omit(relative);
        throw new PluginConversionError("Skill ZIPs may contain documentation, data, and raster references. Node, tool, and other executable packages need a native OhMyFilm port.");
      }
      if (filename.toLowerCase() === "skill.md") {
        if (filename !== "SKILL.md" || entry.uncompressedSize > PLUGIN_SKILL_CONTENT_MAX_BYTES) {
          throw new PluginConversionError("The Skill entrypoint must be named SKILL.md and fit the Skill size limit.");
        }
        skills.push(relative);
      }
      return true;
    },
  });
  const [entrypoint, duplicate] = skills;
  const placement = entrypoint?.split("/");
  if (!entrypoint || duplicate || !placement || placement.length > 2 || placement.length === 2 && (await readdir(extracted)).length !== 1) {
    throw new PluginConversionError("Use a Skill ZIP with one SKILL.md at its root or inside one top-level folder.");
  }
  const root = path.dirname(path.join(extracted, entrypoint));
  let metadata: ReturnType<typeof parseSkillMetadata>;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path.join(root, "SKILL.md")));
    metadata = parseSkillMetadata(text);
  } catch {
    throw new PluginConversionError("SKILL.md must be UTF-8 text with valid YAML frontmatter.");
  }
  const name = skillName(metadata.name);
  const description = metadata.description;
  if (!name || !description) throw new PluginConversionError("SKILL.md needs a name and description in its frontmatter.");
  const version = metadata.version?.replace(/^v(?=\d)/, "");
  return { root, name, description, version, displayName: metadata.displayName, omitted: omitted.sort(), text };
}
