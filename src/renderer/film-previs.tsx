import { useCallback, useEffect, useRef, useState } from "react";
import type { PromptContext, WorkspaceFile } from "../shared/contracts.js";
import type { FilmStage, StageCameraKey, StageObject, StageObjectOverride } from "../shared/film-stage.js";
import { FILM_MAX_CANDIDATES, FILM_MAX_SHOTS, type FilmDocument, type FilmScene, type FilmShot } from "../shared/film.js";
import { FilmStageEditor, type FilmStageSelection } from "./film-stage-editor.js";
import type { FilmStageController } from "./editor-control-types.js";
import { FilmStageTemplatePicker, type StageTemplateDestination } from "./film-stage-template-picker.js";
import type { StageTemplate } from "./film-stage-templates.js";
import type { StageLibraryChoice } from "./film-stage-library.js";
import { Plus, Upload } from "./icons.js";
import { t } from "./i18n.js";
import { ModelPreview } from "./model-preview.js";
import { Alert, Button, Field, Loading } from "./ui/index.js";
import { useWorkspaceAssetUrl } from "./use-workspace-asset-url.js";

export function FilmPrevis({ projectId, files, error, refresh, atCapacity, openStage, onCapture }: {
  projectId: string;
  files: WorkspaceFile[];
  error?: string;
  refresh: () => Promise<void>;
  atCapacity: boolean;
  openStage?: () => void;
  onCapture: (capture: () => Promise<Blob>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [path, setPath] = useState("");
  const models = files.filter((file) => file.mediaType === "model");
  const selected = models.find((file) => file.path === path);

  function refreshModels() {
    setLoading(true);
    void refresh().finally(() => setLoading(false));
  }

  return <details className="film-asset-picker" onToggle={(event) => {
    if (event.target !== event.currentTarget) return;
    setOpen(event.currentTarget.open);
    if (event.currentTarget.open) refreshModels();
  }}>
    <summary>{t("filmWorkspace.previs")}</summary>
    {open ? <>
      {loading ? <Loading label={t("filmWorkspace.loadingPrevisModels")} /> : null}
      {error ? <Alert title={t("filmWorkspace.assetsFailed")} tone="danger"
        action={<Button size="sm" disabled={loading} onClick={refreshModels}>{t("filmWorkspace.retry")}</Button>}>
        {error}
      </Alert> : null}
      {models.length ? <Field label={t("filmWorkspace.previsModel")}>{(props) => <select {...props} value={selected?.path ?? ""} onChange={(event) => setPath(event.target.value)}>
        <option value="">{t("filmWorkspace.choosePrevisModel")}</option>
        {models.map((file) => <option key={file.path} value={file.path}>{file.path}</option>)}
      </select>}</Field> : null}
      {!loading && !error && !models.length ? <p>{t("filmWorkspace.noPrevisModels")}</p> : null}
      {selected ? <PrevisModel key={selected.path} projectId={projectId} file={selected} atCapacity={atCapacity} onCapture={onCapture} /> : null}
      {openStage ? <Button size="sm" onClick={openStage}>{t("filmWorkspace.stage.open")}</Button> : null}
    </> : null}
  </details>;
}

interface FilmPrevisBoardProps {
  projectId: string;
  film: FilmDocument;
  scene?: FilmScene;
  shot?: FilmShot;
  active: boolean;
  assets: { files: WorkspaceFile[]; loading: boolean; error?: string; refresh: () => Promise<void> };
  modelReset?: number;
  modelVersions?: ReadonlyMap<string, number>;
  onContextChange?: (context: PromptContext | undefined) => void;
  onScene: (id: string) => void;
  onShot: (shot: FilmShot) => void;
  onAddScene: () => void;
  onAddShot: () => void;
  onUpload: (file: File) => void;
  onStageChange: (stage: FilmStage) => void;
  onShotOverridesChange: (overrides: StageObjectOverride[]) => void;
  onTrackChange: (track: StageCameraKey[]) => void;
  onPlaceModel: (choice: StageLibraryChoice, prop: StageObject, onPlaced: (id: string) => void) => void;
  onApplyTemplate: (template: StageTemplate, destination: StageTemplateDestination) => void;
  onCapture: (capture: () => Promise<Blob>) => void;
  onExportClip: (render: (signal: AbortSignal) => Promise<Blob>) => void;
  onStageControllerReady?: (controller: FilmStageController | undefined) => void;
}

export function FilmPrevisBoard({ projectId, film, scene, shot, active, assets, modelReset, modelVersions, onContextChange, onScene, onShot, onAddScene, onAddShot, onUpload,
  onStageChange, onShotOverridesChange, onTrackChange, onPlaceModel, onApplyTemplate, onCapture, onExportClip, onStageControllerReady }: FilmPrevisBoardProps) {
  const modelInput = useRef<HTMLInputElement>(null);
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const sceneShots = film.shots.filter((item) => item.sceneId === scene?.id);
  const models = assets.files.filter((file) => file.mediaType === "model");
  const [selection, setSelection] = useState<FilmStageSelection & { shotId?: string }>();
  const sceneId = scene?.id;
  const shotId = shot?.id;
  const stageObjectCount = scene?.stage?.objects.length ?? 0;
  const reportSelection = useCallback((value: FilmStageSelection) => {
    setSelection({ ...value, shotId });
  }, [shotId]);
  const selectedObjectId = selection?.shotId === shotId && scene?.stage?.objects.some((object) => object.id === selection?.selectedObjectId)
    ? selection?.selectedObjectId : undefined;
  const viewportMode = selection?.shotId === shotId ? selection?.viewportMode ?? "overview" : "overview";
  const label = [t("panels.previs"), shot?.title || scene?.title].filter(Boolean).join(" · ").slice(0, 200);

  useEffect(() => {
    if (!active || !onContextChange) return;
    const context = {
      activePanel: "film-previs",
      sceneId, shotId,
      selectedObjectIds: selectedObjectId ? [selectedObjectId] : [],
      stageObjectCount, viewportMode,
      availableLibraries: ["builtin-model-library", "stage-templates", "project-models"],
      tools: ["get_film", "search_stage_templates", "search_3d_library", "place_library_model", "apply_stage_template", "save_film_previs",
        "set_shot_object_overrides", "set_shot_object_tracks", "inspect_stage_spatial", "inspect_stage_model", "split_stage_model", "edit_stage_objects"],
    };
    onContextChange({ kind: "film-previs", label, text: `${JSON.stringify(context)}\nUse get_film to read the current revision before saving. Use render_previs_preview when listed in your available tools.` });
    return () => onContextChange(undefined);
  }, [active, label, onContextChange, sceneId, selectedObjectId, shotId, stageObjectCount, viewportMode]);

  return <section className="film-previs-board-content" aria-label={t("panels.previs")}>
    <div className="film-stage-actions film-previs-context">
      {scene ? <Field label={t("filmWorkspace.stage.scene")}>{(props) => <select {...props} value={scene.id} onChange={(event) => onScene(event.target.value)}>
        {film.scenes.map((item, index) => <option key={item.id} value={item.id}>{item.title || t("filmWorkspace.newScene", { count: index + 1 })}</option>)}
      </select>}</Field> : null}
      {shot ? <Field label={t("filmWorkspace.stage.shot")}>{(props) => <select {...props} value={shot.id} onChange={(event) => {
        const selected = sceneShots.find((item) => item.id === event.target.value);
        if (selected) onShot(selected);
      }}>
        {sceneShots.map((item) => {
          const count = film.shots.indexOf(item) + 1;
          return <option key={item.id} value={item.id}>{t("filmWorkspace.timelineShot", { count, title: item.title || t("filmWorkspace.newShot", { count }) })}</option>;
        })}
      </select>}</Field> : null}
      {scene ? <Button size="sm" icon={<Plus size="sm" />} disabled={film.scenes.length >= FILM_MAX_SHOTS} onClick={onAddScene}>{t("filmWorkspace.addScene")}</Button> : null}
      <Button size="sm" variant={shot ? "secondary" : "primary"} icon={<Plus size="sm" />} disabled={film.shots.length >= FILM_MAX_SHOTS} onClick={onAddShot}>
        {t(scene ? "filmWorkspace.addShot" : "filmWorkspace.stage.start")}
      </Button>
      <Button size="sm" variant={shot ? "primary" : "secondary"} onClick={() => setTemplatePickerOpen(true)}>{t("filmWorkspace.stage.templates.title")}</Button>
      {shot ? <Button size="sm" icon={<Upload size="sm" />} onClick={() => modelInput.current?.click()}>{t("filmWorkspace.stage.uploadModel")}</Button> : null}
      <input type="file" accept=".glb,model/gltf-binary" ref={modelInput} hidden onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) onUpload(file);
      }} />
    </div>
    {templatePickerOpen && active ? <FilmStageTemplatePicker stageObjectCount={stageObjectCount}
      canApplyCurrent={Boolean(scene && (shot || film.shots.length < FILM_MAX_SHOTS))} canCreateScene={film.scenes.length < FILM_MAX_SHOTS && film.shots.length < FILM_MAX_SHOTS}
      onClose={() => setTemplatePickerOpen(false)} onApply={(template, destination) => {
        setTemplatePickerOpen(false);
        onApplyTemplate(template, destination);
      }} /> : null}
    {assets.error ? <Alert title={t("filmWorkspace.assetsFailed")} tone="danger" action={<Button size="sm" onClick={() => void assets.refresh()}>{t("filmWorkspace.retry")}</Button>}>
      {assets.error}
    </Alert> : null}
    {shot ? <FilmStageEditor key={shot.id} projectId={projectId} sceneId={scene?.id} shotId={shot.id} models={models} assetsLoading={assets.loading} modelReset={modelReset} modelVersions={modelVersions} stage={scene?.stage}
      cameraTrack={shot.cameraTrack} shotOverrides={shot.objectOverrides} objectTracks={shot.objectTracks} duration={shot.durationSeconds} active={active} atCapacity={shot.candidates.length >= FILM_MAX_CANDIDATES}
      onStageChange={onStageChange} onShotOverridesChange={onShotOverridesChange} onTrackChange={onTrackChange} onPlaceModel={onPlaceModel} onCapture={onCapture}
      onExportClip={onExportClip} onSelectionChange={onContextChange ? reportSelection : undefined} onControllerReady={onStageControllerReady} /> : <p>{t("filmWorkspace.stage.empty")}</p>}
  </section>;
}

function PrevisModel({ projectId, file, atCapacity, onCapture }: {
  projectId: string;
  file: WorkspaceFile;
  atCapacity: boolean;
  onCapture: (capture: () => Promise<Blob>) => void;
}) {
  const { url, error, loading, retry } = useWorkspaceAssetUrl(projectId, file.path, Date.parse(file.modifiedAt ?? "") || 0, undefined, true, true);
  if (loading) return <Loading label={t("filmWorkspace.mediaLoading")} />;
  if (error) return <Alert title={t("modelPreview.displayFailed")} tone="danger"
    action={<Button size="sm" onClick={retry}>{t("filmWorkspace.retry")}</Button>}>
    {error}
  </Alert>;
  if (!url) return null;
  return <>
    <p>{t("filmWorkspace.previsControls")}</p>
    <ModelPreview source={url} label={file.path} capture={{
      label: t("filmWorkspace.capturePrevis"),
      disabled: atCapacity,
      onCapture: (frame) => onCapture(() => frame.toBlob({ mimeType: "image/png" })),
    }} />
  </>;
}
