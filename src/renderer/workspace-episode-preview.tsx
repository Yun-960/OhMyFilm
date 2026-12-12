import { useMemo, useState, type ReactNode } from "react";
import type { WorkspaceFileContent } from "../shared/contracts.js";
import { findEpisodeRanges, isFilmScript } from "../shared/film-script.js";
import { HighlightedCode } from "./highlighted-code.js";
import { t } from "./i18n.js";
import { Select } from "./ui/index.js";
import "./workspace-episode-preview.css";

export function WorkspaceEpisodePreview({ file, children }: { file: WorkspaceFileContent; children: ReactNode }) {
  const [selection, setSelection] = useState<number>();
  const { lines, episodes } = useMemo(() => {
    if (!isFilmScript(file.path) || file.truncated || !file.content) return { lines: [], episodes: [] };
    const lines = file.content.replace(/^\uFEFF/, "").split(/\r?\n/);
    return { lines, episodes: findEpisodeRanges(lines) };
  }, [file.path, file.content, file.truncated]);
  if (!episodes.length) return children;
  const episode = selection === undefined ? undefined : episodes[selection];
  return <div className="workspace-episode-preview">
    <div className="workspace-episode-actions">
      <Select size="sm" label={t("workspace.episodeSelector")} value={episode ? String(selection) : "full"} onChange={(selection) => setSelection(selection === "full" ? undefined : Number(selection))}
        options={[{ value: "full", label: t("workspace.fullScript") }, ...episodes.map(({ title }, index) => ({ value: String(index), label: title }))]} />
      {episode ? <span>{t("workspace.episodeLines", { start: episode.startLine, end: episode.endLine })}</span> : null}
    </div>
    {episode ? <HighlightedCode path={file.path} content={lines.slice(episode.startLine - 1, episode.endLine).join("\n")} /> : children}
  </div>;
}
