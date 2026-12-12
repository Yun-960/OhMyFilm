import { useState } from "react";
import { FILM_STORYBOARD_MAX_DRAFT_SHOTS, FILM_STORYBOARD_MAX_FOCUS, filmStoryboardFits, type FilmStoryboardDraft, type FilmStoryboardRequest } from "../shared/film-storyboard.js";
import { FILM_MAX_SHOTS, type FilmDocument } from "../shared/film.js";
import { t } from "./i18n.js";
import { Alert, Button, Field, Input, Textarea } from "./ui/index.js";

type StoryboardInputs = Pick<FilmStoryboardRequest, "focus" | "targetSeconds">;

export function FilmStoryboardPanel({ film, dirty, draft, onDraft, onApply }: {
  film: FilmDocument;
  dirty: boolean;
  draft?: FilmStoryboardDraft;
  onDraft: (input: StoryboardInputs) => void;
  onApply: () => void;
}) {
  const [focus, setFocus] = useState("");
  const [seconds, setSeconds] = useState("");
  const maxSeconds = Math.min(FILM_MAX_SHOTS - film.shots.length, FILM_STORYBOARD_MAX_DRAFT_SHOTS) * 30;
  const targetSeconds = Number(seconds);
  const validDuration = !seconds || Number.isInteger(targetSeconds) && targetSeconds >= 1 && targetSeconds <= maxSeconds;
  const hasCapacity = maxSeconds > 0 && film.scenes.length < FILM_MAX_SHOTS;
  const stale = Boolean(draft && (dirty || draft.revision !== film.revision));
  return <details className="film-asset-picker film-storyboard-panel">
    <summary>{t("filmWorkspace.storyboardTeam")}</summary>
    <p>{t("filmWorkspace.storyboardTeamHint")}</p>
    <Field label={t("filmWorkspace.storyboardFocus")}>{(props) => <Textarea {...props} rows={2} maxLength={FILM_STORYBOARD_MAX_FOCUS}
      value={focus} onChange={(event) => setFocus(event.currentTarget.value)} />}</Field>
    <Field label={t("filmWorkspace.storyboardTarget")}>{(props) => <Input {...props} size="sm" type="number" min={1} max={maxSeconds}
      value={seconds} onChange={(event) => setSeconds(event.currentTarget.value)} />}</Field>
    {!film.script.trim() ? <p>{t("filmWorkspace.storyboardNeedsScript")}</p> : null}
    {!hasCapacity ? <p>{t("filmWorkspace.storyboardNoCapacity")}</p> : null}
    {hasCapacity && !validDuration ? <p>{t("filmWorkspace.storyboardDurationRange", { max: maxSeconds })}</p> : null}
    <Button size="sm" disabled={!hasCapacity || !validDuration || !film.script.trim()} onClick={() => onDraft({
      ...(focus.trim() ? { focus: focus.trim() } : {}), ...(seconds ? { targetSeconds } : {}),
    })}>{t("filmWorkspace.storyboardDraftButton")}</Button>
    {draft ? <StoryboardPreview draft={draft} stale={stale} fits={filmStoryboardFits(film, draft)} onApply={onApply} /> : null}
  </details>;
}

function StoryboardPreview({ draft, stale, fits, onApply }: { draft: FilmStoryboardDraft; stale: boolean; fits: boolean; onApply: () => void }) {
  const total = Math.round(10 * draft.shots.reduce((sum, item) => sum + item.durationSeconds, 0)) / 10;
  const shotNumbers = new Map(draft.shots.map((item, index) => [item.id, index + 1]));
  return <section className="film-storyboard-preview" aria-label={t("filmWorkspace.storyboardDraftPreview")}>
    <div className="film-section-heading"><h4>{t("filmWorkspace.storyboardDraftPreview")}</h4></div>
    <p>{t("filmWorkspace.storyboardModel", { name: draft.model.name, provider: draft.model.providerName })}</p>
    <strong>{t("filmWorkspace.storyboardDirector")}</strong>
    <p>{draft.direction.brief}</p>
    {draft.direction.continuity.length ? <details>
      <summary>{t("filmWorkspace.storyboardContinuity")}</summary>
      <ul>{draft.direction.continuity.map((note, index) => <li key={index}>{note}</li>)}</ul>
    </details> : null}
    {draft.direction.questions.length ? <>
      <strong>{t("filmWorkspace.storyboardQuestions")}</strong>
      <ul>{draft.direction.questions.map((note, index) => <li key={index}>{note}</li>)}</ul>
    </> : null}
    <strong>{t("filmWorkspace.storyboardWriter")}</strong>
    <p>{draft.targetSeconds !== undefined
      ? t("filmWorkspace.storyboardTargetComparison", { total, target: draft.targetSeconds })
      : t("filmWorkspace.storyboardEstimatedDuration", { total })}</p>
    {draft.scenes.map((scene) => <details key={scene.id}>
      <summary>{scene.title}</summary>
      <p>{scene.summary}</p>
      <ul>{draft.shots.filter((item) => item.sceneId === scene.id).map((item) => <li key={item.id}>
        <strong>{t("filmWorkspace.storyboardShotTitle", { number: shotNumbers.get(item.id) ?? 1, title: item.title, duration: item.durationSeconds })}</strong>
        <p>{item.prompt}</p>
        {item.subtitle ? <p>{t("filmWorkspace.storyboardCaption", { caption: item.subtitle })}</p> : null}
      </li>)}</ul>
    </details>)}
    <strong>{t("filmWorkspace.storyboardReviewer")}</strong>
    <p>{draft.review.summary}</p>
    {draft.review.findings.length ? <ul>{draft.review.findings.map((finding, index) => <li key={index}>
      <strong>{t(finding.severity === "required" ? "filmWorkspace.storyboardReviewRequired" : "filmWorkspace.storyboardReviewSuggestion")}</strong>
      {finding.shotNumber ? <span> · {t("filmWorkspace.newShot", { count: finding.shotNumber })}</span> : null}
      <p>{finding.issue}</p><p>{finding.recommendation}</p>
    </li>)}</ul> : null}
    {stale ? <Alert title={t("filmWorkspace.storyboardStale")} tone="info" /> : null}
    <Button size="sm" variant="primary" disabled={stale || !fits} onClick={onApply}>{t("filmWorkspace.storyboardAppend")}</Button>
  </section>;
}
