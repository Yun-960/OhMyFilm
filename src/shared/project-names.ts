import type { ProjectType } from "./contracts.js";

export function defaultProjectName(type: ProjectType): string {
  if (type === "film") return "Untitled film";
  if (type === "asset-canvas") return "Untitled asset canvas";
  return "Untitled project";
}
