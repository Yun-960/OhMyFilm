import { assembleStageTemplate as assemble, availableStageTemplates, type StageTemplate } from "../shared/film-stage-templates.js";
import { bundledStageAssets } from "./film-stage-library-catalog.js";

export { stageTemplateModelIds, type StageTemplate, type StageTemplateCategory } from "../shared/film-stage-templates.js";

export const stageTemplateAssets = new Map(bundledStageAssets.map((asset) => [asset.id, asset]));
export const stageTemplates = availableStageTemplates(stageTemplateAssets);

export function assembleStageTemplate(template: StageTemplate, paths: ReadonlyMap<string, string>, locale: "en" | "zh") {
  return assemble(template, paths, locale, stageTemplateAssets);
}
