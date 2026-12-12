import { useEffect, useRef, useState } from "react";
import type { FilmCandidate, FilmShot } from "../shared/film.js";
import { filmErrorMessage } from "./film-document.js";
import { Play, X } from "./icons.js";
import { t } from "./i18n.js";
import { Alert, Button, Loading } from "./ui/index.js";
import { useWorkspaceAssetUrl } from "./use-workspace-asset-url.js";

interface Clip {
  shot: FilmShot;
  video: FilmCandidate;
  audio?: FilmCandidate;
}

export function FilmPlayback({ projectId, shots, allowPlayback }: {
  projectId: string;
  shots: FilmShot[];
  allowPlayback: boolean;
}) {
  const [cut, setCut] = useState<Clip[]>();
  const [index, setIndex] = useState(0);
  const clip = cut?.[index];
  const video = useWorkspaceAssetUrl(clip ? projectId : undefined, clip?.video.path ?? "");
  const audio = useWorkspaceAssetUrl(clip?.audio ? projectId : undefined, clip?.audio?.path ?? "");

  function playCut() {
    const clips = shots.flatMap((shot) => {
      const video = shot.candidates.find(({ id }) => id === shot.selectedVideoId);
      const audio = shot.candidates.find(({ id }) => id === shot.selectedAudioId);
      return video ? [{ shot, video, audio }] : [];
    });
    if (clips.length === shots.length) {
      setIndex(0);
      setCut(clips);
    }
  }

  return <>
    <Button
      size="sm"
      disabled={!clip && !allowPlayback}
      icon={clip ? <X size="sm" /> : <Play size="sm" />}
      onClick={clip ? () => setCut(undefined) : playCut}
    >
      {t(clip ? "filmWorkspace.stopPreview" : "filmWorkspace.preview")}
    </Button>
    {cut && clip ? (
      <div className="film-cut-preview">
        <p>{t("filmWorkspace.previewShot", { title: clip.shot.title, number: index + 1, total: cut.length })}</p>
        <FilmClip key={clip.shot.id} clip={clip} video={video} audio={audio} onEnd={() => {
          if (index + 1 < cut.length) setIndex(index + 1);
          else setCut(undefined);
        }} />
      </div>
    ) : null}
  </>;
}

type PlaybackSource = Pick<ReturnType<typeof useWorkspaceAssetUrl>, "url" | "error" | "loading">;

function FilmClip({ clip, video, audio, onEnd }: { clip: Clip; video: PlaybackSource; audio: PlaybackSource; onEnd: () => void }) {
  const { shot } = clip;
  const videoElement = useRef<HTMLVideoElement>(null);
  const audioElement = useRef<HTMLAudioElement>(null);
  const started = useRef(false);
  const ended = useRef(false);
  const [error, setError] = useState<string>();
  const start = shot.trimStartSeconds ?? 0;

  function complete() {
    if (ended.current) return;
    ended.current = true;
    videoElement.current?.pause();
    audioElement.current?.pause();
    onEnd();
  }

  function startVideo() {
    const media = videoElement.current;
    if (!media || started.current) return;
    started.current = true;
    void media.play().catch((cause: unknown) => setError(filmErrorMessage(cause)));
  }

  function alignAudio() {
    const source = videoElement.current;
    const soundtrack = audioElement.current;
    if (!source || !soundtrack || source.paused || soundtrack.readyState < 1) return;
    const offset = Math.max(0, source.currentTime - start);
    if (offset >= soundtrack.duration) return;
    soundtrack.currentTime = offset;
    void soundtrack.play().catch((cause: unknown) => setError(filmErrorMessage(cause)));
  }

  useEffect(() => {
    const source = videoElement.current;
    const soundtrack = audioElement.current;
    if (source) source.volume = shot.videoVolume ?? 1;
    if (soundtrack) soundtrack.volume = shot.audioVolume ?? 1;
  }, [video.url, audio.url, shot.videoVolume, shot.audioVolume]);

  const previewError = error ?? video.error ?? audio.error;
  return <div className="film-media">
    {previewError ? <Alert tone="danger" title={t("filmWorkspace.playbackFailed")}>{previewError}</Alert> : null}
    {video.loading || audio.loading ? <Loading label={t("filmWorkspace.mediaLoading")} /> : null}
    {video.url && !audio.loading ? <video
      ref={videoElement}
      src={video.url}
      playsInline
      aria-label={shot.title}
      onLoadedMetadata={(event) => {
        const media = event.currentTarget;
        if (start >= media.duration) {
          setError(t("filmWorkspace.playbackFailed"));
          return;
        }
        if (start > 0) media.currentTime = start;
        else startVideo();
      }}
      onSeeked={startVideo}
      onPlaying={alignAudio}
      onPause={() => audioElement.current?.pause()}
      onTimeUpdate={(event) => {
        const media = event.currentTarget;
        if (started.current && media.currentTime >= Math.min(media.duration, shot.trimEndSeconds ?? start + shot.durationSeconds)) complete();
      }}
      onEnded={complete}
      onError={() => setError(t("filmWorkspace.playbackFailed"))}
    /> : null}
    {audio.url ? <audio ref={audioElement} src={audio.url} onLoadedMetadata={alignAudio} onError={() => setError(t("filmWorkspace.playbackFailed"))} /> : null}
    {shot.subtitle ? <p className="film-subtitle">{shot.subtitle}</p> : null}
    {error && video.url ? <Button size="sm" onClick={() => {
      setError(undefined);
      started.current = false;
      startVideo();
    }}>{t("filmWorkspace.retry")}</Button> : null}
  </div>;
}
