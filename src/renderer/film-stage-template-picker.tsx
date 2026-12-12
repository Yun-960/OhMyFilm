import { useState } from "react";
import { FILM_STAGE_MAX_OBJECTS } from "../shared/film-stage.js";
import { language, t } from "./i18n.js";
import { Box } from "./icons.js";
import { stageTemplateAssets, stageTemplates, type StageTemplate, type StageTemplateCategory } from "./film-stage-templates.js";
import { Alert, Button, Dialog, Field, Input } from "./ui/index.js";

export type StageTemplateDestination = "current" | "merge" | "new";
const CATEGORIES: StageTemplateCategory[] = ["modern", "period", "exterior"];

export function FilmStageTemplatePicker({ stageObjectCount, canApplyCurrent, canCreateScene, onClose, onApply }: {
  stageObjectCount: number;
  canApplyCurrent: boolean;
  canCreateScene: boolean;
  onClose: () => void;
  onApply: (template: StageTemplate, destination: StageTemplateDestination) => void;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<StageTemplateCategory | "all">("all");
  const [selectedId, setSelectedId] = useState(stageTemplates[0]?.id);
  const [replace, setReplace] = useState(false);
  const locale = language === "zh-CN" ? "zh" : "en";
  const needle = query.trim().toLocaleLowerCase();
  const prefix = "filmWorkspace.stage.templates";
  const filtered = stageTemplates.filter((item) => (category === "all" || item.category === category) &&
    [item.title.en, item.title.zh, item.description.en, item.description.zh].some((part) => part.toLocaleLowerCase().includes(needle)));
  const selected = filtered.find((item) => item.id === selectedId) ?? filtered[0];
  const hasStage = stageObjectCount > 0;
  const mergeFits = Boolean(selected && stageObjectCount + selected.objects.length <= FILM_STAGE_MAX_OBJECTS);
  const destination: StageTemplateDestination = canApplyCurrent && (!hasStage || replace) ? "current" : "new";
  const canApply = destination === "current" ? canApplyCurrent : canCreateScene;
  const action = destination === "current" ? hasStage ? "replace" : "apply" : "create";

  return <Dialog open size="lg" title={t(`${prefix}.title`)} onClose={onClose} footer={<>
    <Button onClick={onClose}>{t("common.cancel")}</Button>
    {hasStage && canApplyCurrent ? <Button disabled={!mergeFits} onClick={() => { if (selected) onApply(selected, "merge"); }}>{t(`${prefix}.merge`)}</Button> : null}
    <Button variant={replace ? "danger" : "primary"} disabled={!selected || !canApply} onClick={() => { if (selected) onApply(selected, destination); }}>
      {t(`${prefix}.${action}`)}
    </Button>
  </>}>
    <div className="film-form-row">
      <Field label={t(`${prefix}.search`)}>{(props) => <Input {...props} type="search" value={query} onChange={(event) => setQuery(event.target.value)} />}</Field>
      <Field label={t(`${prefix}.category`)}>{(props) => <select {...props} value={category} onChange={(event) => setCategory(event.target.value as typeof category)}>
        <option value="all">{t(`${prefix}.all`)}</option>
        {CATEGORIES.map((item) => <option value={item} key={item}>{t(`${prefix}.categories.${item}`)}</option>)}
      </select>}</Field>
    </div>
    {filtered.length ? <ul className="film-stage-library-grid film-stage-template-grid" aria-label={t(`${prefix}.title`)}>
      {filtered.map((item) => {
        const preview = stageTemplateAssets.get(item.hero)?.thumbnailUrl;
        return <li key={item.id}><button type="button" className="film-stage-library-item" aria-pressed={selected?.id === item.id}
          aria-label={item.title[locale]} onClick={() => setSelectedId(item.id)}>
          <span className="film-stage-library-thumb">{preview ? <img src={preview} alt="" loading="lazy" /> : <Box size="md" />}</span>
          <strong>{item.title[locale]}</strong>
          <span>{t(`${prefix}.categories.${item.category}`)}</span>
        </button></li>;
      })}
    </ul> : <p role="status">{t(`${prefix}.empty`)}</p>}
    {selected ? <div className="film-stage-template-details">
      <strong>{selected.title[locale]}</strong>
      <p>{selected.description[locale]}</p>
      <p>{t(`${prefix}.objectCount`, { count: selected.objects.length })}</p>
      {selected.componentModel ? <p>{t(`${prefix}.componentCount`, { count: selected.componentModel.nodeNames.length })}</p> : null}
      {hasStage && canApplyCurrent && !mergeFits ? <p>{t("filmWorkspace.stage.objectLimit", { count: FILM_STAGE_MAX_OBJECTS })}</p> : null}
    </div> : null}
    {hasStage && canApplyCurrent ? <label className="film-stage-template-replace">
      <input type="checkbox" checked={replace} onChange={(event) => setReplace(event.target.checked)} />
      <span>{t(`${prefix}.replaceConfirm`)}</span>
    </label> : null}
    {!canApply ? <Alert tone="info" title={t(`${prefix}.projectLimit`)} /> : null}
  </Dialog>;
}
