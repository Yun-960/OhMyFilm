import { useEffect, useRef, useState } from "react";
import { AUDIO_KINDS, type AudioKind } from "../shared/audio.js";
import type { ModelRef, WorkspaceFile } from "../shared/contracts.js";
import { FILM_MAX_CANDIDATES, FILM_MAX_SHOTS, isFilmMediaKind, type FilmCandidate, type FilmDocument, type FilmExportResult, type FilmShot } from "../shared/film.js";
import { mediaFileInfo } from "../shared/media-files.js";
import { getWorkspaceAsset, listAudioModelCatalog, listImageModelCatalog, listVideoModelCatalog, listWorkspaceFiles, MODELS_CHANGED_EVENT, uploadProjectMedia } from "./api.js";
import { attachFilmMedia, exportFilm, generateFilmMedia, getFilm, resumeFilmMedia, type GenerateFilmMedia } from "./film-api.js";
import { filmErrorMessage, useFilmDocument } from "./film-document.js";
import { FilmPlayback } from "./film-playback.js";
import { ArrowDown, ArrowUp, Download, Plus, RefreshCw, Trash2, Upload, X } from "./icons.js";
import { t } from "./i18n.js";
import { downloadAssetBlob } from "./media-assets.js";
import { Alert, Button, Field, IconButton, Input, Loading, Textarea } from "./ui/index.js";
import { useWorkspaceAssetUrl } from "./use-workspace-asset-url.js";
import "./film-workspace.css";

type MediaKind = FilmCandidate["kind"];
const MEDIA_KINDS = ["image", "video", "audio"] as const;
const AUDIO_LABELS = { speech: "speech", music: "music", "sound-effect": "soundEffect" } as const;
const SELECTED_CANDIDATE = { image: "selectedImageId", video: "selectedVideoId", audio: "selectedAudioId" } as const;

interface FilmWorkspaceProps {
  projectId: string;
  workspaceRevision?: number;
  onAssetsChanged?: () => void;
}

export function FilmWorkspace(props: FilmWorkspaceProps) {
  return <FilmEditor key={props.projectId} {...props} />;
}

function FilmEditor({ projectId, workspaceRevision, onAssetsChanged }: FilmWorkspaceProps) {
  const { film, apply, refreshUnchanged, edit, dirty, loading, saving, loadError, saveError, reload, flush } = useFilmDocument(projectId);
  const [sceneId, setSceneId] = useState<string>();
  const [shotId, setShotId] = useState<string>();
  const [assetFiles, setAssetFiles] = useState<WorkspaceFile[]>([]);
  const [assetsError, setAssetsError] = useState<string>();
  const [notice, setNotice] = useState<{ message: string; error?: string }>();
  const [operation, setOperation] = useState<{ label: string; cancelable: boolean }>();
  const [output, setOutput] = useState<FilmExportResult>();
  const activeOperation = useRef<AbortController>(undefined);
  const observedWorkspaceRevision = useRef(workspaceRevision);
  const scene = film?.scenes.find((item) => item.id === sceneId) ?? film?.scenes[0];
  const sceneShots = film?.shots.filter((item) => item.sceneId === scene?.id) ?? [];
  const shot = sceneShots.find((item) => item.id === shotId) ?? sceneShots[0];
  const ready = Boolean(film?.shots.length && film.shots.every((item) => item.candidates.some(
    (candidate) => candidate.id === item.selectedVideoId && candidate.kind === "video",
  )));

  useEffect(() => () => activeOperation.current?.abort(), []);

  useEffect(() => {
    if (!film || dirty || loading || operation) return;
    const opened = film;
    const controller = new AbortController();
    let refreshing = false;
    function refresh() {
      if (refreshing) return;
      refreshing = true;
      void getFilm(projectId, controller.signal).then((current) => {
        if (!controller.signal.aborted && !activeOperation.current && refreshUnchanged(current, opened)) {
          observedWorkspaceRevision.current = workspaceRevision;
        }
      }).catch(() => {}).finally(() => { refreshing = false; });
    }
    if (workspaceRevision !== observedWorkspaceRevision.current) refresh();
    const timer = film.jobs?.some((job) => job.status === "running") ? window.setInterval(refresh, 1600) : undefined;
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [dirty, film, loading, operation, projectId, refreshUnchanged, workspaceRevision]);

  async function run(
    label: string,
    action: (current: FilmDocument, signal: AbortSignal) => Promise<void>,
    cancelable = true,
  ) {
    if (activeOperation.current) return;
    const controller = new AbortController();
    activeOperation.current = controller;
    setOperation({ label, cancelable });
    setNotice(undefined);
    try {
      const current = await flush();
      if (current && !controller.signal.aborted) await action(current, controller.signal);
      if (controller.signal.aborted) setNotice({ message: t("filmWorkspace.canceled") });
    } catch (error) {
      setNotice(controller.signal.aborted
        ? { message: t("filmWorkspace.canceled") }
        : { message: t("filmWorkspace.actionFailed"), error: filmErrorMessage(error) });
    } finally {
      activeOperation.current = undefined;
      setOperation(undefined);
    }
  }

  function selectScene(id: string) {
    setSceneId(id);
    setShotId(undefined);
  }

  function addScene() {
    const id = crypto.randomUUID();
    edit((current) => ({ ...current, scenes: [...current.scenes, {
      id, title: t("filmWorkspace.newScene", { count: current.scenes.length + 1 }), summary: "",
    }] }));
    selectScene(id);
  }

  function addShot() {
    if (!scene) return;
    const id = crypto.randomUUID();
    edit((current) => ({ ...current, shots: [...current.shots, {
      id, sceneId: scene.id, title: t("filmWorkspace.newShot", { count: current.shots.length + 1 }),
      prompt: "", durationSeconds: 5, candidates: [],
    }] }));
    setShotId(id);
  }

  function editScene(patch: { title?: string; summary?: string }) {
    edit((current) => ({
      ...current,
      scenes: current.scenes.map((item) => item.id === scene?.id ? { ...item, ...patch } : item),
    }));
  }

  function editShot(patch: Partial<FilmShot>) {
    edit((current) => ({
      ...current,
      shots: current.shots.map((item) => item.id === shot?.id ? { ...item, ...patch } : item),
    }));
    if (shot && patch.sceneId && patch.sceneId !== shot.sceneId) {
      setSceneId(patch.sceneId);
      setShotId(shot.id);
    }
  }

  function moveShot(index: number, offset: -1 | 1) {
    edit((current) => {
      const shots = [...current.shots];
      const destination = index + offset;
      if (!shots[index] || !shots[destination]) return current;
      [shots[index], shots[destination]] = [shots[destination], shots[index]];
      return { ...current, shots };
    });
  }

  async function refreshAssets() {
    setAssetsError(undefined);
    try {
      setAssetFiles((await listWorkspaceFiles(projectId)).filter((item) => isFilmMediaKind(item.mediaType)));
    } catch (error) {
      setAssetsError(filmErrorMessage(error));
    }
  }

  function assetsChanged() {
    onAssetsChanged?.();
    void refreshAssets();
  }

  function attach(path: string, file?: File) {
    if (!shot) return;
    const media = file && mediaFileInfo(file.name);
    if (file && (!media || !isFilmMediaKind(media.mediaType))) {
      setNotice({ message: t("filmWorkspace.invalidMedia"), error: file.name });
      return;
    }
    void run(t("filmWorkspace.attaching"), async (current) => {
      const address = file && media ? (await uploadProjectMedia(projectId, file, media.contentType)).path : path;
      if (file) assetsChanged();
      apply(await attachFilmMedia(projectId, current.revision, shot.id, address));
    }, false);
  }

  function updateGeneration(label: string, execute: (revision: number, signal: AbortSignal) => Promise<FilmDocument>) {
    void run(label, async (current, signal) => {
      try {
        apply(await execute(current.revision, signal));
      } catch (error) {
        // A provider failure can still append a job and advance the backend revision.
        try { apply(await getFilm(projectId)); } catch { /* Keep the draft available to reload. */ }
        throw error;
      }
      assetsChanged();
    });
  }

  function generate(input: GenerateFilmMedia) {
    updateGeneration(t("filmWorkspace.generating", { kind: t(`filmWorkspace.${input.kind}`) }),
      (revision, signal) => generateFilmMedia(projectId, revision, input, signal));
  }

  if (!film) return <div className="film-workspace">
    {loadError ? <Alert
      title={t("filmWorkspace.loadFailed")}
      tone="danger"
      action={<Button size="sm" onClick={() => void reload()}>{t("filmWorkspace.reload")}</Button>}
    >{loadError}</Alert> : <Loading label={t("filmWorkspace.loading")} />}
  </div>;

  return <div className="film-workspace">
    <header className="film-toolbar">
      <span role="status">{operation?.label ?? t(saving ? "filmWorkspace.saving" : dirty ? "filmWorkspace.unsaved" : "filmWorkspace.saved")}</span>
      {operation?.cancelable ? <Button size="sm" onClick={() => activeOperation.current?.abort()}>{t("filmWorkspace.cancel")}</Button> : null}
      <Button size="sm" disabled={Boolean(operation) || saving || loading || !dirty} onClick={() => void flush().catch(() => {})}>{t("filmWorkspace.save")}</Button>
      <IconButton
        size="sm"
        label={t("filmWorkspace.reload")}
        disabled={Boolean(operation) || saving || loading}
        onClick={() => { if (!dirty || window.confirm(t("filmWorkspace.discardDraft"))) void reload(); }}
      ><RefreshCw size="sm" /></IconButton>
    </header>
    {loadError ? <Alert title={t("filmWorkspace.loadFailed")} tone="danger">{loadError}</Alert> : null}
    {saveError ? <Alert title={t("filmWorkspace.saveFailed")} tone="danger">{saveError}</Alert> : null}
    {notice ? <Alert
      title={notice.message}
      tone={notice.error ? "danger" : "info"}
      action={<IconButton size="sm" label={t("common.close")} onClick={() => setNotice(undefined)}><X size="sm" /></IconButton>}
    >{notice.error}</Alert> : null}
    <fieldset disabled={Boolean(operation) || loading} className="film-editor">
      <div className="film-planning">
        <Field label={t("filmWorkspace.script")}>{(props) => <Textarea
          {...props}
          rows={9}
          maxLength={120_000}
          value={film.script}
          placeholder={t("filmWorkspace.scriptPlaceholder")}
          onChange={(event) => edit((current) => ({ ...current, script: event.target.value }))}
        />}</Field>
        <section className="film-section">
          <div className="film-section-heading">
            <h3>{t("filmWorkspace.scenes")}</h3>
            <Button size="sm" icon={<Plus size="sm" />} disabled={film.scenes.length >= FILM_MAX_SHOTS} onClick={addScene}>{t("filmWorkspace.addScene")}</Button>
          </div>
          {scene ? <>
            <div className="film-list">
              {film.scenes.map((item, index) => <Button key={item.id} aria-pressed={item.id === scene.id} size="sm" onClick={() => selectScene(item.id)}>{item.title || t("filmWorkspace.newScene", { count: index + 1 })}</Button>)}
            </div>
            <Field label={t("filmWorkspace.sceneName")}>{(props) => <Input {...props} maxLength={200} size="sm" value={scene.title} onChange={(event) => editScene({ title: event.target.value })} />}</Field>
            <Field label={t("filmWorkspace.sceneSummary")}>{(props) => <Textarea {...props} maxLength={20_000} rows={2} value={scene.summary} onChange={(event) => editScene({ summary: event.target.value })} />}</Field>
            <Button variant="ghost" size="sm" icon={<Trash2 size="sm" />} onClick={() => {
              if (window.confirm(t("filmWorkspace.removeSceneConfirm", { title: scene.title }))) {
                edit((current) => ({ ...current, scenes: current.scenes.filter((item) => item.id !== scene.id), shots: current.shots.filter((item) => item.sceneId !== scene.id) }));
              }
            }}>{t("filmWorkspace.removeScene")}</Button>
          </> : <p>{t("filmWorkspace.noScenes")}</p>}
        </section>
      </div>
      <section className="film-section">
        <div className="film-section-heading">
          <h3>{t("filmWorkspace.shots")}</h3>
          <Button size="sm" icon={<Plus size="sm" />} onClick={addShot} disabled={!scene || film.shots.length >= FILM_MAX_SHOTS}>{t("filmWorkspace.addShot")}</Button>
        </div>
        {shot ? <>
          <div className="film-list">
            {sceneShots.map((item, index) => <Button key={item.id} aria-pressed={item.id === shot.id} size="sm" onClick={() => setShotId(item.id)}>{item.title || t("filmWorkspace.newShot", { count: index + 1 })}</Button>)}
          </div>
          <div className="film-form-row">
            <Field label={t("filmWorkspace.shotName")}>{(props) => <Input {...props} maxLength={200} size="sm" value={shot.title} onChange={(event) => editShot({ title: event.target.value })} />}</Field>
            <Field label={t("filmWorkspace.scene")}>{(props) => <select {...props} value={shot.sceneId} onChange={(event) => editShot({ sceneId: event.target.value })}>
              {film.scenes.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>}</Field>
          </div>
          <Field label={t("filmWorkspace.shotPrompt")}>{(props) => <Textarea {...props} maxLength={20_000} rows={3} value={shot.prompt} onChange={(event) => editShot({ prompt: event.target.value })} />}</Field>
          <div className="film-form-row">
            <Field label={t("filmWorkspace.duration")}>{(props) => <Input
              {...props} size="sm" type="number" min={1} max={30} step={0.1} value={shot.durationSeconds}
              onChange={(event) => { if (event.target.validity.valid && event.target.value) editShot({ durationSeconds: event.target.valueAsNumber }); }}
            />}</Field>
            <Field label={t("filmWorkspace.subtitle")}>{(props) => <Textarea {...props} maxLength={2000} rows={2} value={shot.subtitle ?? ""} onChange={(event) => editShot({ subtitle: event.target.value })} />}</Field>
          </div>
          <GenerationControls key={shot.id} shot={shot} onGenerate={generate} />
          <FilmAssets key={shot.id} projectId={projectId} shot={shot} files={assetFiles} error={assetsError}
            refresh={() => void refreshAssets()} onAttach={attach} onEdit={editShot} />
          {film.jobs?.filter((job) => job.shotId === shot.id).slice(-4).reverse().map((job) => <div key={job.id} className="film-job">
            <span>{t(`filmWorkspace.${job.kind}`)} · {t(`filmWorkspace.${job.status}`)}</span>
            {job.error ? <span role="status">{job.error}</span> : null}
            {job.status === "interrupted" && job.kind === "video" && job.videoRecoveryInput ? <Button
              size="sm"
              disabled={shot.candidates.length >= FILM_MAX_CANDIDATES}
              onClick={() => updateGeneration(t("filmWorkspace.resuming"), (revision, signal) => resumeFilmMedia(projectId, revision, job.id, signal))}
            >{t("filmWorkspace.resume")}</Button> : null}
            {job.status === "failed" || job.status === "interrupted" ? <Button
              size="sm"
              disabled={shot.candidates.length >= FILM_MAX_CANDIDATES}
              onClick={() => {
                if (job.status === "interrupted" && !window.confirm(t("filmWorkspace.retryInterrupted"))) return;
                generate({
                  shotId: job.shotId, kind: job.kind, model: job.model, prompt: job.prompt,
                  audioKind: job.audioKind, voiceId: job.voiceId,
                  referenceCandidateId: shot.candidates.some(({ id }) => id === job.referenceCandidateId) ? job.referenceCandidateId : undefined,
                });
              }}
            >{t("filmWorkspace.retry")}</Button> : null}
          </div>)}
          <Button variant="ghost" size="sm" icon={<Trash2 size="sm" />} onClick={() => {
            if (window.confirm(t("filmWorkspace.removeShotConfirm", { title: shot.title }))) {
              edit((current) => ({ ...current, shots: current.shots.filter((item) => item.id !== shot.id) }));
            }
          }}>{t("filmWorkspace.removeShot")}</Button>
        </> : scene ? <p>{t("filmWorkspace.noShots")}</p> : null}
      </section>
    </fieldset>
    <section className="film-section film-timeline">
      <div className="film-section-heading"><h3>{t("filmWorkspace.timeline")}</h3></div>
      <ol className="film-strip">
        {film.shots.map((item, index) => (
          <li key={item.id}>
            <button type="button" className="film-strip-shot" aria-pressed={item.id === shot?.id} onClick={() => { setSceneId(item.sceneId); setShotId(item.id); }}>
              <strong>{item.title || t("filmWorkspace.newShot", { count: index + 1 })}</strong>
              <span>{item.selectedVideoId ? t("filmWorkspace.selected") : t("filmWorkspace.needsClip")}</span>
            </button>
            <div className="film-list">
              <IconButton size="sm" label={t("filmWorkspace.moveEarlier")} disabled={Boolean(operation) || loading || index === 0} onClick={() => moveShot(index, -1)}><ArrowUp size="sm" /></IconButton>
              <IconButton size="sm" label={t("filmWorkspace.moveLater")} disabled={Boolean(operation) || loading || index === film.shots.length - 1} onClick={() => moveShot(index, 1)}><ArrowDown size="sm" /></IconButton>
            </div>
          </li>
        ))}
      </ol>
      {shot?.selectedVideoId ? <fieldset className="film-form-row" disabled={Boolean(operation) || loading}>
        <Field label={t("filmWorkspace.trimStart")}>{(props) => <Input {...props} size="sm" type="number"
          min={Math.max(0, (shot.trimEndSeconds ?? 0) - 120)} max={shot.trimEndSeconds === undefined ? 3600 : shot.trimEndSeconds - 0.001} step="any"
          value={shot.trimStartSeconds ?? ""} placeholder="0" onChange={(event) => {
            if (!event.target.validity.valid || (!event.target.value && (shot.trimEndSeconds ?? 0) > 120)) return;
            editShot({ trimStartSeconds: optionalNumber(event.target) });
          }} />}</Field>
        <Field label={t("filmWorkspace.trimEnd")}>{(props) => <Input {...props} size="sm" type="number"
          min={Math.max(0.04, (shot.trimStartSeconds ?? 0) + 0.001)} max={Math.min(3600, (shot.trimStartSeconds ?? 0) + 120)} step="any"
          value={shot.trimEndSeconds ?? ""} placeholder={t("filmWorkspace.autoTrim")} onChange={(event) => {
            if (event.target.validity.valid) editShot({ trimEndSeconds: optionalNumber(event.target) });
          }} />}</Field>
        <Field label={t("filmWorkspace.originalSound")}>{(props) => <Input {...props} type="range" min={0} max={1} step={0.05} value={shot.videoVolume ?? 1}
          onChange={(event) => editShot({ videoVolume: event.target.valueAsNumber })} />}</Field>
        {shot.selectedAudioId ? <Field label={t("filmWorkspace.attachedSound")}>{(props) => <Input {...props} type="range" min={0} max={1} step={0.05} value={shot.audioVolume ?? 1}
          onChange={(event) => editShot({ audioVolume: event.target.valueAsNumber })} />}</Field> : null}
      </fieldset> : null}
      <div className="film-list">
        <FilmPlayback projectId={projectId} shots={film.shots} allowPlayback={ready && !operation && !loading} />
        <Button size="sm" variant="primary" icon={<Download size="sm" />} disabled={!ready || Boolean(operation) || loading} onClick={() => {
          void run(t("filmWorkspace.exporting"), async (current, signal) => {
            setOutput(await exportFilm(projectId, current.revision, signal));
            assetsChanged();
          });
        }}>{t("filmWorkspace.export")}</Button>
        {output ? <Button size="sm" title={output.path} disabled={Boolean(operation)} onClick={() => {
          void run(t("filmWorkspace.downloading"), async (_current, signal) => downloadAssetBlob(await getWorkspaceAsset(projectId, output.path, signal), output.name));
        }}>{t("filmWorkspace.download")}</Button> : null}
      </div>
      {!ready ? <p>{t("filmWorkspace.exportNeedsClips")}</p> : null}
    </section>
  </div>;
}

function optionalNumber(input: HTMLInputElement): number | undefined {
  return input.value ? input.valueAsNumber : undefined;
}

type FilmModel = ModelRef & { name: string; providerName: string };

function GenerationControls({ shot, onGenerate }: { shot: FilmShot; onGenerate: (input: GenerateFilmMedia) => void }) {
  const [imageModels, setImageModels] = useState<Awaited<ReturnType<typeof listImageModelCatalog>>["models"]>([]);
  const [videoModels, setVideoModels] = useState<Awaited<ReturnType<typeof listVideoModelCatalog>>["models"]>([]);
  const [audioModels, setAudioModels] = useState<Awaited<ReturnType<typeof listAudioModelCatalog>>["models"]>([]);
  const [kind, setKind] = useState<MediaKind>("image");
  const [audioKind, setAudioKind] = useState<AudioKind>("speech");
  const [model, setModel] = useState("");
  const [reference, setReference] = useState<string>();
  const [audioPrompt, setAudioPrompt] = useState(shot.subtitle ?? "");
  const [voiceId, setVoiceId] = useState("");
  const models: FilmModel[] = kind === "image" ? imageModels
    : kind === "video" ? videoModels : audioModels.filter((item) => item.capabilities.produces.includes(audioKind));
  const modelKey = (item: ModelRef) => JSON.stringify([item.provider, item.id]);
  const selectedModel = models.find((item) => modelKey(item) === model);
  const images = shot.candidates.filter((candidate) => candidate.kind === "image");
  const chosenReference = reference ?? (kind === "video" ? shot.selectedImageId : "") ?? "";
  const prompt = kind === "audio" ? audioPrompt : shot.prompt;

  useEffect(() => {
    let disposed = false;
    function load() {
      void Promise.allSettled([listImageModelCatalog(), listVideoModelCatalog(), listAudioModelCatalog()]).then(([images, videos, audio]) => {
        if (disposed) return;
        if (images.status === "fulfilled") setImageModels(images.value.models);
        if (videos.status === "fulfilled") setVideoModels(videos.value.models);
        if (audio.status === "fulfilled") setAudioModels(audio.value.models);
      });
    }
    load();
    window.addEventListener(MODELS_CHANGED_EVENT, load);
    return () => {
      disposed = true;
      window.removeEventListener(MODELS_CHANGED_EVENT, load);
    };
  }, []);

  return <div className="film-generation">
    <div className="film-form-row">
      <Field label={t("filmWorkspace.mediaKind")}>{(props) => <select {...props} value={kind} onChange={(event) => {
        const next = event.target.value;
        if (isFilmMediaKind(next)) {
          setKind(next);
          setModel("");
          setReference(undefined);
        }
      }}>
        {MEDIA_KINDS.map((item) => <option key={item} value={item}>{t(`filmWorkspace.${item}`)}</option>)}
      </select>}</Field>
      {kind === "audio" ? <Field label={t("filmWorkspace.audioKind")}>{(props) => <select {...props} value={audioKind} onChange={(event) => {
        setAudioKind(event.target.value as AudioKind);
        setModel("");
      }}>
        {AUDIO_KINDS.map((item) => <option key={item} value={item}>{t(`filmWorkspace.${AUDIO_LABELS[item]}`)}</option>)}
      </select>}</Field> : null}
      <Field label={t("filmWorkspace.model")}>{(props) => <select {...props} value={selectedModel ? model : ""} onChange={(event) => setModel(event.target.value)}>
        <option value="">{t("filmWorkspace.defaultModel")}</option>
        {models.map((item) => <option key={modelKey(item)} value={modelKey(item)}>{item.providerName} · {item.name}</option>)}
      </select>}</Field>
      {kind !== "audio" && images.length ? <Field label={t("filmWorkspace.reference")}>{(props) => <select {...props} value={chosenReference} onChange={(event) => setReference(event.target.value)}>
        <option value="">{t("filmWorkspace.noReference")}</option>
        {images.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
      </select>}</Field> : null}
    </div>
    {kind === "audio" ? <div className="film-form-row">
      <Field label={t("filmWorkspace.audioPrompt")}>{(props) => <Textarea {...props} maxLength={40_000} rows={2} value={audioPrompt} onChange={(event) => setAudioPrompt(event.target.value)} />}</Field>
      {audioKind === "speech" ? <Field label={t("filmWorkspace.voiceId")}>{(props) => <Input {...props} maxLength={256} size="sm" value={voiceId} onChange={(event) => setVoiceId(event.target.value)} />}</Field> : null}
    </div> : null}
    <Button size="sm" variant="primary" disabled={!prompt.trim() || shot.candidates.length >= FILM_MAX_CANDIDATES} onClick={() => onGenerate({
      shotId: shot.id,
      kind,
      prompt,
      ...(selectedModel ? { model: { id: selectedModel.id, provider: selectedModel.provider } } : {}),
      ...(kind !== "audio" && chosenReference ? { referenceCandidateId: chosenReference } : {}),
      ...(kind === "audio" ? { audioKind, ...(audioKind === "speech" && voiceId.trim() ? { voiceId: voiceId.trim() } : {}) } : {}),
    })}>{t("filmWorkspace.generate")}</Button>
  </div>;
}

function FilmAssets({ projectId, shot, files, error, refresh, onAttach, onEdit }: {
  projectId: string;
  shot: FilmShot;
  files: WorkspaceFile[];
  error?: string;
  refresh: () => void;
  onAttach: (path: string, file?: File) => void;
  onEdit: (patch: Partial<FilmShot>) => void;
}) {
  const [filePath, setFilePath] = useState("");
  const [reviewId, setReviewId] = useState<string | undefined>();
  const input = useRef<HTMLInputElement>(null);
  const review = shot.candidates.find((candidate) => candidate.id === reviewId)
    ?? shot.candidates.find((candidate) => candidate.id === shot.selectedVideoId)
    ?? shot.candidates.find((candidate) => candidate.id === shot.selectedImageId)
    ?? shot.candidates.find((candidate) => candidate.id === shot.selectedAudioId);
  const unusedFiles = files.filter((file) => !shot.candidates.some((candidate) => candidate.path === file.path));
  const atCapacity = shot.candidates.length >= FILM_MAX_CANDIDATES;

  function select(candidate: FilmCandidate) {
    onEdit({
      [SELECTED_CANDIDATE[candidate.kind]]: candidate.id,
      ...(candidate.kind === "video" ? { trimStartSeconds: undefined, trimEndSeconds: undefined } : {}),
    });
    setReviewId(candidate.id);
  }

  function remove(candidate: FilmCandidate) {
    if (!window.confirm(t("filmWorkspace.removeCandidateConfirm", { name: candidate.name }))) return;
    const selected = shot[SELECTED_CANDIDATE[candidate.kind]] === candidate.id;
    onEdit({
      candidates: shot.candidates.filter(({ id }) => id !== candidate.id),
      ...(selected ? { [SELECTED_CANDIDATE[candidate.kind]]: undefined } : {}),
      ...(selected && candidate.kind === "video" ? { trimStartSeconds: undefined, trimEndSeconds: undefined } : {}),
    });
  }

  return <div className="film-generation">
    <div className="film-section-heading">
      <h4>{t("filmWorkspace.candidates")}</h4>
      <input
        ref={input}
        type="file"
        accept="image/*,video/*,audio/*"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) onAttach("", file);
          event.currentTarget.value = "";
        }}
      />
      <Button size="sm" icon={<Upload size="sm" />} disabled={atCapacity} onClick={() => input.current?.click()}>{t("filmWorkspace.upload")}</Button>
    </div>
    <details className="film-asset-picker" onToggle={(event) => { if (event.currentTarget.open) refresh(); }}>
      <summary>{t("filmWorkspace.projectAssets")}</summary>
      {error ? <Alert title={t("filmWorkspace.assetsFailed")} tone="danger" action={<Button size="sm" onClick={refresh}>{t("filmWorkspace.retry")}</Button>}>{error}</Alert> : null}
      <div className="film-attach">
        <select aria-label={t("filmWorkspace.projectAssets")} value={unusedFiles.some((item) => item.path === filePath) ? filePath : ""} onChange={(event) => setFilePath(event.target.value)}>
          <option value="">{t("filmWorkspace.selectAsset")}</option>
          {unusedFiles.map((file) => <option key={file.path} value={file.path}>{file.path}</option>)}
        </select>
        <Button size="sm" disabled={atCapacity || !unusedFiles.some((file) => file.path === filePath)} onClick={() => { onAttach(filePath); setFilePath(""); }}>
          {t("filmWorkspace.attach")}
        </Button>
      </div>
    </details>
    {atCapacity ? <p>{t("filmWorkspace.candidateLimit")}</p> : null}
    {shot.candidates.length ? <ul className="film-candidates">
      {[...shot.candidates].reverse().map((candidate) => <li key={candidate.id}>
        <Button size="sm" className="film-review-link" variant="ghost" aria-pressed={review?.id === candidate.id}
          aria-label={t("filmWorkspace.review", { name: candidate.name })} title={candidate.path}
          onClick={() => setReviewId(candidate.id)}>{t(`filmWorkspace.${candidate.kind}`)} · {candidate.name}</Button>
        {shot[SELECTED_CANDIDATE[candidate.kind]] === candidate.id ? <span>{t("filmWorkspace.selected")}</span>
          : <Button size="sm" onClick={() => select(candidate)}>{t("filmWorkspace.select")}</Button>}
        <IconButton size="sm" label={t("filmWorkspace.removeCandidate")} onClick={() => remove(candidate)}><Trash2 size="sm" /></IconButton>
      </li>)}
    </ul> : <p>{t("filmWorkspace.noCandidates")}</p>}
    {review ? <CandidatePreview key={review.id} projectId={projectId} candidate={review} /> : null}
    {shot.selectedAudioId ? <Button size="sm" variant="ghost" onClick={() => onEdit({ selectedAudioId: undefined })}>{t("filmWorkspace.noAudio")}</Button> : null}
  </div>;
}

function CandidatePreview({ projectId, candidate }: { projectId: string; candidate: FilmCandidate }) {
  const { url, loading, error } = useWorkspaceAssetUrl(projectId, candidate.path);
  const [playbackError, setPlaybackError] = useState(false);
  if (loading) return <Loading label={t("filmWorkspace.mediaLoading")} />;
  if (error || playbackError) return <Alert tone="danger" title={t("filmWorkspace.playbackFailed")}>{error}</Alert>;
  if (!url) return null;
  return <div className="film-media">
    {candidate.kind === "image" ? <img src={url} alt={candidate.name} onError={() => setPlaybackError(true)} /> : null}
    {candidate.kind === "video" ? <video src={url} controls playsInline preload="metadata" aria-label={candidate.name} onError={() => setPlaybackError(true)} /> : null}
    {candidate.kind === "audio" ? <audio src={url} controls preload="metadata" aria-label={candidate.name} onError={() => setPlaybackError(true)} /> : null}
  </div>;
}
