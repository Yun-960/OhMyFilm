import { useState } from "react";
import type { ImageModel, ImageModelRef } from "../shared/contracts.js";
import { preferredImageOption } from "../shared/asset-canvas.js";
import { DEFAULT_REFERENCE_ANGLE, REFERENCE_ANGLE_CONTROLS, REFERENCE_ANGLE_PRESETS, type ReferenceAngle } from "../shared/canvas-reference-angle.js";
import { modelKey, sameImageModel } from "./asset-canvas-flow.js";
import { t } from "./i18n.js";
import { Alert, Button, Dialog, Field, Loading } from "./ui/index.js";
import { useWorkspaceAssetUrl } from "./use-workspace-asset-url.js";
import "./canvas-multi-angle.css";

type AnglePreset = keyof typeof REFERENCE_ANGLE_PRESETS;
type ImageOption = ImageModel["generationOptions"][number];
const anglePresets = Object.keys(REFERENCE_ANGLE_PRESETS) as AnglePreset[];
const coveragePresets = ["front", "right", "reverse"] as const;
const optionKey = (option: ImageOption) => `${option.resolution}/${option.aspectRatio}`;

export interface ViewpointDraft {
  title: string;
  angle: ReferenceAngle;
}

export function CanvasMultiAngleDialog({ assetId, models, preferredModel, onClose, onCreate }: {
  assetId: string;
  models: ImageModel[];
  preferredModel?: ImageModelRef;
  onClose: () => void;
  onCreate: (views: readonly ViewpointDraft[], model: ImageModel, output: ImageOption | undefined, generate: boolean) => void;
}) {
  const [angle, setAngle] = useState(DEFAULT_REFERENCE_ANGLE);
  const [selectedModel, setSelectedModel] = useState("");
  const [selectedOption, setSelectedOption] = useState("");
  const preview = useWorkspaceAssetUrl(undefined, "", 0, assetId);
  const compatible = models.filter((model) => model.supportsReferenceImage && model.maxReferenceImages !== 0 && (model.minReferenceImages ?? 0) <= 1);
  const model = compatible.find((candidate) => modelKey(candidate) === selectedModel)
    ?? compatible.find((candidate) => sameImageModel(candidate, preferredModel)) ?? compatible[0];
  const output = model?.generationOptions.find((option) => optionKey(option) === selectedOption) ?? preferredImageOption(model);
  const outputSelection = model && model.generationOptions.length > 1 ? output : undefined;
  const preset = anglePresets.find((id) => angle.azimuth === REFERENCE_ANGLE_PRESETS[id].azimuth && angle.elevation === REFERENCE_ANGLE_PRESETS[id].elevation);
  const view = (id?: AnglePreset): ViewpointDraft => ({
    title: t("assetCanvas.mediaTools.referenceAngle.nodeTitle", { view: t(`assetCanvas.mediaTools.referenceAngle.views.${id ?? "custom"}`) }),
    angle: id ? { ...angle, ...REFERENCE_ANGLE_PRESETS[id] } : angle,
  });

  return <Dialog open onClose={onClose} title={t("assetCanvas.mediaTools.reference-angle")} description={t("assetCanvas.mediaTools.referenceAngle.description")} footer={<>
    <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
    <Button disabled={!model} onClick={() => model && onCreate(coveragePresets.map(view), model, output, false)}>{t("assetCanvas.mediaTools.referenceAngle.drafts")}</Button>
    <Button variant="primary" disabled={!model} onClick={() => model && onCreate([view(preset)], model, output, true)}>{t("assetCanvas.mediaTools.referenceAngle.generate")}</Button>
  </>}>
    <div className="canvas-multi-angle">
      {preview.loading ? <Loading label={t("assetCanvas.mediaTools.referenceAngle.preview")} /> : null}
      {preview.error ? <Alert title={t("assetCanvas.mediaTools.referenceAngle.previewFailed")} tone="danger"
        action={<Button size="sm" onClick={preview.retry}>{t("common.retry")}</Button>} /> : null}
      {preview.url ? <div className="canvas-multi-angle-preview"><img src={preview.url} alt={t("assetCanvas.mediaTools.referenceAngle.preview")} /></div> : null}
      <Field label={t("assetCanvas.mediaTools.referenceAngle.preset")}>{(props) => <select {...props} value={preset ?? "custom"} onChange={(event) => {
        const id = anglePresets.find((candidate) => candidate === event.target.value);
        if (id) setAngle((current) => ({ ...current, ...REFERENCE_ANGLE_PRESETS[id] }));
      }}>
        <option value="custom" disabled>{t("assetCanvas.mediaTools.referenceAngle.views.custom")}</option>
        {anglePresets.map((id) => <option key={id} value={id}>{t(`assetCanvas.mediaTools.referenceAngle.views.${id}`)}</option>)}
      </select>}</Field>
      {REFERENCE_ANGLE_CONTROLS.map(({ key, min, max, step }) => {
        const label = t(`assetCanvas.mediaTools.referenceAngle.${key}`);
        const displayValue = key === "distance" ? `${(angle.distance / DEFAULT_REFERENCE_ANGLE.distance).toFixed(2)}×` : `${angle[key]}°`;
        return <label className="canvas-multi-angle-range" key={key}>
          <span>{label}</span>
          <input type="range" value={angle[key]} min={min} max={max} step={step} aria-valuetext={displayValue} onChange={(event) => {
            const value = event.currentTarget.valueAsNumber;
            setAngle((current) => ({ ...current, [key]: value }));
          }} />
          <span aria-hidden="true">{displayValue}</span>
        </label>;
      })}
      <Field label={t("assetCanvas.mediaTools.referenceAngle.lens")}>{(props) => <select {...props} value={angle.lens} onChange={(event) => {
        const lens = event.currentTarget.value === "24" ? 24 : 50;
        setAngle((current) => ({ ...current, lens }));
      }}>
        <option value="50">{t("assetCanvas.mediaTools.referenceAngle.standard")}</option>
        <option value="24">{t("assetCanvas.mediaTools.referenceAngle.wide")}</option>
      </select>}</Field>
      {model ? <div className={outputSelection ? "asset-media-tool-grid" : undefined}>
        <Field label={t("assetCanvas.mediaTools.referenceAngle.model")}>{(props) => <select {...props} value={modelKey(model)} onChange={(event) => {
          setSelectedModel(event.target.value);
          setSelectedOption("");
        }}>
          {compatible.map((candidate) => <option key={modelKey(candidate)} value={modelKey(candidate)}>{candidate.providerName} · {candidate.name}</option>)}
        </select>}</Field>
        {outputSelection ? <Field label={t("assetCanvas.mediaTools.referenceAngle.output")}>{(props) => <select {...props} value={optionKey(outputSelection)} onChange={(event) => setSelectedOption(event.target.value)}>
          {model.generationOptions.map((option) => <option key={optionKey(option)} value={optionKey(option)}>{option.resolution} · {option.aspectRatio}</option>)}
        </select>}</Field> : null}
      </div> : <Alert title={t("assetCanvas.mediaTools.referenceAngle.noModel")} tone="info" />}
    </div>
  </Dialog>;
}
