import { Film, FolderWithFiles, GalleryWide } from "./icons.js";
import { PROJECT_TYPE_IDS, type ProjectType } from "../shared/contracts.js";
import { t } from "./i18n.js";
export { defaultProjectName } from "../shared/project-names.js";

export interface ProjectTypeOption {
  label: string;
  value: ProjectType;
}


export const PROJECT_TYPES: readonly ProjectTypeOption[] = [
  "film" as const,
  "asset-canvas" as const,
  "general" as const,
].map((value) => ({ value, label: projectTypeLabel(value) }));

export function ProjectTypeIcon({ type, size = 14 }: { type: ProjectType; size?: number }) {
  if (type === "film") return <Film size={size} aria-hidden="true" />;
  if (type === "asset-canvas") return <GalleryWide size={size} aria-hidden="true" />;
  return <FolderWithFiles size={size} aria-hidden="true" />;
}

/** A type's mark where it is chosen: its icon, sized like the other choices' marks. */
export function ProjectTypeMark({ type, size = 20 }: { type: ProjectType; size?: number }) {
  return <span className={`project-type-mark is-${type}`} style={{ width: size, height: size }} aria-hidden="true">
    <ProjectTypeIcon type={type} size={Math.round(size * 0.65)} />
  </span>;
}

/** One line on what the type is for, under its name where it is chosen. */
export function projectTypeDescription(type: ProjectType): string {
  return type === "plugin" ? "" : t(`projectTypeDescription.${workspaceType(type)}`);
}

export function projectTypeLabel(type: ProjectType): string {
  return type === "plugin" ? type : t(`projectType.${workspaceType(type)}`);
}

function workspaceType(type: Exclude<ProjectType, "plugin">): "film" | "asset-canvas" | "general" {
  return type === "film" || type === "asset-canvas" ? type : "general";
}

/** One of the types the app makes projects of itself, rather than a plugin's or a plugin workspace's. */
export function isAppProjectType(value: string): value is (typeof PROJECT_TYPE_IDS)[number] {
  return (PROJECT_TYPE_IDS as readonly string[]).includes(value);
}
