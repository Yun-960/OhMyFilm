import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { createPortal } from "react-dom";
import { AUDIO_KINDS, type AudioKind } from "../shared/audio.js";
import { FILM_STAGE_MAX_OBJECTS, type StageObject } from "../shared/film-stage.js";
import { VIDEO_MAX_DURATION_SECONDS, type ModelRef, type PromptContext, type VideoAspectRatio, type VideoReferenceMode, type VideoResolution, type WorkspaceFile } from "../shared/contracts.js";
import {
  FILM_ANALYSIS_MAX_SECONDS, FILM_MAX_CANDIDATES, FILM_MAX_SHOTS, FILM_MAX_TRIM_SECONDS, isFilmMediaKind,
  type FilmCandidate, type FilmDocument, type FilmExportResult, type FilmScene, type FilmShot,
} from "../shared/film.js";
import { filmStoryboardFits, type FilmStoryboardDraft, type FilmStoryboardRequest } from "../shared/film-storyboard.js";
import { mediaFileInfo } from "../shared/media-files.js";
import { videoReferenceAspectRatios, videoReferenceLimit, videoReferenceMode } from "../shared/video-references.js";
import { getWorkspaceAsset, listAudioModelCatalog, listImageModelCatalog, listVideoModelCatalog, listWorkspaceFiles, MODELS_CHANGED_EVENT, uploadProjectMedia } from "./api.js";
import { analyzeFilmVideo, applyFilmStageTemplate, attachFilmMedia, deleteFilmCandidate, draftFilmStoryboard, exportFilm, exportFilmSubtitles, generateFilmMedia, getFilm, placeFilmLibraryModel, resumeFilmMedia, saveFilm, type GenerateFilmMedia } from "./film-api.js";
import { filmErrorMessage, useFilmDocument } from "./film-document.js";
import { FilmPlayback } from "./film-playback.js";
import { FilmPrevis, FilmPrevisBoard } from "./film-previs.js";
import type { FilmEditorController, FilmPlaybackController, FilmStageController } from "./editor-control-types.js";
import type { StageLibraryChoice } from "./film-stage-library.js";
import type { StageTemplateDestination } from "./film-stage-template-picker.js";
import type { StageTemplate } from "./film-stage-templates.js";
import { FilmStoryboardPanel } from "./film-storyboard-panel.js";
import { ArrowDown, ArrowUp, Download, Maximize, Plus, RefreshCw, Scissors, Trash2, Upload, X } from "./icons.js";
import { language, t } from "./i18n.js";
import { downloadAssetBlob } from "./media-assets.js";
import { nextPaint } from "./page-capture.js";
import { Alert, Button, Dialog, Field, IconButton, Input, Loading, Textarea } from "./ui/index.js";
import { useWorkspaceAssetUrl } from "./use-workspace-asset-url.js";
import "./film-workspace.css";

type MediaKind = FilmCandidate["kind"];
type FilmUpload = File | { name: string; capture: () => Promise<Blob> };
interface FilmGenerationDraft {
  kind?: MediaKind;
  audioKind?: AudioKind;
  model?: string;
  referenceIds?: string[];
  referenceMode?: VideoReferenceMode;
  aspectRatio?: VideoAspectRatio;
  resolution?: VideoResolution;
  generateAudio?: boolean;
  audioPrompt?: string;
  voiceId?: string;
}

const MEDIA_KINDS = ["image", "video", "audio"] as const;
const AUDIO_LABELS = { speech: "speech", music: "music", "sound-effect": "soundEffect" } as const;
const SELECTED_CANDIDATE = { image: "selectedImageId", video: "selectedVideoId", audio: "selectedAudioId" } as const;

interface FilmWorkspaceProps {
  projectId: string;
  projectVideoModel?: ModelRef;
  workspaceRevision?: number;
  onAssetsChanged?: () => void;
  onSaveReady?: (save: (() => Promise<unknown>) | undefined) => void;
  onControllerReady?: (controller: FilmEditorController | undefined) => void;
  previs?: {
    target: HTMLElement; visible: boolean; assetsRevision: number; open: () => void;
    modelReset?: number; modelVersions?: ReadonlyMap<string, number>;
    onContextChange?: (context: PromptContext | undefined) => void;
  };
}

export function FilmWorkspace(props: FilmWorkspaceProps) {
  return <FilmEditor key={props.projectId} {...props} />;
}

function FilmEditor({ projectId, projectVideoModel, workspaceRevision, onAssetsChanged, onSaveReady, onControllerReady, previs }: FilmWorkspaceProps) {
  const { film, apply, refreshUnchanged, edit, dirty, loading, saving, loadError, saveError, reload, flush } = useFilmDocument(projectId);
  const [sceneId, setSceneId] = useState<string>();
  const [shotId, setShotId] = useState<string>();
  const [assetFiles, setAssetFiles] = useState<WorkspaceFile[]>([]);
  const [assetsLoading, setAssetsLoading] = useState(false);
  const [assetsError, setAssetsError] = useState<string>();
  const [referenceVideoPath, setReferenceVideoPath] = useState("");
  const [notice, setNotice] = useState<{ message: string; error?: string }>();
  const [operation, setOperation] = useState<{ label: string; cancelable: boolean }>();
  const [output, setOutput] = useState<FilmExportResult>();
  const [storyboardDraft, setStoryboardDraft] = useState<FilmStoryboardDraft>();
  const [scriptExpanded, setScriptExpanded] = useState(false);
  const [generationDrafts, setGenerationDrafts] = useState<Record<string, FilmGenerationDraft>>({});
  const [previsOpened, setPrevisOpened] = useState(false);
  const stageController = useRef<FilmStageController | undefined>(undefined);
  const playbackController = useRef<FilmPlaybackController | undefined>(undefined);
  const workspaceElement = useRef<HTMLDivElement>(null);
  const assetReads = useRef(0);
  const activeOperation = useRef<AbortController>(undefined);
  const referenceVideoInput = useRef<HTMLInputElement>(null);
  const scriptScrollTop = useRef(0);
  const restoreScriptScroll = useCallback((field: HTMLTextAreaElement | null) => {
    if (field) field.scrollTop = scriptScrollTop.current;
  }, []);
  const observedWorkspaceRevision = useRef(workspaceRevision);
  const scene = film?.scenes.find((item) => item.id === sceneId) ?? film?.scenes[0];
  const sceneShots = film?.shots.filter((item) => item.sceneId === scene?.id) ?? [];
  const shot = sceneShots.find((item) => item.id === shotId) ?? sceneShots[0];
  const shotIndex = film?.shots.findIndex((item) => item.id === shot?.id) ?? -1;
  const inspectorId = useId();
  const scriptId = useId();
  const ready = Boolean(film?.shots.length && film.shots.every((item) => item.candidates.some(
    (candidate) => candidate.id === item.selectedVideoId && candidate.kind === "video",
  )));
  const hasSubtitles = film?.shots.some((item) => item.subtitle?.trim());
  const projectVideos = assetFiles.filter((item) => item.mediaType === "video");
  const selectedVideoPath = projectVideos.some((item) => item.path === referenceVideoPath) ? referenceVideoPath : "";

  useEffect(() => () => {
    activeOperation.current?.abort();
    assetReads.current++;
  }, []);
  useEffect(() => {
    onSaveReady?.(flush);
    return () => onSaveReady?.(undefined);
  }, [flush, onSaveReady]);
  const latestFilm = useRef({ film, scene, shot, shotIndex });
  latestFilm.current = { film, scene, shot, shotIndex };
  useEffect(() => {
    if (!onControllerReady) return;
    const readState = () => {
      const current = latestFilm.current;
      return {
        ...(current.scene ? { sceneId: current.scene.id, sceneTitle: current.scene.title } : {}),
        ...(current.shot ? { shotId: current.shot.id, shotTitle: current.shot.title, shotIndex: current.shotIndex } : {}),
        shotCount: current.film?.shots.length ?? 0,
        ...(stageController.current ? { previs: stageController.current.getState() } : {}),
        ...(playbackController.current ? { playback: playbackController.current.getState() } : {}),
      };
    };
    const applySelection = async (
      input: Parameters<FilmEditorController["select"]>[0],
      doFocus: boolean,
    ) => {
      const currentFilm = latestFilm.current.film;
      if (!currentFilm) throw new Error("Film document is still loading.");
      let targetShotId = input.shotId;
      let targetSceneId = input.sceneId;
      if (targetShotId !== undefined) {
        const foundShot = currentFilm.shots.find((item) => item.id === targetShotId);
        if (!foundShot) throw new Error(`Film shot not found: ${targetShotId}`);
        targetSceneId = foundShot.sceneId;
      } else if (targetSceneId !== undefined) {
        const foundScene = currentFilm.scenes.find((item) => item.id === targetSceneId);
        if (!foundScene) throw new Error(`Film scene not found: ${targetSceneId}`);
        const firstShot = currentFilm.shots.find((item) => item.sceneId === targetSceneId);
        targetShotId = firstShot?.id;
      }
      const expectedSceneId = targetSceneId ?? latestFilm.current.scene?.id;
      const expectedShotId = targetShotId ?? latestFilm.current.shot?.id;
      if (targetSceneId !== undefined) setSceneId(targetSceneId);
      if (targetShotId !== undefined) setShotId(targetShotId);
      if (expectedShotId || expectedSceneId) {
        const syncDeadline = Date.now() + 4_000;
        while (Date.now() < syncDeadline) {
          const curSceneOk = !expectedSceneId || latestFilm.current.scene?.id === expectedSceneId;
          const curShotOk = !expectedShotId || latestFilm.current.shot?.id === expectedShotId;
          if (curSceneOk && curShotOk) break;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }
      let appliedPrevis: NonNullable<NonNullable<ReturnType<typeof readState>>["previs"]> | undefined;
      if (input.objectId !== undefined || input.viewportMode !== undefined || input.frame !== undefined) {
        setPrevisOpened(true);
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          const ctrl = stageController.current;
          const matchesShot = !expectedShotId || ctrl?.shotId === expectedShotId;
          const matchesScene = !expectedSceneId || ctrl?.sceneId === expectedSceneId;
          if (ctrl && matchesShot && matchesScene) break;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        const ctrl = stageController.current;
        if (!ctrl || (expectedShotId && ctrl.shotId !== expectedShotId)) {
          throw new Error("3D previs stage for the selected shot did not finish mounting in time.");
        }
        appliedPrevis = doFocus ? ctrl.focus(input) : ctrl.select(input);
      }
      await nextPaint();
      if (doFocus && targetShotId) {
        const button = workspaceElement.current?.querySelector<HTMLElement>(`[data-shot-id="${CSS.escape(targetShotId)}"]`);
        button?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      const state = readState();
      return state && appliedPrevis ? { ...state, previs: state.previs ?? appliedPrevis } : state;
    };
    onControllerReady({
      getState: readState,
      select: (input) => applySelection(input, false),
      focus: (input) => applySelection(input, true),
      async controlPlayback(input) {
        if (input.shotId) {
          const foundShot = latestFilm.current.film?.shots.find((item) => item.id === input.shotId);
          if (!foundShot) throw new Error(`Film shot not found: ${input.shotId}`);
          setSceneId(foundShot.sceneId);
          setShotId(foundShot.id);
        }
        const deadline = Date.now() + 4_000;
        while (!playbackController.current && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
        if (!playbackController.current) throw new Error("Film playback controls are not mounted yet.");
        return playbackController.current.controlPlayback(input);
      },
    });
    return () => onControllerReady(undefined);
  }, [onControllerReady]);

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

  function selectShot(item: FilmShot) {
    setSceneId(item.sceneId);
    setShotId(item.id);
  }

  function addScene() {
    const id = crypto.randomUUID();
    edit((current) => ({ ...current, scenes: [...current.scenes, {
      id, title: t("filmWorkspace.newScene", { count: current.scenes.length + 1 }), summary: "",
    }] }));
    selectScene(id);
  }

  function addShot() {
    if (!film || film.shots.length >= FILM_MAX_SHOTS) return;
    const shotScene = scene ?? { id: crypto.randomUUID(), title: t("filmWorkspace.newScene", { count: film.scenes.length + 1 }), summary: "" };
    const id = crypto.randomUUID();
    edit((current) => ({ ...current, scenes: scene ? current.scenes : [...current.scenes, shotScene], shots: [...current.shots, {
      id, sceneId: shotScene.id, title: t("filmWorkspace.newShot", { count: current.shots.length + 1 }),
      prompt: "", durationSeconds: 5, candidates: [],
    }] }));
    setSceneId(shotScene.id);
    setShotId(id);
  }

  function editScene(patch: Partial<Pick<FilmScene, "title" | "summary" | "stage">>) {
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

  function moveShot(id: string, offset: -1 | 1) {
    edit((current) => {
      const shots = [...current.shots];
      const index = shots.findIndex((item) => item.id === id);
      const destination = index + offset;
      if (!shots[index] || !shots[destination]) return current;
      [shots[index], shots[destination]] = [shots[destination], shots[index]];
      return { ...current, shots };
    });
  }

  const refreshAssets = useCallback(async () => {
    const request = ++assetReads.current;
    setAssetsError(undefined);
    setAssetsLoading(true);
    try {
      const files = await listWorkspaceFiles(projectId);
      if (request === assetReads.current) setAssetFiles(files.filter((item) => isFilmMediaKind(item.mediaType) || item.mediaType === "model"));
    } catch (error) {
      if (request === assetReads.current) setAssetsError(filmErrorMessage(error));
    } finally {
      if (request === assetReads.current) setAssetsLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (previs?.visible) setPrevisOpened(true);
    if (previs?.visible || assetReads.current > 0) void refreshAssets();
  }, [previs?.visible, previs?.assetsRevision, refreshAssets]);

  function assetsChanged() {
    onAssetsChanged?.();
    void refreshAssets();
  }

  function attach(path: string, source?: FilmUpload) {
    if (!shot) return;
    const media = source && mediaFileInfo(source.name);
    if (source && (!media || !isFilmMediaKind(media.mediaType))) {
      setNotice({ message: t("filmWorkspace.invalidMedia"), error: source.name });
      return;
    }
    void run(t("filmWorkspace.attaching"), async (current, signal) => {
      let address = path;
      if (source && media) {
        const file = source instanceof File ? source : new File([await source.capture()], source.name, { type: media.contentType });
        signal.throwIfAborted();
        address = (await uploadProjectMedia(projectId, file, media.contentType, signal)).path;
        assetsChanged();
      }
      apply(await attachFilmMedia(projectId, current.revision, shot.id, address));
    }, false);
  }

  function removeCandidate(candidate: FilmCandidate) {
    if (!shot || activeOperation.current || !window.confirm(t("filmWorkspace.removeCandidateConfirm", { name: candidate.name }))) return;
    void run(t("filmWorkspace.removeCandidate"), async (current, signal) => {
      const updated = await deleteFilmCandidate(projectId, { revision: current.revision, shotId: shot.id, candidateId: candidate.id });
      if (!signal.aborted) apply(updated);
    }, false);
  }

  function capturePrevis(capture: () => Promise<Blob>) {
    attach("", { name: `shot-${shotIndex + 1}-previs.png`, capture });
  }

  function exportPrevisClip(render: (signal: AbortSignal) => Promise<Blob>) {
    if (!shot) return;
    void run(t("filmWorkspace.stage.exportingClip"), async (current, signal) => {
      const clip = await render(signal);
      signal.throwIfAborted();
      const mediaType = clip.type === "video/mp4" ? "video/mp4" : "video/webm";
      const extension = mediaType.slice(6);
      const file = new File([clip], `shot-${shotIndex + 1}-previs.${extension}`, { type: mediaType });
      const { path } = await uploadProjectMedia(projectId, file, mediaType, signal);
      signal.throwIfAborted();
      apply(await attachFilmMedia(projectId, current.revision, shot.id, path));
      assetsChanged();
    });
  }

  function uploadStageModel(file: File) {
    const media = mediaFileInfo(file.name);
    if (media?.mediaType !== "model") {
      setNotice({ message: t("filmWorkspace.stage.invalidModel"), error: file.name });
      return;
    }
    void run(t("filmWorkspace.stage.uploadingModel"), async (_current, signal) => {
      await uploadProjectMedia(projectId, file, media.contentType, signal);
      assetsChanged();
    });
  }

  function placeStageModel(choice: StageLibraryChoice, prop: StageObject, onPlaced: (id: string) => void) {
    if (!scene || activeOperation.current || (scene.stage?.objects.length ?? 0) >= FILM_STAGE_MAX_OBJECTS) return;
    const sceneId = scene.id;
    if (choice.kind === "project") {
      edit((current) => {
        const target = current.scenes.find((item) => item.id === sceneId);
        const objects = target?.stage?.objects ?? [];
        if (!target || objects.length >= FILM_STAGE_MAX_OBJECTS) return current;
        return { ...current, scenes: current.scenes.map((item) => item === target
          ? { ...item, stage: { ...target.stage, version: 1, objects: [...objects, { ...prop, path: choice.file.path }] } }
          : item) };
      });
      onPlaced(prop.id);
      return;
    }
    void run(t("filmWorkspace.stage.library.placing"), async (current, signal) => {
      const placed = await placeFilmLibraryModel(projectId, {
        revision: current.revision, sceneId, assetId: choice.asset.id, name: prop.name, position: prop.position, yaw: prop.yaw,
      }, signal);
      apply(placed.document);
      onPlaced(placed.object.id);
      if (!placed.reusedAsset) assetsChanged();
    });
  }

  function applyStageTemplate(template: StageTemplate, destination: StageTemplateDestination) {
    const openSceneId = scene?.id;
    const openShotId = shot?.id;
    const locale = language === "zh-CN" ? "zh" : "en";
    void run(t("filmWorkspace.stage.templates.applying"), async (current, signal) => {
      const target = destination === "new" ? undefined : current.scenes.find((item) => item.id === openSceneId);
      const targetShot = target && (current.shots.find((item) => item.id === openShotId && item.sceneId === target.id)
        ?? current.shots.find((item) => item.sceneId === target.id));
      if (destination !== "new" && !target || !target && current.scenes.length >= FILM_MAX_SHOTS || !targetShot && current.shots.length >= FILM_MAX_SHOTS) {
        throw new Error(t("filmWorkspace.stage.templates.projectLimit"));
      }
      const result = await applyFilmStageTemplate(projectId, {
        revision: current.revision, templateId: template.id, mode: destination === "current" ? "replace" : destination, locale,
        sceneId: target?.id, shotId: targetShot?.id, shotTitle: t("filmWorkspace.newShot", { count: current.shots.length + 1 }),
      }, signal);
      apply(result.document);
      selectScene(result.sceneId);
      if (result.shotId) setShotId(result.shotId);
      assetsChanged();
    });
  }

  function detectShots(source: string | File) {
    void run(t("filmWorkspace.detectingShots"), async (current, signal) => {
      let address = typeof source === "string" ? source : "";
      if (typeof source !== "string") {
        const media = mediaFileInfo(source.name);
        if (media?.mediaType !== "video") throw new Error(t("filmWorkspace.chooseReferenceVideo"));
        address = (await uploadProjectMedia(projectId, source, media.contentType, signal)).path;
        assetsChanged();
      }
      const updated = await analyzeFilmVideo(projectId, current.revision, address, signal);
      apply(updated);
      const added = updated.shots[current.shots.length];
      if (added) {
        selectScene(added.sceneId);
        setShotId(added.id);
        setNotice({ message: t("filmWorkspace.detectedShots", { count: updated.shots.length - current.shots.length }) });
      }
    });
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

  function draftStoryboard(input: Pick<FilmStoryboardRequest, "focus" | "targetSeconds">) {
    void run(t("filmWorkspace.storyboardDrafting"), async (current, signal) => {
      const draft = await draftFilmStoryboard(projectId, { ...input, revision: current.revision }, signal);
      signal.throwIfAborted();
      setStoryboardDraft(draft);
    });
  }

  function appendStoryboard() {
    if (!storyboardDraft) return;
    void run(t("filmWorkspace.saving"), async (current) => {
      if (storyboardDraft.revision !== current.revision) throw new Error(t("filmWorkspace.storyboardStale"));
      if (!filmStoryboardFits(current, storyboardDraft)) throw new Error(t("filmWorkspace.storyboardNoCapacity"));
      const { scenes, shots } = storyboardDraft;
      apply(await saveFilm(projectId, { ...current, scenes: [...current.scenes, ...scenes], shots: [...current.shots, ...shots] }));
      setStoryboardDraft(undefined);
      if (shots[0]) {
        selectScene(shots[0].sceneId);
        setShotId(shots[0].id);
      }
      setNotice({ message: t("filmWorkspace.storyboardAppended", { count: shots.length }) });
    }, false);
  }

  function generate(input: GenerateFilmMedia, retryInterrupted = false) {
    const index = film?.shots.findIndex((item) => item.id === input.shotId) ?? -1;
    const target = film?.shots[index];
    if (!target || activeOperation.current) return;
    if (input.kind === "video") {
      const title = target.title || t("filmWorkspace.newShot", { count: index + 1 });
      const message = t(retryInterrupted ? "filmWorkspace.confirmVideoRetry" : "filmWorkspace.confirmVideo", { count: index + 1, title });
      if (!window.confirm(message)) return;
    } else if (retryInterrupted && !window.confirm(t("filmWorkspace.retryInterrupted"))) return;
    updateGeneration(t("filmWorkspace.generating", { kind: t(`filmWorkspace.${input.kind}`) }),
      (revision, signal) => generateFilmMedia(projectId, revision, input, signal));
  }

  const loadStatus = loadError ? <Alert
      title={t("filmWorkspace.loadFailed")}
      tone="danger"
      action={<Button size="sm" onClick={() => void reload()}>{t("filmWorkspace.reload")}</Button>}
    >{loadError}</Alert> : <Loading label={t("filmWorkspace.loading")} />;
  const editingDisabled = Boolean(operation) || loading;
  const saveStatus = operation?.label ?? t(saving ? "filmWorkspace.saving" : dirty ? "filmWorkspace.unsaved" : "filmWorkspace.saved");
  const saveButton = <Button size="sm" disabled={editingDisabled || saving || !dirty}
    onClick={() => void flush().catch(() => {})}>{t("filmWorkspace.save")}</Button>;
  const toolbar = <header className="film-toolbar">
      <span role="status">{saveStatus}</span>
      {operation?.cancelable ? <Button size="sm" onClick={() => activeOperation.current?.abort()}>{t("filmWorkspace.cancel")}</Button> : null}
      {saveButton}
      <IconButton
        size="sm"
        label={t("filmWorkspace.reload")}
        disabled={Boolean(operation) || saving || loading}
        onClick={() => { if (!dirty || window.confirm(t("filmWorkspace.discardDraft"))) void reload(); }}
      ><RefreshCw size="sm" /></IconButton>
    </header>;
  const notices = <>
    {loadError ? <Alert title={t("filmWorkspace.loadFailed")} tone="danger">{loadError}</Alert> : null}
    {saveError ? <Alert title={t("filmWorkspace.saveFailed")} tone="danger">{saveError}</Alert> : null}
    {notice ? <Alert
      title={notice.message}
      tone={notice.error ? "danger" : "info"}
      action={<IconButton size="sm" label={t("common.close")} onClick={() => setNotice(undefined)}><X size="sm" /></IconButton>}
    >{notice.error}</Alert> : null}
  </>;
  const previsBoard = previs && (previs.visible || previsOpened) ? createPortal(<div className="film-workspace film-previs-board">
    {film ? <>
      {toolbar}
      {notices}
      <fieldset disabled={Boolean(operation) || loading}>
        <FilmPrevisBoard projectId={projectId} film={film} scene={scene} shot={shot} active={previs.visible}
          assets={{ files: assetFiles, loading: assetsLoading, error: assetsError, refresh: refreshAssets }}
          modelReset={previs.modelReset} modelVersions={previs.modelVersions} onContextChange={previs.onContextChange}
          onScene={selectScene} onShot={selectShot} onAddScene={addScene} onAddShot={addShot} onUpload={uploadStageModel}
          onStageChange={(stage) => editScene({ stage })}
          onShotOverridesChange={(objectOverrides) => editShot({ objectOverrides: objectOverrides.length ? objectOverrides : undefined })}
          onTrackChange={(cameraTrack) => editShot({ cameraTrack })} onPlaceModel={placeStageModel} onApplyTemplate={applyStageTemplate} onCapture={capturePrevis}
          onExportClip={exportPrevisClip}
          onStageControllerReady={(controller) => { stageController.current = controller; }} />
      </fieldset>
    </> : loadStatus}
  </div>, previs.target) : null;

  if (!film) return <><div className="film-workspace">{loadStatus}</div>{previsBoard}</>;

  const scriptProps = {
    maxLength: 120_000,
    value: film.script,
    placeholder: t("filmWorkspace.scriptPlaceholder"),
    onChange: (event: ChangeEvent<HTMLTextAreaElement>) => {
      const script = event.currentTarget.value;
      edit((current) => ({ ...current, script }));
    },
  };
  return <><div className="film-workspace" ref={workspaceElement}>
    {toolbar}
    {notices}
    <fieldset disabled={editingDisabled} className="film-editor">
      <div className="film-planning">
        <div className="film-section">
          <div className="film-section-heading">
            <label className="ui-field-label" htmlFor={scriptId}>{t("filmWorkspace.script")}</label>
            <Button size="sm" variant="ghost" icon={<Maximize size="sm" />} aria-haspopup="dialog"
              onClick={() => setScriptExpanded(true)}>{t("filmWorkspace.expandScript")}</Button>
          </div>
          <Textarea id={scriptId} rows={9} {...scriptProps} />
        </div>
        <FilmStoryboardPanel film={film} dirty={dirty} draft={storyboardDraft} onDraft={draftStoryboard} onApply={appendStoryboard} />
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
      <div className="film-production">
        <section className="film-section">
          <div className="film-section-heading">
            <h3>{t("filmWorkspace.timeline")}</h3>
            <Button size="sm" icon={<Plus size="sm" />} onClick={addShot} disabled={!scene || film.shots.length >= FILM_MAX_SHOTS}>{t("filmWorkspace.addShot")}</Button>
          </div>
          {film.scenes.length < FILM_MAX_SHOTS && film.shots.length < FILM_MAX_SHOTS ? <details className="film-asset-picker"
            onToggle={(event) => { if (event.currentTarget.open) void refreshAssets(); }}>
            <summary>{t("filmWorkspace.importReferenceVideo")}</summary>
            <p>{t("filmWorkspace.referenceVideoHint", { seconds: String(FILM_ANALYSIS_MAX_SECONDS) })}</p>
            {assetsError ? <Alert title={t("filmWorkspace.assetsFailed")} tone="danger"
              action={<Button size="sm" onClick={() => void refreshAssets()}>{t("filmWorkspace.retry")}</Button>}>{assetsError}</Alert> : null}
            <div className="film-attach">
              <select aria-label={t("filmWorkspace.chooseReferenceVideo")} value={selectedVideoPath} onChange={(event) => setReferenceVideoPath(event.target.value)}>
                <option value="">{t("filmWorkspace.chooseReferenceVideo")}</option>
                {projectVideos.map((file) => <option key={file.path} value={file.path}>{file.path}</option>)}
              </select>
              <Button size="sm" icon={<Scissors size="sm" />} disabled={!selectedVideoPath}
                onClick={() => detectShots(selectedVideoPath)}>{t("filmWorkspace.detectShots")}</Button>
            </div>
            <input ref={referenceVideoInput} type="file" accept="video/*" hidden onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) detectShots(file);
              event.target.value = "";
            }} />
            <Button size="sm" icon={<Upload size="sm" />} onClick={() => referenceVideoInput.current?.click()}>{t("filmWorkspace.uploadAndDetectShots")}</Button>
          </details> : null}
          {film.shots.length ? <ol className="film-strip">
            {film.shots.map((item, index) => {
              const title = item.title || t("filmWorkspace.newShot", { count: index + 1 });
              const label = t("filmWorkspace.timelineShot", { count: index + 1, title });
              return <li key={item.id}>
                <button type="button" className="film-strip-shot" data-shot-id={item.id} aria-label={label} aria-controls={inspectorId}
                  aria-pressed={item.id === shot?.id} onClick={() => selectShot(item)}>
                  <span>{t("filmWorkspace.newShot", { count: index + 1 })}</span>
                  <strong>{title}</strong>
                  <span>{item.selectedVideoId ? t("filmWorkspace.selected") : t("filmWorkspace.needsClip")}</span>
                </button>
              </li>;
            })}
          </ol> : null}
        </section>
        <section className="film-section film-shot-inspector" id={inspectorId} aria-label={t("filmWorkspace.shotInspector")}>
          <div className="film-section-heading">
            <h3>{shot ? t("filmWorkspace.timelineShot", {
              count: shotIndex + 1,
              title: shot.title || t("filmWorkspace.newShot", { count: shotIndex + 1 }),
            }) : t("filmWorkspace.shotInspector")}</h3>
            {shot ? <>
              <IconButton size="sm" label={t("filmWorkspace.moveEarlier")} disabled={shotIndex <= 0} onClick={() => moveShot(shot.id, -1)}><ArrowUp size="sm" /></IconButton>
              <IconButton size="sm" label={t("filmWorkspace.moveLater")} disabled={shotIndex === film.shots.length - 1} onClick={() => moveShot(shot.id, 1)}><ArrowDown size="sm" /></IconButton>
            </> : null}
          </div>
          {shot ? <>
            <div className="film-form-row">
              <Field label={t("filmWorkspace.shotName")}>{(props) => <Input {...props} maxLength={200} size="sm" value={shot.title} onChange={(event) => editShot({ title: event.target.value })} />}</Field>
              <Field label={t("filmWorkspace.scene")}>{(props) => <select {...props} value={shot.sceneId} onChange={(event) => editShot({ sceneId: event.target.value })}>
                {film.scenes.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
              </select>}</Field>
            </div>
            <Field label={t("filmWorkspace.shotPrompt")}>{(props) => <Textarea {...props} maxLength={20_000} rows={3} value={shot.prompt} onChange={(event) => editShot({ prompt: event.target.value })} />}</Field>
            <div className="film-form-row">
              <Field label={t("filmWorkspace.duration")}>{(props) => <Input
                {...props} size="sm" type="number" min={1} max={VIDEO_MAX_DURATION_SECONDS} step={0.1} value={shot.durationSeconds}
                onChange={(event) => { if (event.target.validity.valid && event.target.value) editShot({ durationSeconds: event.target.valueAsNumber }); }}
              />}</Field>
              <Field label={t("filmWorkspace.subtitle")}>{(props) => <Textarea {...props} maxLength={2000} rows={2} value={shot.subtitle ?? ""} onChange={(event) => editShot({ subtitle: event.target.value })} />}</Field>
            </div>
            <GenerationControls shot={shot} projectVideoModel={projectVideoModel} draft={generationDrafts[shot.id]} onGenerate={generate} onEdit={(patch) => {
              setGenerationDrafts((current) => ({ ...current, [shot.id]: { ...current[shot.id], ...patch } }));
            }} />
            <FilmAssets key={`assets-${shot.id}`} projectId={projectId} shot={shot} files={assetFiles} error={assetsError}
              refresh={() => void refreshAssets()} onAttach={attach} onEdit={editShot} onRemove={removeCandidate} />
            <FilmPrevis key={shot.id} projectId={projectId} files={assetFiles} error={assetsError} refresh={refreshAssets}
              atCapacity={shot.candidates.length >= FILM_MAX_CANDIDATES}
              openStage={previs?.open} onCapture={capturePrevis} />
            {shot.selectedVideoId ? <fieldset className="film-form-row">
              <Field label={t("filmWorkspace.trimStart")}>{(props) => <Input {...props} size="sm" type="number"
                min={Math.max(0, (shot.trimEndSeconds ?? 0) - FILM_MAX_TRIM_SECONDS)} max={shot.trimEndSeconds === undefined ? 3600 : shot.trimEndSeconds - 0.001} step="any"
                value={shot.trimStartSeconds ?? ""} placeholder="0" onChange={(event) => {
                  if (!event.target.validity.valid || (!event.target.value && (shot.trimEndSeconds ?? 0) > FILM_MAX_TRIM_SECONDS)) return;
                  editShot({ trimStartSeconds: optionalNumber(event.target) });
                }} />}</Field>
              <Field label={t("filmWorkspace.trimEnd")}>{(props) => <Input {...props} size="sm" type="number"
                min={Math.max(0.04, (shot.trimStartSeconds ?? 0) + 0.001)} max={Math.min(3600, (shot.trimStartSeconds ?? 0) + FILM_MAX_TRIM_SECONDS)} step="any"
                value={shot.trimEndSeconds ?? ""} placeholder={t("filmWorkspace.autoTrim")} onChange={(event) => {
                  if (event.target.validity.valid) editShot({ trimEndSeconds: optionalNumber(event.target) });
                }} />}</Field>
              <Field label={t("filmWorkspace.originalSound")}>{(props) => <Input {...props} type="range" min={0} max={1} step={0.05} value={shot.videoVolume ?? 1}
                onChange={(event) => editShot({ videoVolume: event.target.valueAsNumber })} />}</Field>
              {shot.selectedAudioId ? <Field label={t("filmWorkspace.attachedSound")}>{(props) => <Input {...props} type="range" min={0} max={1} step={0.05} value={shot.audioVolume ?? 1}
                onChange={(event) => editShot({ audioVolume: event.target.valueAsNumber })} />}</Field> : null}
            </fieldset> : null}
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
                  generate({
                    shotId: job.shotId, kind: job.kind, model: job.model, prompt: job.prompt,
                    audioKind: job.audioKind, voiceId: job.voiceId,
                    ...(job.kind === "video" ? {
                      referenceCandidateId: job.referenceCandidateId, referenceCandidateIds: job.referenceCandidateIds,
                      referenceMode: job.referenceMode, aspectRatio: job.aspectRatio, resolution: job.resolution,
                      generateAudio: job.generateAudio,
                    } : {}),
                  }, job.status === "interrupted");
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
      </div>
    </fieldset>
    <section className="film-section" aria-label={t("filmWorkspace.cut")}>
      <div className="film-list">
        <FilmPlayback
          projectId={projectId}
          shots={film.shots}
          allowPlayback={ready && !operation && !loading}
          selectedShotId={shot?.id}
          onControllerReady={(controller) => { playbackController.current = controller; }}
        />
        <Button size="sm" variant="primary" icon={<Download size="sm" />} disabled={!ready || Boolean(operation) || loading} onClick={() => {
          void run(t("filmWorkspace.exporting"), async (current, signal) => {
            setOutput(await exportFilm(projectId, current.revision, signal));
            assetsChanged();
          });
        }}>{t("filmWorkspace.export")}</Button>
        <Button size="sm" icon={<Download size="sm" />} disabled={!ready || !hasSubtitles || Boolean(operation) || loading} onClick={() => {
          void run(t("filmWorkspace.exportingSubtitles"), async (current, signal) => {
            const { name, text } = await exportFilmSubtitles(projectId, current.revision, signal);
            downloadAssetBlob(new Blob([text], { type: "application/x-subrip;charset=utf-8" }), name);
          });
        }}>{t("filmWorkspace.exportSubtitles")}</Button>
        {output ? <Button size="sm" title={output.path} disabled={Boolean(operation)} onClick={() => {
          void run(t("filmWorkspace.downloading"), async (_current, signal) => downloadAssetBlob(await getWorkspaceAsset(projectId, output.path, signal), output.name));
        }}>{t("filmWorkspace.download")}</Button> : null}
      </div>
      {!ready ? <p>{t("filmWorkspace.exportNeedsClips")}</p> : null}
    </section>
  </div>
    <Dialog open={scriptExpanded} onClose={() => setScriptExpanded(false)}
      title={t("filmWorkspace.script")} size="lg" className="film-script-dialog"
      footer={<><span className="film-script-save-status" role="status">{saveStatus}</span>{saveButton}</>}>
      {saveError ? <Alert title={t("filmWorkspace.saveFailed")} tone="danger">{saveError}</Alert> : null}
      <textarea {...scriptProps} className="ui-textarea" aria-label={t("filmWorkspace.script")} readOnly={editingDisabled}
        ref={restoreScriptScroll} onScroll={(event) => { scriptScrollTop.current = event.currentTarget.scrollTop; }} />
    </Dialog>
    {previsBoard}
  </>;
}

function optionalNumber(input: HTMLInputElement): number | undefined {
  return input.value ? input.valueAsNumber : undefined;
}

type FilmModel = ModelRef & { name: string; providerName: string };

function GenerationControls({ shot, projectVideoModel, draft, onEdit, onGenerate }: {
  shot: FilmShot;
  projectVideoModel?: ModelRef;
  draft?: FilmGenerationDraft;
  onEdit: (patch: FilmGenerationDraft) => void;
  onGenerate: (input: GenerateFilmMedia) => void;
}) {
  const [imageModels, setImageModels] = useState<Awaited<ReturnType<typeof listImageModelCatalog>>["models"]>([]);
  const [videoCatalog, setVideoCatalog] = useState<Awaited<ReturnType<typeof listVideoModelCatalog>>>();
  const [audioModels, setAudioModels] = useState<Awaited<ReturnType<typeof listAudioModelCatalog>>["models"]>([]);
  const { kind = "image", audioKind = "speech", model = "", audioPrompt = shot.subtitle ?? "", voiceId = "" } = draft ?? {};
  const videoModels = videoCatalog?.models ?? [];
  const models: FilmModel[] = kind === "image" ? imageModels
    : kind === "video" ? videoModels : audioModels.filter((item) => item.capabilities.produces.includes(audioKind));
  const modelKey = (item: ModelRef) => JSON.stringify([item.provider, item.id]);
  const selectedModel = models.find((item) => modelKey(item) === model);
  const videoModelRef = selectedModel ?? projectVideoModel ?? videoCatalog?.defaultModel ?? videoModels[0];
  const videoModel = kind === "video" && videoModelRef
    ? videoModels.find((item) => modelKey(item) === modelKey(videoModelRef)) : undefined;
  const modes = videoModel?.referenceModes ?? [];
  const mode = modes.includes(draft?.referenceMode ?? "frame") ? draft?.referenceMode : modes[0];
  const referenceMode = videoReferenceMode(videoModel, mode);
  const referenceLimit = videoModel ? videoReferenceLimit(videoModel, referenceMode) : FILM_MAX_CANDIDATES;
  const images = shot.candidates.filter((candidate) => candidate.kind === "image");
  const defaultReferences = shot.selectedImageId && referenceLimit ? [shot.selectedImageId] : [];
  const references = (draft?.referenceIds ?? defaultReferences).flatMap((id) => {
    const image = images.find((candidate) => candidate.id === id);
    return image ? [image] : [];
  });
  const referenceIds = references.map(({ id }) => id);
  const ratios = videoReferenceAspectRatios(videoModel, references.length, referenceMode);
  const resolutions = videoModel?.resolutions ?? [];
  const aspectRatio = draft?.aspectRatio && ratios.includes(draft.aspectRatio) ? draft.aspectRatio
    : ratios.includes("16:9") ? "16:9" : ratios[0];
  const resolution = draft?.resolution && resolutions.includes(draft.resolution) ? draft.resolution : undefined;
  const generateAudio = videoModel?.supportsGenerateAudio ? draft?.generateAudio : undefined;
  const durations = videoModel?.durations ?? [];
  const invalidDuration = durations.length > 0 && !durations.includes(Math.round(shot.durationSeconds));
  const invalidVideoOptions = kind === "video" && (references.length > referenceLimit || invalidDuration);
  const prompt = kind === "audio" ? audioPrompt : shot.prompt;

  useEffect(() => {
    let disposed = false;
    function load() {
      void Promise.allSettled([listImageModelCatalog(), listVideoModelCatalog(), listAudioModelCatalog()]).then(([images, videos, audio]) => {
        if (disposed) return;
        if (images.status === "fulfilled") setImageModels(images.value.models);
        if (videos.status === "fulfilled") setVideoCatalog(videos.value);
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

  function moveReference(index: number, offset: -1 | 1) {
    const ordered = [...referenceIds];
    const destination = index + offset;
    [ordered[index], ordered[destination]] = [ordered[destination], ordered[index]];
    onEdit({ referenceIds: ordered });
  }

  return <div className="film-generation">
    <div className="film-form-row">
      <Field label={t("filmWorkspace.mediaKind")}>{(props) => <select {...props} value={kind} onChange={(event) => {
        const next = event.target.value;
        if (isFilmMediaKind(next)) onEdit({ kind: next, model: "" });
      }}>
        {MEDIA_KINDS.map((item) => <option key={item} value={item}>{t(`filmWorkspace.${item}`)}</option>)}
      </select>}</Field>
      {kind === "audio" ? <Field label={t("filmWorkspace.audioKind")}>{(props) => <select {...props} value={audioKind} onChange={(event) => {
        onEdit({ audioKind: event.target.value as AudioKind, model: "" });
      }}>
        {AUDIO_KINDS.map((item) => <option key={item} value={item}>{t(`filmWorkspace.${AUDIO_LABELS[item]}`)}</option>)}
      </select>}</Field> : null}
      <Field label={t("filmWorkspace.model")}>{(props) => <select {...props} value={selectedModel ? model : ""}
        onChange={(event) => onEdit({ model: event.target.value, referenceMode: undefined, aspectRatio: undefined, resolution: undefined, generateAudio: undefined })}>
        <option value="">{t("filmWorkspace.defaultModel")}</option>
        {models.map((item) => <option key={modelKey(item)} value={modelKey(item)}>{item.providerName} · {item.name}</option>)}
      </select>}</Field>
    </div>
    {kind === "video" ? <>
      {videoModel ? <div className="film-form-row">
        {modes.length > 1 ? <Field label={t("assetCanvas.referenceMode")}>{(props) => <select {...props} value={referenceMode}
          onChange={(event) => onEdit({ referenceMode: event.target.value as VideoReferenceMode })}>
          {modes.map((item) => <option key={item} value={item}>{t(item === "frame" ? "assetCanvas.firstLast" : "assetCanvas.imageReferences")}</option>)}
        </select>}</Field> : null}
        {ratios.length ? <Field label={t("assetCanvas.videoAspect")}>{(props) => <select {...props} value={aspectRatio}
          onChange={(event) => onEdit({ aspectRatio: event.target.value as VideoAspectRatio })}>
          {ratios.map((item) => <option key={item}>{item}</option>)}
        </select>}</Field> : null}
        {resolutions.length ? <Field label={t("assetCanvas.videoResolution")}>{(props) => <select {...props} value={resolution ?? ""}
          onChange={(event) => onEdit({ resolution: event.target.value ? event.target.value as VideoResolution : undefined })}>
          <option value="">{t("filmWorkspace.providerDefault")}</option>
          {resolutions.map((item) => <option key={item}>{item}</option>)}
        </select>}</Field> : null}
        {videoModel.supportsGenerateAudio ? <Field label={t("filmWorkspace.generateClipAudio")}>{(props) => <select {...props}
          value={generateAudio === undefined ? "" : String(generateAudio)}
          onChange={(event) => onEdit({ generateAudio: event.target.value ? event.target.value === "true" : undefined })}>
          <option value="">{t("filmWorkspace.providerDefault")}</option>
          <option value="true">{t("filmWorkspace.withClipAudio")}</option>
          <option value="false">{t("filmWorkspace.withoutClipAudio")}</option>
        </select>}</Field> : null}
      </div> : null}
      {references.length ? <ol className="film-references" aria-label={t("assetCanvas.imageReferences")}>
        {references.map((item, index) => <li key={item.id}>
          <span>{videoModel && referenceMode === "frame" && index < 2
            ? t(index === 0 ? "assetCanvas.firstFrame" : "assetCanvas.lastFrame") : index + 1}</span>
          <strong title={item.name}>{item.name}</strong>
          <IconButton size="sm" label={t("filmWorkspace.moveEarlier")} disabled={index === 0} onClick={() => moveReference(index, -1)}><ArrowUp size="sm" /></IconButton>
          <IconButton size="sm" label={t("filmWorkspace.moveLater")} disabled={index === references.length - 1} onClick={() => moveReference(index, 1)}><ArrowDown size="sm" /></IconButton>
          <IconButton size="sm" label={t("filmWorkspace.removeReference", { name: item.name })} onClick={() => onEdit({ referenceIds: referenceIds.filter((id) => id !== item.id) })}><X size="sm" /></IconButton>
        </li>)}
      </ol> : null}
      {images.length > references.length && references.length < referenceLimit ? <Field label={t("filmWorkspace.addReference")}>{(props) => <select {...props} value=""
        onChange={(event) => { if (event.target.value) onEdit({ referenceIds: [...referenceIds, event.target.value] }); }}>
        <option value="">{t("filmWorkspace.chooseReference")}</option>
        {images.filter((item) => !referenceIds.includes(item.id)).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>}</Field> : null}
      {references.length > referenceLimit ? <p role="alert">{t("filmWorkspace.referenceLimit", { count: referenceLimit })}</p> : null}
      {durations.length ? <p role={invalidDuration ? "alert" : undefined}>
        {t("filmWorkspace.modelDurations", { durations: durations.join(", ") })}
      </p> : null}
    </> : null}
    {kind === "audio" ? <div className="film-form-row">
      <Field label={t("filmWorkspace.audioPrompt")}>{(props) => <Textarea {...props} maxLength={40_000} rows={2} value={audioPrompt} onChange={(event) => onEdit({ audioPrompt: event.target.value })} />}</Field>
      {audioKind === "speech" ? <Field label={t("filmWorkspace.voiceId")}>{(props) => <Input {...props} maxLength={256} size="sm" value={voiceId} onChange={(event) => onEdit({ voiceId: event.target.value })} />}</Field> : null}
    </div> : null}
    <Button size="sm" variant="primary" disabled={!prompt.trim() || invalidVideoOptions || shot.candidates.length >= FILM_MAX_CANDIDATES} onClick={() => onGenerate({
      shotId: shot.id,
      kind,
      prompt,
      ...(selectedModel ? { model: { id: selectedModel.id, provider: selectedModel.provider } } : {}),
      ...(kind === "video" ? { referenceCandidateIds: referenceIds, referenceMode: modes.length ? referenceMode : undefined, aspectRatio, resolution, generateAudio } : {}),
      ...(kind === "audio" ? { audioKind, ...(audioKind === "speech" && voiceId.trim() ? { voiceId: voiceId.trim() } : {}) } : {}),
    })}>{t("filmWorkspace.generate")}</Button>
  </div>;
}

function FilmAssets({ projectId, shot, files, error, refresh, onAttach, onEdit, onRemove }: {
  projectId: string;
  shot: FilmShot;
  files: WorkspaceFile[];
  error?: string;
  refresh: () => void;
  onAttach: (path: string, file?: File) => void;
  onEdit: (patch: Partial<FilmShot>) => void;
  onRemove: (candidate: FilmCandidate) => void;
}) {
  const [filePath, setFilePath] = useState("");
  const [reviewId, setReviewId] = useState<string | undefined>();
  const input = useRef<HTMLInputElement>(null);
  const review = shot.candidates.find((candidate) => candidate.id === reviewId)
    ?? shot.candidates.find((candidate) => candidate.id === shot.selectedVideoId)
    ?? shot.candidates.find((candidate) => candidate.id === shot.selectedImageId)
    ?? shot.candidates.find((candidate) => candidate.id === shot.selectedAudioId);
  const unusedFiles = files.filter((file) => isFilmMediaKind(file.mediaType) && !shot.candidates.some((candidate) => candidate.path === file.path));
  const atCapacity = shot.candidates.length >= FILM_MAX_CANDIDATES;

  function select(candidate: FilmCandidate) {
    onEdit({
      [SELECTED_CANDIDATE[candidate.kind]]: candidate.id,
      ...(candidate.kind === "video" ? { trimStartSeconds: undefined, trimEndSeconds: undefined } : {}),
    });
    setReviewId(candidate.id);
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
        <IconButton size="sm" label={t("filmWorkspace.removeCandidate")} onClick={() => onRemove(candidate)}><Trash2 size="sm" /></IconButton>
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
