import { useState } from "react";
import { ArrowDown, ArrowUp } from "./icons.js";
import { t } from "./i18n.js";
import { Button, Dialog, Field, IconButton } from "./ui/index.js";
import "./canvas-generation-queue.css";

export type CanvasQueueStatus = "waiting" | "running" | "succeeded" | "failed" | "skipped" | "cancelled";
export interface CanvasQueueNode {
  id: string;
  title: string;
  kind: "image" | "video" | "audio";
  busy: boolean;
  complete: boolean;
}
export interface CanvasQueuePlan {
  ids: string[];
  concurrency: 1 | 2 | 3;
  stopOnError: boolean;
}
export type CanvasQueueProgress = Record<string, { status: CanvasQueueStatus; error?: string }>;

export function CanvasGenerationQueue({ nodes, selectedIds, active, available, progress, onClose, onStart, onStop }: {
  nodes: CanvasQueueNode[];
  selectedIds: string[];
  active: boolean;
  available: boolean;
  progress: CanvasQueueProgress;
  onClose: () => void;
  onStart: (plan: CanvasQueuePlan) => void;
  onStop: () => void;
}) {
  const [selected, setSelected] = useState(() => new Set(active ? Object.keys(progress) : selectedIds));
  const [order, setOrder] = useState(() => nodes.map(({ id }) => id));
  const [videosOnly, setVideosOnly] = useState(false);
  const [skipComplete, setSkipComplete] = useState(true);
  const [concurrency, setConcurrency] = useState<1 | 2 | 3>(1);
  const [stopOnError, setStopOnError] = useState(true);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const byOrder = [...order.flatMap((id) => byId.has(id) ? [byId.get(id)!] : []), ...nodes.filter(({ id }) => !order.includes(id))];
  const shown = byOrder.filter((node) => !videosOnly || node.kind === "video");
  const enabled = shown.filter((node) => !node.busy && (!skipComplete || !node.complete));
  const ids = enabled.filter((node) => selected.has(node.id)).map(({ id }) => id);

  function move(id: string, delta: number) {
    const next = byOrder.map((item) => item.id);
    const adjacent = shown[shown.findIndex((item) => item.id === id) + delta];
    if (!adjacent) return;
    const index = next.indexOf(id), destination = next.indexOf(adjacent.id);
    [next[index], next[destination]] = [next[destination], next[index]];
    setOrder(next);
  }

  return <Dialog open size="lg" title={t("assetCanvas.generationQueue.title")} onClose={onClose} footer={<>
    <Button onClick={onClose}>{t("common.close")}</Button>
    {active ? <Button variant="danger" onClick={onStop}>{t("assetCanvas.generationQueue.stop")}</Button>
      : <Button variant="primary" disabled={!available || !ids.length} onClick={() => {
        if (window.confirm(t("assetCanvas.generationQueue.confirm", { count: ids.length }))) onStart({ ids, concurrency, stopOnError: concurrency === 1 && stopOnError });
      }}>{t("assetCanvas.generationQueue.start", { count: ids.length })}</Button>}
  </>}>
    <div className="canvas-job-controls">
      <Field label={t("assetCanvas.generationQueue.mode")}>{(props) => <select {...props} disabled={active} value={concurrency} onChange={(event) => setConcurrency(Number(event.target.value) as typeof concurrency)}>
        <option value={1}>{t("assetCanvas.generationQueue.serial")}</option>
        {[2, 3].map((count) => <option value={count} key={count}>{t("assetCanvas.generationQueue.parallel", { count })}</option>)}
      </select>}</Field>
      <label><input type="checkbox" disabled={active} checked={videosOnly} onChange={(event) => setVideosOnly(event.target.checked)} /> {t("assetCanvas.generationQueue.videosOnly")}</label>
      <label><input type="checkbox" disabled={active} checked={skipComplete} onChange={(event) => setSkipComplete(event.target.checked)} /> {t("assetCanvas.generationQueue.skipComplete")}</label>
      {concurrency === 1 ? <label><input type="checkbox" disabled={active} checked={stopOnError} onChange={(event) => setStopOnError(event.target.checked)} /> {t("assetCanvas.generationQueue.stopOnError")}</label> : null}
    </div>
    {!active && enabled.length ? <Button size="sm" onClick={() => setSelected((current) => new Set([...current, ...enabled.map(({ id }) => id)]))}>{t("assetCanvas.generationQueue.selectAll")}</Button> : null}
    {shown.length ? <ul className="canvas-job-list">
      {shown.map((node) => {
        const result = progress[node.id];
        return <li key={node.id}>
          <label className="canvas-job-node"><input type="checkbox" checked={selected.has(node.id)} disabled={active || node.busy || skipComplete && node.complete} onChange={(event) => {
            const checked = event.target.checked;
            setSelected((current) => {
              const next = new Set(current);
              if (checked) next.add(node.id);
              else next.delete(node.id);
              return next;
            });
          }} /><span><strong>{node.title}</strong><small>{t(`assetCanvas.node.${node.kind}`)}{result ? ` · ${t(`assetCanvas.generationQueue.status.${result.status}`)}` : ""}</small>
            {result?.error ? <small>{result.error}</small> : null}</span></label>
          <IconButton size="sm" disabled={active || shown[0]?.id === node.id} label={t("filmWorkspace.moveEarlier")} onClick={() => move(node.id, -1)}><ArrowUp size="sm" /></IconButton>
          <IconButton size="sm" disabled={active || shown.at(-1)?.id === node.id} label={t("filmWorkspace.moveLater")} onClick={() => move(node.id, 1)}><ArrowDown size="sm" /></IconButton>
        </li>;
      })}
    </ul> : <p>{t("assetCanvas.generationQueue.empty")}</p>}
  </Dialog>;
}
