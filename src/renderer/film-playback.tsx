import { useEffect, useRef, useState } from "react";
import type { EditorPlaybackState } from "../shared/editor-control.js";
import type { FilmCandidate, FilmShot } from "../shared/film.js";
import type { FilmPlaybackControlInput, FilmPlaybackController } from "./editor-control-types.js";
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

interface ClipHandle {
  getState(): { playing: boolean; currentTimeSeconds: number; durationSeconds: number };
  play(): Promise<void>;
  pause(): void;
  seek(seconds: number, autoPlay?: boolean): Promise<void>;
  stepFrame(deltaFrames: number, fps?: number): Promise<void>;
}

export function FilmPlayback({ projectId, shots, allowPlayback, selectedShotId, onControllerReady }: {
  projectId: string;
  shots: FilmShot[];
  allowPlayback: boolean;
  selectedShotId?: string;
  onControllerReady?: (controller: FilmPlaybackController | undefined) => void;
}) {
  const [cut, setCut] = useState<Clip[]>();
  const [index, setIndex] = useState(0);
  const [initialAutoPlay, setInitialAutoPlay] = useState(true);
  const clip = cut?.[index];
  const video = useWorkspaceAssetUrl(clip ? projectId : undefined, clip?.video.path ?? "");
  const audio = useWorkspaceAssetUrl(clip?.audio ? projectId : undefined, clip?.audio?.path ?? "");
  const clipHandle = useRef<ClipHandle | undefined>(undefined);
  const latest = useRef({ shots, cut, index, clip, selectedShotId });
  latest.current = { shots, cut, index, clip, selectedShotId };

  function buildPlayableClips(targetShotId?: string): { clips: Clip[]; startIndex: number } | undefined {
    const playable = latest.current.shots.flatMap((shot) => {
      const selectedVideo = shot.candidates.find(({ id }) => id === shot.selectedVideoId);
      const selectedAudio = shot.candidates.find(({ id }) => id === shot.selectedAudioId);
      return selectedVideo ? [{ shot, video: selectedVideo, audio: selectedAudio }] : [];
    });
    if (!playable.length) return undefined;
    if (targetShotId) {
      const found = playable.findIndex((item) => item.shot.id === targetShotId);
      if (found < 0) return undefined;
      return { clips: playable, startIndex: found };
    }
    const preferred = latest.current.selectedShotId
      ? playable.findIndex((item) => item.shot.id === latest.current.selectedShotId)
      : -1;
    return { clips: playable, startIndex: preferred >= 0 ? preferred : 0 };
  }

  function playCut() {
    const clips = shots.flatMap((shot) => {
      const selectedVideo = shot.candidates.find(({ id }) => id === shot.selectedVideoId);
      const selectedAudio = shot.candidates.find(({ id }) => id === shot.selectedAudioId);
      return selectedVideo ? [{ shot, video: selectedVideo, audio: selectedAudio }] : [];
    });
    if (clips.length === shots.length) {
      setInitialAutoPlay(true);
      setIndex(0);
      setCut(clips);
    }
  }

  useEffect(() => {
    if (!onControllerReady) return;
    const readState = (): EditorPlaybackState => {
      const current = latest.current;
      const media = clipHandle.current?.getState();
      return {
        active: Boolean(current.clip),
        playing: media?.playing ?? false,
        ...(current.clip ? {
          shotId: current.clip.shot.id,
          shotTitle: current.clip.shot.title,
          shotIndex: current.index,
        } : {}),
        totalShots: current.cut?.length ?? current.shots.length,
        currentTimeSeconds: media?.currentTimeSeconds ?? 0,
        durationSeconds: media?.durationSeconds ?? (current.clip?.shot.durationSeconds ?? 0),
      };
    };

    const waitForClip = async (expectedShotId?: string): Promise<ClipHandle> => {
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        if (clipHandle.current && (!expectedShotId || latest.current.clip?.shot.id === expectedShotId)) {
          return clipHandle.current;
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      throw new Error("The Film video player did not finish loading in time.");
    };

    const controller: FilmPlaybackController = {
      getState: readState,
      async controlPlayback(input: FilmPlaybackControlInput): Promise<EditorPlaybackState> {
        const current = latest.current;
        if (input.action === "close") {
          if (current.clip && clipHandle.current) clipHandle.current.pause();
          setCut(undefined);
          setIndex(0);
          return {
            active: false,
            playing: false,
            totalShots: current.shots.length,
            currentTimeSeconds: 0,
            durationSeconds: 0,
          };
        }
        const needOpen = !current.clip || (input.shotId !== undefined && current.clip.shot.id !== input.shotId);
        if (input.action === "pause") {
          if (current.clip && clipHandle.current) clipHandle.current.pause();
          return readState();
        }
        if (needOpen) {
          const built = buildPlayableClips(input.shotId);
          if (!built) {
            throw new Error(input.shotId
              ? `Shot "${input.shotId}" does not have a selected video take to play.`
              : "No shot in this Film has a selected video take to play.");
          }
          const autoPlay = input.action === "play" || input.action === "toggle";
          setInitialAutoPlay(autoPlay);
          setCut(built.clips);
          setIndex(built.startIndex);
          const expectedId = built.clips[built.startIndex]!.shot.id;
          const handle = await waitForClip(expectedId);
          if (input.action === "seek") {
            await handle.seek(input.seconds ?? 0, false);
          } else if (input.action === "step-frame") {
            await handle.stepFrame(input.deltaFrames ?? 1, input.fps);
          } else if (autoPlay) {
            await handle.play();
          }
          return readState();
        }

        const handle = await waitForClip(current.clip?.shot.id);
        if (input.action === "play") {
          if (input.seconds !== undefined) await handle.seek(input.seconds, true);
          else await handle.play();
        } else if (input.action === "toggle") {
          if (handle.getState().playing) handle.pause();
          else await handle.play();
        } else if (input.action === "seek") {
          await handle.seek(input.seconds ?? 0, false);
        } else if (input.action === "step-frame") {
          await handle.stepFrame(input.deltaFrames ?? 1, input.fps);
        }
        return readState();
      },
    };
    onControllerReady(controller);
    return () => onControllerReady(undefined);
  }, [onControllerReady]);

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
        <FilmClip
          key={clip.shot.id}
          clip={clip}
          video={video}
          audio={audio}
          autoPlay={initialAutoPlay}
          onHandleReady={(handle) => { clipHandle.current = handle; }}
          onEnd={() => {
            if (index + 1 < cut.length) {
              setInitialAutoPlay(true);
              setIndex(index + 1);
            } else {
              setCut(undefined);
            }
          }}
        />
      </div>
    ) : null}
  </>;
}

type PlaybackSource = Pick<ReturnType<typeof useWorkspaceAssetUrl>, "url" | "error" | "loading">;

function FilmClip({ clip, video, audio, autoPlay = true, onHandleReady, onEnd }: {
  clip: Clip;
  video: PlaybackSource;
  audio: PlaybackSource;
  autoPlay?: boolean;
  onHandleReady?: (handle: ClipHandle | undefined) => void;
  onEnd: () => void;
}) {
  const { shot } = clip;
  const videoElement = useRef<HTMLVideoElement>(null);
  const audioElement = useRef<HTMLAudioElement>(null);
  const started = useRef(false);
  const ended = useRef(false);
  const autoPlayRef = useRef(autoPlay);
  autoPlayRef.current = autoPlay;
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
    if (!autoPlayRef.current) return;
    void media.play().catch((cause: unknown) => setError(filmErrorMessage(cause)));
  }

  function alignAudio(shouldPlay = true) {
    const source = videoElement.current;
    const soundtrack = audioElement.current;
    if (!source || !soundtrack || soundtrack.readyState < 1) return;
    const offset = Math.max(0, source.currentTime - start - (shot.audioOffsetSeconds ?? 0));
    if (offset >= soundtrack.duration) {
      soundtrack.pause();
      return;
    }
    soundtrack.currentTime = offset;
    if (shouldPlay && !source.paused) {
      void soundtrack.play().catch((cause: unknown) => setError(filmErrorMessage(cause)));
    }
  }

  useEffect(() => {
    const source = videoElement.current;
    const soundtrack = audioElement.current;
    if (source) source.volume = shot.videoVolume ?? 1;
    if (soundtrack) soundtrack.volume = shot.audioVolume ?? 1;
  }, [video.url, audio.url, shot.videoVolume, shot.audioVolume]);

  useEffect(() => {
    if (!onHandleReady) return;
    const waitReady = async (): Promise<HTMLVideoElement> => {
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        const media = videoElement.current;
        if (media && media.readyState >= 1) return media;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      throw new Error("The shot video did not load metadata in time.");
    };
    const clipEnd = (media: HTMLVideoElement) =>
      Math.min(Number.isFinite(media.duration) ? media.duration : start + shot.durationSeconds, shot.trimEndSeconds ?? start + shot.durationSeconds);

    const handle: ClipHandle = {
      getState() {
        const media = videoElement.current;
        const duration = media && Number.isFinite(media.duration)
          ? Math.max(0, clipEnd(media) - start)
          : shot.durationSeconds;
        const currentTime = media ? Math.max(0, media.currentTime - start) : 0;
        return {
          playing: Boolean(media && !media.paused && !media.ended),
          currentTimeSeconds: Math.round(currentTime * 1000) / 1000,
          durationSeconds: Math.round(duration * 1000) / 1000,
        };
      },
      async play() {
        const media = await waitReady();
        ended.current = false;
        started.current = true;
        autoPlayRef.current = true;
        await media.play();
        alignAudio(true);
      },
      pause() {
        autoPlayRef.current = false;
        videoElement.current?.pause();
        audioElement.current?.pause();
      },
      async seek(targetSeconds: number, shouldPlay = false) {
        const media = await waitReady();
        ended.current = false;
        started.current = true;
        autoPlayRef.current = shouldPlay;
        const end = clipEnd(media);
        const clamped = Math.max(start, Math.min(end, start + Math.max(0, targetSeconds)));
        if (!shouldPlay) {
          media.pause();
          audioElement.current?.pause();
        }
        if (Math.abs(media.currentTime - clamped) > 0.001) {
          await new Promise<void>((resolve) => {
            const done = () => {
              media.removeEventListener("seeked", done);
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(done, 1_500);
            media.addEventListener("seeked", done, { once: true });
            media.currentTime = clamped;
          });
        }
        alignAudio(shouldPlay);
        if (shouldPlay) await media.play();
      },
      async stepFrame(deltaFrames: number, fps = 24) {
        const media = await waitReady();
        const step = deltaFrames / Math.max(1, fps);
        const currentRelative = Math.max(0, media.currentTime - start);
        await this.seek(Math.max(0, currentRelative + step), false);
      },
    };
    onHandleReady(handle);
    return () => onHandleReady(undefined);
  }, [onHandleReady, shot.audioOffsetSeconds, shot.durationSeconds, shot.trimEndSeconds, start]);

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
      onPlaying={() => alignAudio(true)}
      onPause={() => audioElement.current?.pause()}
      onTimeUpdate={(event) => {
        const media = event.currentTarget;
        if (started.current && autoPlayRef.current && media.currentTime >= Math.min(media.duration, shot.trimEndSeconds ?? start + shot.durationSeconds)) complete();
      }}
      onEnded={complete}
      onError={() => setError(t("filmWorkspace.playbackFailed"))}
    /> : null}
    {audio.url ? <audio ref={audioElement} src={audio.url} onLoadedMetadata={() => alignAudio(true)} onError={() => setError(t("filmWorkspace.playbackFailed"))} /> : null}
    {shot.subtitle ? <p className="film-subtitle">{shot.subtitle}</p> : null}
    {error && video.url ? <Button size="sm" onClick={() => {
      setError(undefined);
      started.current = false;
      autoPlayRef.current = true;
      startVideo();
    }}>{t("filmWorkspace.retry")}</Button> : null}
  </div>;
}
