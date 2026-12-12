import { useState } from "react";
import type { WorkspaceFile } from "../shared/contracts.js";
import { bundledStageAssets, stageLibraryNotices, STAGE_LIBRARY_CATEGORIES, type BundledStageAsset, type StageLibraryCategory } from "./film-stage-library-catalog.js";
import { Box, Plus } from "./icons.js";
import { language, t } from "./i18n.js";
import { ModelPreview } from "./model-preview.js";
import { Alert, Button, Field, Input, Loading } from "./ui/index.js";
import { useWorkspaceAssetUrl } from "./use-workspace-asset-url.js";

export type StageLibraryChoice =
  | { kind: "bundled"; name: string; asset: BundledStageAsset }
  | { kind: "project"; name: string; file: WorkspaceFile };

type SourceFilter = "all" | "bundled" | "project";
type LibraryEntry = StageLibraryChoice & { key: string; search: string };

export function FilmStageLibrary({ projectId, models, loading, atLimit, onPlace, id }: {
  projectId: string;
  models: WorkspaceFile[];
  loading: boolean;
  atLimit: boolean;
  onPlace: (choice: StageLibraryChoice) => void;
  id: string;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<StageLibraryCategory | "all">("all");
  const [source, setSource] = useState<SourceFilter>("all");
  const [picked, setPicked] = useState<string>();
  const localized = language === "zh-CN" ? "zh" : "en";
  const all: LibraryEntry[] = [
    ...bundledStageAssets.map((asset): LibraryEntry => ({ kind: "bundled", key: `bundled:${asset.id}`, name: asset.name[localized], asset,
      search: [asset.id, asset.name.en, asset.name.zh, asset.category, t(`filmWorkspace.stage.library.categories.${asset.category}`), ...(asset.keywords ?? [])].join(" ").toLocaleLowerCase() })),
    ...models.map((file): LibraryEntry => ({ kind: "project", key: `project:${file.path}`,
      name: (file.path.split("/").at(-1) ?? file.path).replace(/\.glb$/i, ""), file, search: file.path.toLocaleLowerCase() })),
  ];
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const visible = all.filter((entry) => (source === "all" || entry.kind === source) &&
    (category === "all" || entry.kind === "bundled" && entry.asset.category === category) && words.every((word) => entry.search.includes(word)));
  const selected = visible.find((entry) => entry.key === picked);

  return <section className="film-stage-library" id={id} aria-labelledby={`${id}-heading`} tabIndex={-1}>
    <h3 id={`${id}-heading`}>{t("filmWorkspace.stage.library.title")}</h3>
    <Field label={t("filmWorkspace.stage.library.search")}>{(props) => <Input {...props} type="search" size="sm" value={query} onChange={(event) => setQuery(event.target.value)} />}</Field>
    <div className="film-form-row">
      <Field label={t("filmWorkspace.stage.library.source")}>{(props) => <select {...props} value={source} onChange={(event) => {
        const next = event.target.value as SourceFilter;
        setSource(next);
        if (next === "project") setCategory("all");
      }}>
        <option value="all">{t("filmWorkspace.stage.library.allSources")}</option>
        <option value="bundled">{t("filmWorkspace.stage.library.bundled")}</option>
        <option value="project">{t("filmWorkspace.stage.library.project")}</option>
      </select>}</Field>
      <Field label={t("filmWorkspace.stage.library.category")}>{(props) => <select {...props} value={category} disabled={source === "project"} onChange={(event) => setCategory(event.target.value as typeof category)}>
        <option value="all">{t("filmWorkspace.stage.library.allCategories")}</option>
        {STAGE_LIBRARY_CATEGORIES.map((item) => <option key={item} value={item}>{t(`filmWorkspace.stage.library.categories.${item}`)}</option>)}
      </select>}</Field>
    </div>
    {loading && source !== "bundled" ? <Loading label={t("filmWorkspace.loadingPrevisModels")} /> : null}
    {visible.length ? <ul className="film-stage-library-grid" aria-label={t("filmWorkspace.stage.library.results")}>
      {visible.map((entry) => <li key={entry.key}>
        <button type="button" className="film-stage-library-item" aria-pressed={selected?.key === entry.key} aria-label={entry.name} onClick={() => setPicked(entry.key)} title={entry.name}>
          <span className="film-stage-library-thumb">
            {entry.kind === "bundled" && entry.asset.thumbnailUrl ? <img src={entry.asset.thumbnailUrl} alt="" loading="lazy" /> : <Box size="md" />}
          </span>
          <strong>{entry.name}</strong>
          <span>{entry.kind === "bundled" ? t(`filmWorkspace.stage.library.categories.${entry.asset.category}`) : t("filmWorkspace.stage.library.project")}</span>
        </button>
      </li>)}
    </ul> : !loading || source === "bundled" ? <p role="status">{t("filmWorkspace.stage.library.empty")}</p> : null}
    {selected ? <div className="film-stage-library-selection">
      <div className="film-stage-actions">
        <strong>{selected.name}</strong>
        <Button size="sm" variant="primary" icon={<Plus size="sm" />} disabled={atLimit} onClick={() => onPlace(selected)}>{t("filmWorkspace.stage.library.place")}</Button>
      </div>
      {selected.kind === "bundled" ? <>
        <ModelPreview key={selected.key} source={selected.asset.modelUrl} label={selected.name} minHeight={144} controls={false} />
        <p>{t("filmWorkspace.stage.library.credit", { creator: selected.asset.creator, license: selected.asset.license })}
          {selected.asset.sourceUrl ? <> · <a href={selected.asset.sourceUrl} target="_blank" rel="noreferrer">{t("filmWorkspace.stage.library.assetSource")}</a></> : null}
        </p>
      </> : <ProjectAssetPreview key={selected.key} projectId={projectId} file={selected.file} name={selected.name} />}
    </div> : null}
    {source !== "project" && bundledStageAssets.length && stageLibraryNotices.length ? <div className="film-stage-library-notices">
      {stageLibraryNotices.map((notice) => <a key={notice.name} href={notice.url} download={notice.name}>{t("filmWorkspace.stage.library.licenseFile", { name: notice.name })}</a>)}
    </div> : null}
  </section>;
}

function ProjectAssetPreview({ projectId, file, name }: { projectId: string; file: WorkspaceFile; name: string }) {
  const { url, loading, error, retry } = useWorkspaceAssetUrl(projectId, file.path, Date.parse(file.modifiedAt ?? "") || 0, undefined, true, true);
  if (loading) return <Loading label={t("filmWorkspace.mediaLoading")} />;
  if (error) return <Alert title={t("modelPreview.displayFailed")} tone="danger"
    action={<Button size="sm" onClick={retry}>{t("filmWorkspace.retry")}</Button>}>{error}</Alert>;
  return url ? <ModelPreview source={url} label={name} minHeight={144} controls={false} /> : null;
}
