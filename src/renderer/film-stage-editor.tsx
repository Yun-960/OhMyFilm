import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { WorkspaceFile } from "../shared/contracts.js";
import {
  FILM_STAGE_AXES, FILM_STAGE_COORDINATE_LIMIT, FILM_STAGE_FOCAL_LENGTHS, FILM_STAGE_MAX_CAMERA_KEYS, FILM_STAGE_MAX_OBJECTS,
  FILM_STAGE_PRIMITIVES, FILM_STAGE_SCALE, composeShotStageAt, isStageCameraTrack, sampleStageCamera,
  type FilmStage, type StageCameraKey, type StageObject, type StageObjectOverride, type StageObjectTrack, type StagePoint, type StagePrimitive,
} from "../shared/film-stage.js";
import type { FilmStageView } from "./film-stage-webgl.js";
import type { FilmStageControlInput, FilmStageController } from "./editor-control-types.js";
import { FilmStageLibrary, type StageLibraryChoice } from "./film-stage-library.js";
import { t } from "./i18n.js";
import { Alert, Button, Field, Input, Loading } from "./ui/index.js";
import { useWorkspaceAssetUrl } from "./use-workspace-asset-url.js";
import "./film-stage.css";

const NO_OBJECTS: StageObject[] = [];
const NO_KEYS: StageCameraKey[] = [];
const NO_OVERRIDES: StageObjectOverride[] = [];
const PRIMITIVE_COLORS: Record<StagePrimitive | "model", string> = { person: "#84a8d3", block: "#ba9275", sphere: "#9998b5", model: "#b9c3d1" };
type AssetState = { url?: string; error?: string };
export interface FilmStageSelection {
  selectedObjectId?: string;
  viewportMode: "overview" | "shot";
}

interface FilmStageEditorProps {
  projectId: string;
  sceneId?: string;
  shotId?: string;
  models: WorkspaceFile[];
  assetsLoading: boolean;
  modelReset?: number;
  modelVersions?: ReadonlyMap<string, number>;
  stage?: FilmStage;
  shotOverrides?: StageObjectOverride[];
  objectTracks?: StageObjectTrack[];
  cameraTrack?: StageCameraKey[];
  duration: number;
  active: boolean;
  atCapacity: boolean;
  onStageChange: (stage: FilmStage) => void;
  onShotOverridesChange: (overrides: StageObjectOverride[]) => void;
  onTrackChange: (track: StageCameraKey[]) => void;
  onPlaceModel: (choice: StageLibraryChoice, prop: StageObject, onPlaced: (id: string) => void) => void;
  onCapture: (capture: () => Promise<Blob>) => void;
  onExportClip: (render: (signal: AbortSignal) => Promise<Blob>) => void;
  onSelectionChange?: (selection: FilmStageSelection) => void;
  onControllerReady?: (controller: FilmStageController | undefined) => void;
}

export function FilmStageEditor({ projectId, sceneId, shotId, models, assetsLoading, modelReset = 0, modelVersions, stage, shotOverrides = NO_OVERRIDES, objectTracks, cameraTrack, duration, active, atCapacity, onStageChange, onShotOverridesChange, onTrackChange, onPlaceModel, onCapture, onExportClip, onSelectionChange, onControllerReady }: FilmStageEditorProps) {
  const objects = stage?.objects ?? NO_OBJECTS;
  const track = cameraTrack ?? NO_KEYS;
  const host = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(active);
  const [view, setView] = useState<FilmStageView>();
  const [unavailable, setUnavailable] = useState(false);
  const [selected, setSelected] = useState("");
  const [scope, setScope] = useState<"scene" | "shot">();
  const shotScope = scope === undefined ? shotOverrides.length > 0 : scope === "shot";
  const displayedOverrides = shotScope ? shotOverrides : undefined;
  const [newSource, setNewSource] = useState<StagePrimitive>("person");
  const libraryId = useId();
  const [frame, setFrame] = useState(0);
  const [preview, setPreview] = useState(false);
  const [playing, setPlaying] = useState(false);
  const activeObjectTracks = shotScope || preview || playing ? objectTracks : undefined;
  const visibleObjects = useMemo(
    () => stage ? composeShotStageAt(stage, displayedOverrides, activeObjectTracks, frame).objects : NO_OBJECTS,
    [stage, displayedOverrides, activeObjectTracks, frame],
  );
  const hasObjectMotion = Boolean(objectTracks?.some((item) => item.keys.length >= 2));
  const playingFrom = useRef(0);
  const [assets, setAssets] = useState<Record<string, AssetState>>({});
  const [modelRetries, setModelRetries] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [modelStates, setModelStates] = useState<Record<string, "loading" | "ready" | "failed">>({});
  const [invalidCamera, setInvalidCamera] = useState(false);
  const restoredOverview = useRef<string | undefined>(undefined);
  const viewportControlledRef = useRef(false);
  const pendingFocusObjectRef = useRef<string | undefined>(undefined);

  const modelPaths = [...new Set(visibleObjects.flatMap((prop) => prop.kind === "model" && prop.path ? [prop.path] : []))];
  const sources = useMemo(() => new Map(Object.entries(assets).flatMap(([path, asset]) => asset.url ? [[path, asset.url] as const] : [])), [assets]);
  const chosen = objects.find((prop) => prop.id === selected) ?? objects[0];
  const chosenOverride = shotScope ? shotOverrides.find(({ objectId }) => objectId === chosen?.id) : undefined;
  const activeKey = track.find((key) => key.at === frame);
  const hasModel = visibleObjects.some((prop) => prop.kind === "model");
  const failedModel = visibleObjects.find((prop) => prop.path && (assets[prop.path]?.error || assets[prop.path]?.url && modelStates[prop.id] === "failed"));
  const modelsReady = !hasModel || visibleObjects.every((prop) => prop.kind !== "model" || prop.path && sources.has(prop.path) && modelStates[prop.id] === "ready");

  useEffect(() => { if (active) setOpened(true); }, [active]);
  const selectedObjectId = chosen?.id;
  useEffect(() => {
    onSelectionChange?.({ selectedObjectId, viewportMode: preview ? "shot" : "overview" });
  }, [onSelectionChange, preview, selectedObjectId]);
  const latestStage = useRef({ selectedObjectId, preview, frame, playing, objects, visibleObjects, view, track });
  latestStage.current = { selectedObjectId, preview, frame, playing, objects, visibleObjects, view, track };
  const frameObjectInView = useCallback((stageView: FilmStageView, prop: StageObject) => {
    const dist = Math.max(2.5, Math.min(18, prop.scale * 3.5));
    stageView.setView({
      position: { x: prop.position.x + dist * 0.75, y: prop.position.y + dist * 0.55, z: prop.position.z + dist },
      target: { x: prop.position.x, y: prop.position.y + 0.9, z: prop.position.z },
      focalLength: 35,
    }, true);
  }, []);
  useEffect(() => {
    if (!onControllerReady) return;
    const apply = (input: FilmStageControlInput, frameObject: boolean) => {
      const current = latestStage.current;
      let nextObjectId = current.selectedObjectId;
      let nextPreview = current.preview;
      let nextFrame = current.frame;
      let nextPlaying = current.playing;
      if (input.objectId !== undefined) {
        if (!current.objects.some((item) => item.id === input.objectId)) {
          throw new Error(`3D stage object not found: ${input.objectId}`);
        }
        setSelected(input.objectId);
        nextObjectId = input.objectId;
      }
      if (input.frame !== undefined) {
        const clamped = Math.max(0, Math.min(1, input.frame));
        setFrame(clamped);
        setPlaying(false);
        nextFrame = clamped;
        nextPlaying = false;
        viewportControlledRef.current = true;
      }
      if (input.viewportMode !== undefined) {
        setPlaying(false);
        setPreview(input.viewportMode === "shot");
        nextPreview = input.viewportMode === "shot";
        nextPlaying = false;
        viewportControlledRef.current = true;
        if (nextPreview) pendingFocusObjectRef.current = undefined;
      }
      if (frameObject && input.viewportMode !== "shot") {
        const targetId = input.objectId ?? nextObjectId;
        const prop = targetId ? current.visibleObjects.find((item) => item.id === targetId) : undefined;
        if (prop) {
          setPreview(false);
          setPlaying(false);
          nextPreview = false;
          nextPlaying = false;
          viewportControlledRef.current = true;
          if (current.view) {
            pendingFocusObjectRef.current = undefined;
            frameObjectInView(current.view, prop);
          } else {
            pendingFocusObjectRef.current = targetId;
          }
        }
      }
      latestStage.current = {
        ...current,
        selectedObjectId: nextObjectId,
        preview: nextPreview,
        frame: nextFrame,
        playing: nextPlaying,
      };
      return {
        selectedObjectId: nextObjectId,
        viewportMode: (nextPreview ? "shot" : "overview") as "overview" | "shot",
        frame: nextFrame,
        playing: nextPlaying,
      };
    };
    onControllerReady({
      sceneId,
      shotId,
      getState: () => ({
        selectedObjectId: latestStage.current.selectedObjectId,
        viewportMode: latestStage.current.preview ? "shot" : "overview",
        frame: latestStage.current.frame,
        playing: latestStage.current.playing,
      }),
      select: (input) => apply(input, false),
      focus: (input) => apply(input, true),
    });
    return () => onControllerReady(undefined);
  }, [frameObjectInView, onControllerReady, sceneId, shotId]);

  useEffect(() => {
    if (!opened) return;
    let closed = false;
    let engine: FilmStageView | undefined;
    void import("./film-stage-webgl.js").then(({ createFilmStageView }) => {
      if (closed || !host.current) return;
      engine = createFilmStageView(host.current, (id, state) => {
        if (!closed) setModelStates((current) => ({ ...current, [id]: state }));
      });
      setView(engine);
    }).catch(() => { if (!closed) setUnavailable(true); });
    return () => {
      closed = true;
      engine?.dispose();
    };
  }, [opened]);

  useEffect(() => { view?.setObjects(visibleObjects, sources); }, [view, visibleObjects, sources]);
  useEffect(() => {
    const overview = stage?.overview;
    if (!view || !overview) return;
    const signature = JSON.stringify(overview);
    if (restoredOverview.current === signature) return;
    restoredOverview.current = signature;
    // Do not clobber a viewportMode/frame already selected programmatically while WebGL initialized.
    if (viewportControlledRef.current) return;
    setPreview(false);
    setPlaying(false);
    view.setView(overview, true);
  }, [view, stage?.overview]);
  useEffect(() => {
    if (!view || !pendingFocusObjectRef.current) return;
    const targetId = pendingFocusObjectRef.current;
    const prop = latestStage.current.visibleObjects.find((item) => item.id === targetId);
    pendingFocusObjectRef.current = undefined;
    if (prop && !latestStage.current.preview) frameObjectInView(view, prop);
  }, [frameObjectInView, view]);
  useEffect(() => { if (preview) view?.setView(sampleStageCamera(track, frame), false); }, [view, track, frame, preview]);

  useEffect(() => {
    if (!active) { setPlaying(false); return; }
    if (!playing) return;
    const start = performance.now() - playingFrom.current * duration * 1000;
    let request = window.requestAnimationFrame(function tick(now) {
      const next = Math.min(1, Math.max(0, (now - start) / (duration * 1000)));
      setFrame(next);
      if (next < 1) request = window.requestAnimationFrame(tick);
      else setPlaying(false);
    });
    return () => window.cancelAnimationFrame(request);
  }, [active, playing, duration]);

  const reportAsset = useCallback((path: string, asset: AssetState | undefined) => setAssets((current) => {
    if (asset) return { ...current, [path]: asset };
    const next = { ...current };
    delete next[path];
    return next;
  }), []);

  function addObject() {
    if (objects.length >= FILM_STAGE_MAX_OBJECTS) return;
    const prop = stageObject(newSource, t(`filmWorkspace.stage.${newSource}`), nextPosition(objects.length));
    updateObjects([...objects, prop]);
    setSelected(prop.id);
  }

  function placeModel(choice: StageLibraryChoice) {
    if (shotScope || objects.length >= FILM_STAGE_MAX_OBJECTS) return;
    const prop = stageObject("model", choice.name, nextPosition(objects.length));
    onPlaceModel(choice, prop, setSelected);
  }

  function addTemplate() {
    if (objects.length) return;
    const first = stageObject("person", t("filmWorkspace.stage.actorA"), { x: -1.25, y: 0, z: 0 });
    const second = stageObject("person", t("filmWorkspace.stage.actorB"), { x: 1.25, y: 0, z: 0 });
    const table = stageObject("block", t("filmWorkspace.stage.tableStandIn"), { x: 0, y: 0, z: 0 });
    updateObjects([
      { ...first, yaw: 90 }, { ...second, yaw: -90, color: "#d29e86" }, { ...table, scale: 0.72 },
    ]);
    setSelected(first.id);
  }

  function editObject(edited: StageObject) {
    updateObjects(objects.map((prop) => prop.id === edited.id ? edited : prop));
  }

  function editTransform(patch: Omit<StageObjectOverride, "objectId">) {
    if (!chosen) return;
    if (!shotScope) { editObject({ ...chosen, ...patch }); return; }
    const remaining = shotOverrides.filter(({ objectId }) => objectId !== chosen.id);
    onShotOverridesChange([...remaining, { ...chosenOverride, ...patch, objectId: chosen.id }]);
  }

  function updateObjects(objects: StageObject[]) {
    onStageChange({ ...stage, version: 1, objects });
  }

  function saveKey() {
    if (!view || playing) return;
    const at = Math.round(frame * 1000) / 1000;
    if (!track.some((key) => key.at === at) && track.length >= FILM_STAGE_MAX_CAMERA_KEYS) return;
    const updated = [...track.filter((key) => key.at !== at), { ...view.getPose(), at }].sort((left, right) => left.at - right.at);
    if (!editTrack(updated)) return;
    setFrame(at);
    setPreview(true);
  }

  function editTrack(updated: StageCameraKey[]) {
    const valid = isStageCameraTrack(updated);
    setInvalidCamera(!valid);
    if (valid) onTrackChange(updated);
    return valid;
  }

  function scrub(value: number) {
    setPlaying(false);
    setFrame(value);
    setPreview(true);
  }

  function play() {
    if (playing) { setPlaying(false); return; }
    const start = frame >= 1 ? 0 : frame;
    setFrame(start);
    playingFrom.current = start;
    setPreview(true);
    setPlaying(true);
  }

  function orbit() {
    setPlaying(false);
    setPreview(false);
    if (view) view.setView(view.getPose(), true);
  }

  function capture() {
    if (!view) return;
    const snapshot = Promise.resolve().then(() => view.capture());
    // Snapshot the frame before the Film save finishes so scrolling or closing the stage cannot change it.
    void snapshot.catch(() => {});
    onCapture(() => snapshot);
  }

  const atObjectLimit = objects.length >= FILM_STAGE_MAX_OBJECTS;
  const canCapture = Boolean(view && objects.length && modelsReady && !failedModel && !playing && !atCapacity);
  return <section className="film-stage-editor" aria-label={t("filmWorkspace.stage.title")}>
    <div className="film-stage-view">
      <div className="film-stage-viewport" role="img" aria-label={t("filmWorkspace.stage.viewport")} ref={host} />
      {unavailable ? <Alert title={t("filmWorkspace.stage.webglUnavailable")} tone="info" /> : null}
      {!view && !unavailable ? <Loading label={t("filmWorkspace.stage.loading")} /> : null}
      {modelPaths.map((path) => <StageModelResource key={path} projectId={projectId} path={path}
        revision={Math.max(modelReset, modelVersions?.get(path.toLowerCase()) ?? 0)} retry={modelRetries.get(path) ?? 0} onChange={reportAsset} />)}
      {failedModel?.path ? <Alert title={t("filmWorkspace.stage.modelUnavailable")} tone="info"
        action={<Button size="sm" onClick={() => {
          const path = failedModel.path!;
          setModelRetries((current) => new Map(current).set(path, (current.get(path) ?? 0) + 1));
        }}>{t("filmWorkspace.retry")}</Button>}>{failedModel.name}</Alert> : null}
      {view && !failedModel && hasModel && !modelsReady ? <Loading label={t("filmWorkspace.loadingPrevisModels")} /> : null}
      <div className="film-stage-actions">
        <Button size="sm" aria-pressed={!preview} onClick={orbit}>{t("filmWorkspace.stage.orbit")}</Button>
        {stage?.overview ? <Button size="sm" onClick={() => {
          orbit();
          if (stage.overview) view?.setView(stage.overview, true);
        }}>{t("filmWorkspace.stage.templates.overview")}</Button> : null}
        <Button size="sm" aria-pressed={preview} disabled={!track.length} onClick={() => scrub(frame)}>{t("filmWorkspace.stage.cameraView")}</Button>
        <Button size="sm" disabled={!canCapture} onClick={capture}>{t("filmWorkspace.stage.capture")}</Button>
        <Button size="sm" disabled={!canCapture || !track.length} onClick={() => {
          if (view) {
            onExportClip((signal) => objectTracks?.length
              ? view.encodeClip(track, duration, signal, objectTracks)
              : view.encodeClip(track, duration, signal));
          }
        }}>{t("filmWorkspace.stage.exportClip")}</Button>
        <Button size="sm" aria-controls={libraryId} onClick={() => {
          const library = document.getElementById(libraryId);
          library?.scrollIntoView({ block: "nearest" });
          library?.focus({ preventScroll: true });
        }}>{t("filmWorkspace.stage.library.title")}</Button>
      </div>
    </div>
    <div className="film-stage-controls">
      <FilmStageLibrary id={libraryId} projectId={projectId} models={models} loading={assetsLoading} atLimit={atObjectLimit || shotScope} onPlace={placeModel} />
      <fieldset className="film-stage-fields">
        <legend>{t("filmWorkspace.stage.objects")}</legend>
        <Field label={t("filmWorkspace.stage.objectScope")}>{(props) => <select {...props} value={shotScope ? "shot" : "scene"} onChange={(event) => setScope(event.target.value === "shot" ? "shot" : "scene")}>
          <option value="scene">{t("filmWorkspace.stage.sharedObjects")}</option>
          <option value="shot">{t("filmWorkspace.stage.shotObjects")}</option>
        </select>}</Field>
        {!shotScope ? <div className="film-stage-actions">
          <Field label={t("filmWorkspace.stage.source")}>{(props) => <select {...props} value={newSource} disabled={atObjectLimit} onChange={(event) => setNewSource(event.target.value as typeof newSource)}>
            {FILM_STAGE_PRIMITIVES.map((value) => <option key={value} value={value}>{t(`filmWorkspace.stage.${value}`)}</option>)}
          </select>}</Field>
          <Button size="sm" disabled={atObjectLimit} onClick={addObject}>{t("filmWorkspace.stage.addObject")}</Button>
          {!objects.length ? <Button size="sm" onClick={addTemplate}>{t("filmWorkspace.stage.dialogueTemplate")}</Button> : null}
        </div> : null}
        {!shotScope && atObjectLimit ? <p>{t("filmWorkspace.stage.objectLimit", { count: FILM_STAGE_MAX_OBJECTS })}</p> : null}
        {chosen ? <>
          <Field label={t("filmWorkspace.stage.selectedObject")}>{(props) => <select {...props} value={chosen.id} onChange={(event) => setSelected(event.target.value)}>
            {objects.map((prop, index) => <option key={prop.id} value={prop.id}>{index + 1}. {prop.name || t(`filmWorkspace.stage.${prop.kind}`)}</option>)}
          </select>}</Field>
          {!shotScope ? <div className="film-form-row">
            <Field label={t("filmWorkspace.stage.objectName")}>{(props) => <Input {...props} size="sm" value={chosen.name} maxLength={160} onChange={(event) => editObject({ ...chosen, name: event.target.value })} />}</Field>
            {chosen.kind !== "model" ? <Field label={t("filmWorkspace.stage.color")}>{(props) => <Input {...props} size="sm" type="color" value={chosen.color} onChange={(event) => editObject({ ...chosen, color: event.target.value })} />}</Field> : null}
          </div> : null}
          <Field label={t("filmWorkspace.stage.objectVisible")}>{(props) => <input {...props} type="checkbox"
            checked={(chosenOverride?.visible ?? chosen.visible) !== false} onChange={(event) => editTransform({ visible: event.currentTarget.checked })} />}</Field>
          <StageCoordinateFields label={t("filmWorkspace.stage.position")} key={chosen.id} value={chosenOverride?.position ?? chosen.position} onChange={(position) => editTransform({ position })} />
          {!shotScope && chosen.size ? <StageCoordinateFields label={t("filmWorkspace.stage.templates.dimensions")} key={`${chosen.id}:dimensions`} value={chosen.size}
            min={0.01} max={200} onChange={(size) => editObject({ ...chosen, size })} /> : null}
          <div className="film-stage-actions" key={`${chosen.id}:transform`}>
            <StageNumberField label={t("filmWorkspace.stage.yaw")} value={chosenOverride?.yaw ?? chosen.yaw} min={-360} max={360} onChange={(yaw) => editTransform({ yaw })} />
            <StageNumberField label={t("filmWorkspace.stage.pitch")} value={chosenOverride?.pitch ?? chosen.pitch ?? 0} min={-360} max={360} onChange={(pitch) => editTransform({ pitch })} />
            <StageNumberField label={t("filmWorkspace.stage.roll")} value={chosenOverride?.roll ?? chosen.roll ?? 0} min={-360} max={360} onChange={(roll) => editTransform({ roll })} />
            <StageNumberField label={t("filmWorkspace.stage.scale")} value={chosenOverride?.scale ?? chosen.scale} min={FILM_STAGE_SCALE.min} max={FILM_STAGE_SCALE.max} onChange={(scale) => editTransform({ scale })} />
            {shotScope ? <Button size="sm" variant="ghost" disabled={!chosenOverride} onClick={() => onShotOverridesChange(shotOverrides.filter(({ objectId }) => objectId !== chosen.id))}>
              {t("filmWorkspace.stage.resetShotObject")}
            </Button> : <Button size="sm" variant="ghost" onClick={() => updateObjects(objects.filter((prop) => prop.id !== chosen.id))}>{t("filmWorkspace.stage.removeObject")}</Button>}
          </div>
        </> : null}
      </fieldset>
      <fieldset className="film-stage-fields">
        <legend>{t("filmWorkspace.stage.cameraTrack")}</legend>
        <Field label={`${t("filmWorkspace.stage.playhead")} · ${seconds(frame, duration)}`}>{(props) => <Input {...props} type="range" min={0} max={1} step={0.001} value={frame} disabled={playing} onChange={(event) => {
          const next = event.currentTarget.valueAsNumber;
          if (track.length) scrub(next);
          else setFrame(next);
        }} />}</Field>
        <div className="film-stage-actions">
          <Button size="sm" disabled={!view || playing || track.length >= FILM_STAGE_MAX_CAMERA_KEYS && !activeKey} onClick={saveKey}>{t(activeKey ? "filmWorkspace.stage.replaceKey" : "filmWorkspace.stage.addKey")}</Button>
          <Button size="sm" disabled={!view || (track.length < 2 && !hasObjectMotion)} onClick={play}>{t(playing ? "filmWorkspace.stage.pause" : "filmWorkspace.stage.play")}</Button>
          {activeKey ? <Button size="sm" variant="ghost" disabled={playing} onClick={() => {
            const remaining = track.filter((key) => key.at !== activeKey.at);
            if (editTrack(remaining) && !remaining.length) orbit();
          }}>{t("filmWorkspace.stage.removeKey")}</Button> : null}
        </div>
        <p>{t("filmWorkspace.stage.cameraHint")}</p>
        {invalidCamera ? <Alert title={t("filmWorkspace.stage.invalidCamera")} tone="info" /> : null}
        {track.length ? <div className="film-stage-actions" aria-label={t("filmWorkspace.stage.cameraKeys")}>
          {track.map((key) => <Button key={key.at} size="sm" aria-pressed={key.at === frame} onClick={() => scrub(key.at)}>{seconds(key.at, duration)}</Button>)}
        </div> : null}
        {activeKey && !playing ? <CameraFields key={activeKey.at} camera={activeKey} onChange={(updated) => {
          const changed = editTrack(track.map((key) => key.at === updated.at ? updated : key));
          if (changed) setPreview(true);
          return changed;
        }} /> : null}
      </fieldset>
    </div>
  </section>;
}

function stageObject(kind: StageObject["kind"], name: string, position: StagePoint): StageObject {
  return { id: crypto.randomUUID(), kind, name: name.slice(0, 160), position, yaw: 0, scale: 1, color: PRIMITIVE_COLORS[kind] };
}

function nextPosition(count: number): StagePoint {
  return { x: (count % 5) * 0.7, y: 0, z: -Math.floor(count / 5) * 0.7 };
}

function seconds(fraction: number, duration: number) {
  return t("filmWorkspace.stage.seconds", { value: Number((fraction * duration).toFixed(2)).toLocaleString() });
}

function StageModelResource({ projectId, path, revision, retry, onChange }: {
  projectId: string;
  path: string;
  revision: number;
  retry: number;
  onChange: (path: string, asset: AssetState | undefined) => void;
}) {
  // Load the saved stage's own references, even when the library listing has not caught up.
  const { url, error } = useWorkspaceAssetUrl(projectId, path, `${revision}:${retry}`, undefined, true, true);
  useEffect(() => {
    onChange(path, { url, error });
    return () => onChange(path, undefined);
  }, [path, url, error, onChange]);
  return null;
}

function CameraFields({ camera, onChange }: { camera: StageCameraKey; onChange: (camera: StageCameraKey) => unknown }) {
  return <>
    <StageCoordinateFields label={t("filmWorkspace.stage.cameraPosition")} value={camera.position} onChange={(position) => onChange({ ...camera, position })} />
    <StageCoordinateFields label={t("filmWorkspace.stage.cameraAim")} value={camera.target} onChange={(target) => onChange({ ...camera, target })} />
    <div className="film-stage-actions"><StageNumberField label={t("filmWorkspace.stage.focalLength")} value={camera.focalLength}
      min={FILM_STAGE_FOCAL_LENGTHS.min} max={FILM_STAGE_FOCAL_LENGTHS.max} onChange={(focalLength) => onChange({ ...camera, focalLength })} /></div>
  </>;
}

function StageCoordinateFields({ label, value, onChange, min = -FILM_STAGE_COORDINATE_LIMIT, max = FILM_STAGE_COORDINATE_LIMIT }: {
  label: string; value: StagePoint; onChange: (point: StagePoint) => unknown; min?: number; max?: number;
}) {
  return <fieldset className="film-stage-coordinates">
    <legend>{label}</legend>
    {FILM_STAGE_AXES.map((axis) => <StageNumberField key={axis} label={`${label} ${axis.toUpperCase()}`} value={value[axis]}
      min={min} max={max} onChange={(number) => onChange({ ...value, [axis]: number })} />)}
  </fieldset>;
}

function StageNumberField({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (value: number) => unknown }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return <Field label={label}>{(props) => <Input {...props} size="sm" type="number" step="any" min={min} max={max} value={draft}
    onChange={(event) => setDraft(event.currentTarget.value)} onBlur={(event) => {
      const input = event.currentTarget;
      if (input.value && input.validity.valid && Number.isFinite(input.valueAsNumber) && onChange(input.valueAsNumber) !== false) setDraft(String(input.valueAsNumber));
      else setDraft(String(value));
    }} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />}</Field>;
}
