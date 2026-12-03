import { useCallback, useEffect, useRef, useState } from "react";
import type { FilmDocument } from "../shared/film.js";
import { useDesktopSave } from "./desktop-close-guard.js";
import { getFilm, saveFilm } from "./film-api.js";

export function useFilmDocument(projectId: string) {
  const [film, setFilm] = useState<FilmDocument>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const draft = useRef<FilmDocument>(undefined);
  const saved = useRef<FilmDocument>(undefined);
  const pending = useRef<Promise<void>>(undefined);

  const apply = useCallback((document: FilmDocument) => {
    draft.current = saved.current = document;
    setFilm(document);
    setSaveError(undefined);
  }, []);

  const refreshUnchanged = useCallback((document: FilmDocument, opened: FilmDocument) => {
    if (draft.current !== opened || saved.current !== opened) return false;
    apply(document);
    return true;
  }, [apply]);

  const reload = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(undefined);
    try {
      await pending.current?.catch(() => {});
      const document = await getFilm(projectId, signal);
      if (!signal?.aborted) apply(document);
    } catch (error) {
      if (!signal?.aborted) setLoadError(filmErrorMessage(error));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [apply, projectId]);

  const flush = useCallback(async () => {
    while (draft.current && draft.current !== saved.current) {
      if (!pending.current) {
        const submitted = draft.current;
        setSaving(true);
        setSaveError(undefined);
        pending.current = saveFilm(projectId, submitted).then((document) => {
          saved.current = document;
          const current = draft.current;
          // A keystroke made while the write was in flight uses the new revision on the next write.
          draft.current = current && current !== submitted
            ? { ...current, revision: document.revision, jobs: document.jobs }
            : document;
          setFilm(draft.current);
        }).catch((error: unknown) => {
          setSaveError(filmErrorMessage(error));
          throw error;
        }).finally(() => {
          pending.current = undefined;
          setSaving(false);
        });
      }
      await pending.current;
    }
    return draft.current;
  }, [projectId]);

  function edit(transform: (current: FilmDocument) => FilmDocument) {
    if (!draft.current || loading) return;
    draft.current = transform(draft.current);
    setFilm(draft.current);
    setSaveError(undefined);
  }

  useEffect(() => {
    const controller = new AbortController();
    void reload(controller.signal);
    return () => {
      controller.abort();
      void flush().catch(() => {});
    };
  }, [flush, reload]);

  const dirty = Boolean(film && film !== saved.current);
  useEffect(() => {
    if (!dirty || saving || saveError || loading) return;
    const timer = window.setTimeout(() => void flush().catch(() => {}), 650);
    return () => window.clearTimeout(timer);
  }, [dirty, film, flush, loading, saveError, saving]);

  useDesktopSave(async () => { await flush(); });
  return { film, apply, refreshUnchanged, edit, dirty, loading, saving, loadError, saveError, reload, flush };
}

export function filmErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
