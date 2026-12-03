/** Film production imagery for project cards and the new project dialog. */
import film from "../../build/startup.webp";
import general from "./assets/project-types/general.webp";
import assetCanvas from "./assets/project-types/asset-canvas.webp";
import plugin from "./assets/project-types/plugin.webp";

export const TYPE_IMAGES: Readonly<Record<string, string>> = {
  film,
  general,
  "asset-canvas": assetCanvas,
};

export const PLUGIN_TYPE_IMAGE = plugin;
