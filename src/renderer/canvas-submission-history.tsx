import { useEffect, useState } from "react";
import type { ToolJob } from "../shared/contracts.js";
import { listCanvasJobs, resumeCanvasVideo } from "./canvas-api.js";
import { followCanvasChanges } from "./canvas-sync.js";
import { t } from "./i18n.js";
import { downloadAssetBlob } from "./media-assets.js";
import { Alert, Button, Dialog, Field, Input, Loading } from "./ui/index.js";
import "./canvas-generation-queue.css";

const PAGE_SIZE = 20;
const FILTERS = ["all", "running", "succeeded", "failed", "cancelled"] as const;

export function CanvasSubmissionHistory({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [jobs, setJobs] = useState<ToolJob[]>();
  const [error, setError] = useState<string>();
  const [resumeError, setResumeError] = useState<string>();
  const [resuming, setResuming] = useState<string>();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<typeof FILTERS[number]>("all");
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    const stop = followCanvasChanges(projectId, "jobs", async () => {
      try {
        const entries = await listCanvasJobs(projectId);
        if (!active) return;
        setJobs([...entries].sort((left, right) => right.createdAt.localeCompare(left.createdAt)));
        setError(undefined);
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : String(cause));
      }
    });
    return () => { active = false; stop(); };
  }, [projectId, revision]);

  async function resume(jobId: string): Promise<void> {
    setResuming(jobId);
    setResumeError(undefined);
    try {
      await resumeCanvasVideo(projectId, jobId);
      setRevision((value) => value + 1);
    } catch (cause) {
      setResumeError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setResuming(undefined);
    }
  }

  const needle = query.trim().toLocaleLowerCase();
  const filtered = jobs?.filter((job) => (status === "all" || status === job.status) &&
    [job.id, job.title, job.toolId, job.model?.provider, job.model?.id, job.error].some((value) => value?.toLocaleLowerCase().includes(needle))) ?? [];
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(pageCount - 1, page);

  return <Dialog open size="lg" title={t("assetCanvas.submissionHistory.title")} onClose={onClose} footer={<>
    <Button onClick={() => setRevision((value) => value + 1)}>{t("assetCanvas.submissionHistory.refresh")}</Button>
    <Button disabled={!filtered.length} onClick={() => downloadAssetBlob(new Blob([submissionCsv(filtered)], { type: "text/csv;charset=utf-8" }), "canvas-submissions.csv")}>{t("assetCanvas.submissionHistory.csv")}</Button>
    <Button onClick={onClose}>{t("common.close")}</Button>
  </>}>
    <div className="canvas-job-controls">
      <Field label={t("assetCanvas.submissionHistory.search")}>{(props) => <Input {...props} type="search" value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} />}</Field>
      <Field label={t("assetCanvas.submissionHistory.status")}>{(props) => <select {...props} value={status} onChange={(event) => { setStatus(event.target.value as typeof status); setPage(0); }}>
        {FILTERS.map((item) => <option value={item} key={item}>{t(item === "all" ? "assetCanvas.submissionHistory.all" : `assetCanvas.generationQueue.status.${item}`)}</option>)}
      </select>}</Field>
    </div>
    {error ? <Alert tone="danger" title={t("assetCanvas.submissionHistory.loadFailed")}>{error}</Alert> : null}
    {resumeError ? <Alert tone="danger" title={t("assetCanvas.resumeVideoTaskFailed")}>{resumeError}</Alert> : null}
    {!jobs && !error ? <Loading /> : null}
    {filtered.length ? <ul className="canvas-job-list">{filtered.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE).map((job) => <li className="canvas-job-history-row" key={job.id}>
      <div className="canvas-job-node"><span><strong>{job.title}</strong><small>{job.createdAt} · {job.model ? `${job.model.provider}/${job.model.id}` : job.toolId}</small><small>{job.id}</small>{job.error ? <small>{job.error}</small> : null}</span></div>
      <span>{t(`assetCanvas.generationQueue.status.${job.status}`)}</span>
      {job.resumeAvailable ? <Button size="sm" disabled={Boolean(resuming)} onClick={() => void resume(job.id)}>{t("assetCanvas.resumeVideoTask")}</Button> : null}
    </li>)}</ul> : jobs ? <p>{t("assetCanvas.submissionHistory.empty")}</p> : null}
    {pageCount > 1 ? <div className="canvas-job-controls">
      <Button size="sm" disabled={current === 0} onClick={() => setPage(current - 1)}>{t("assetCanvas.submissionHistory.previous")}</Button>
      <span>{t("assetCanvas.submissionHistory.page", { page: current + 1, total: pageCount })}</span>
      <Button size="sm" disabled={current + 1 >= pageCount} onClick={() => setPage(current + 1)}>{t("assetCanvas.submissionHistory.next")}</Button>
    </div> : null}
  </Dialog>;
}

/** Quote local task names and prevent spreadsheet formulas in exported user-entered strings. */
export function submissionCsv(jobs: readonly ToolJob[]): string {
  const quote = (value: string) => `"${(/^[\s]*[=+@-]/.test(value) ? `'${value}` : value).replaceAll('"', '""')}"`;
  const rows = jobs.map((job) => [job.createdAt, job.id, job.title, job.toolId, job.model?.provider ?? "", job.model?.id ?? "", job.status, job.error ?? ""].map(quote).join(","));
  return ["\uFEFFcreated_at,job_id,title,tool,provider,model,status,error", ...rows].join("\r\n") + "\r\n";
}
