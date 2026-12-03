import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import Fastify from "fastify";
import { ALL_FORMATS, FilePathSource, Input } from "mediabunny";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerFilmRoutes } from "../src/daemon/film-routes.js";
import { FilmStore } from "../src/daemon/film-store.js";
import { inspectMediaTaskJournal, mediaTaskJournal } from "../src/daemon/media-task-journal.js";
import { ffmpegExecutable } from "../src/daemon/media-tools.js";
import type { ProjectManager } from "../src/daemon/projects.js";
import { excludedFromProjectArchive } from "../src/daemon/project-archive.js";
import { emptyFilm, FILM_FILE, type FilmDocument } from "../src/shared/film.js";

const exec = promisify(execFile);

describe("film projects", () => {
  let workspace: string;
  let app: ReturnType<typeof Fastify>;
  let store: FilmStore;
  const prepare = vi.fn();
  const runPrepared = vi.fn();
  const file = vi.fn();
  const hasVideoRecovery = vi.fn();
  const clearVideoRecovery = vi.fn();

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), "ohmygame-film-test-"));
    app = Fastify();
    const get = vi.fn().mockImplementation((id: string) => id === "film" ? { workspacePath: workspace } : undefined);
    const addMedia: ProjectManager["addMedia"] = async (_id, name, source) => {
      const destination = path.join(workspace, "media", name);
      await mkdir(path.dirname(destination), { recursive: true });
      if ("file" in source) await copyFile(source.file, destination);
      else await writeFile(destination, source.bytes);
      return `media/${name}`;
    };
    store = new FilmStore({ projects: { get, addMedia }, tools: { prepare, runPrepared, file, hasVideoRecovery, clearVideoRecovery } });
    registerFilmRoutes(app, store);
  });

  afterEach(async () => {
    await app.close();
    await rm(workspace, { recursive: true, force: true });
    vi.resetAllMocks();
  });

  function plan(): FilmDocument {
    return {
      ...emptyFilm(), script: "A tram leaves the station.",
      scenes: [{ id: "scene-one", title: "Station", summary: "" }],
      shots: [{ id: "shot-one", sceneId: "scene-one", title: "Departure", prompt: "A tram departs", durationSeconds: 2, candidates: [] }],
    };
  }

  it("saves a portable plan and refuses a concurrent stale edit", async () => {
    const body = plan();
    const responses = await Promise.all(["First", "Second"].map((script) =>
      app.inject({ method: "PUT", url: "/projects/film/film", payload: { ...body, script } })));
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    const saved = await store.read("film");
    expect(saved.revision).toBe(1);
    expect(JSON.parse(await readFile(path.join(workspace, FILM_FILE), "utf8"))).toEqual(saved);
    expect(excludedFromProjectArchive(FILM_FILE)).toBe(false);
    await expect(store.attach("film", { revision: 1, shotId: "shot-one", path: "../outside.mp4" })).rejects.toThrow("Invalid shot attachment");
  });

  it("generates only on request and keeps earlier candidates and choices", async () => {
    const saved = await store.save("film", plan());
    expect(runPrepared).not.toHaveBeenCalled();
    prepare.mockImplementation(async (_tool, input) => input);
    runPrepared.mockImplementation(async () => ({
      id: `run-000${runPrepared.mock.calls.length}`, model: { provider: "test", id: "image" },
      createdAt: "2026-12-02T00:00:00.000Z", files: [{ name: "output.png", mediaType: "image/png" }],
    }));
    file.mockResolvedValue({ bytes: Buffer.from("generated"), mediaType: "image/png" });
    const request = { shotId: "shot-one", kind: "image" };
    const first = await store.generate("film", { ...request, revision: saved.revision });
    const second = await store.generate("film", { ...request, revision: first.revision, prompt: "Another angle" });
    expect(second.shots[0].candidates).toHaveLength(2);
    expect(second.shots[0].selectedImageId).toBe(first.shots[0].selectedImageId);
    expect(second.jobs?.map((job) => job.status)).toEqual(["succeeded", "succeeded"]);
    expect(runPrepared).toHaveBeenLastCalledWith("generate-image", { prompt: "Another angle" }, expect.any(AbortSignal), {
      projectId: "film", recoveryId: second.jobs?.[1]?.id,
    });
  });

  it("recognizes an interrupted paid generation after reopening without resubmission", async () => {
    await store.save("film", plan());
    const document = await store.read("film");
    await writeFile(path.join(workspace, FILM_FILE), JSON.stringify({ ...document, jobs: [{
      id: "old-job", shotId: "shot-one", kind: "video", prompt: "Departure", status: "running", startedAt: "2026-12-02T00:00:00.000Z",
    }] }));
    expect((await store.read("film")).jobs?.[0]?.status).toBe("interrupted");
    expect(runPrepared).not.toHaveBeenCalled();
  });

  it("resumes the recorded video with its original prepared request and refuses a missing receipt", async () => {
    const saved = await store.save("film", plan());
    const controller = new AbortController();
    const model = { provider: "plugin.example.video.provider", id: "video-model" };
    const prepared = { prompt: "A tram departs", duration: 2, aspectRatio: "16:9", resolution: "720p", model };
    prepare.mockResolvedValue(prepared);
    runPrepared.mockImplementationOnce(async () => {
      controller.abort();
      controller.signal.throwIfAborted();
    });
    await expect(store.generate("film", { revision: saved.revision, kind: "video", shotId: "shot-one" }, controller.signal)).rejects.toThrow();
    const interrupted = await store.read("film");
    const job = interrupted.jobs![0]!;
    expect(job).toMatchObject({ status: "interrupted", videoRecoveryInput: { projectId: "film", request: prepared } });
    expect(runPrepared).toHaveBeenCalledWith("generate-video", prepared, expect.any(AbortSignal), {
      projectId: "film", recoveryId: job.id, videoRecovery: "retain",
    });
    const resume = () => app.inject({ method: "POST", url: "/projects/film/film/resume", payload: { revision: interrupted.revision, jobId: job.id } });
    hasVideoRecovery.mockResolvedValueOnce(false);
    expect((await resume()).statusCode).toBe(409);
    expect(runPrepared).toHaveBeenCalledTimes(1);

    hasVideoRecovery.mockResolvedValueOnce(true);
    clearVideoRecovery.mockResolvedValueOnce(undefined);
    runPrepared.mockResolvedValueOnce({
      id: "video-result", model, createdAt: "2026-12-02T00:00:00.000Z", files: [{ name: "output.mp4", mediaType: "video/mp4" }],
    });
    file.mockResolvedValueOnce({ bytes: Buffer.from("video"), mediaType: "video/mp4" });
    const response = await resume();
    expect(response.statusCode).toBe(200);
    const completed = response.json() as FilmDocument;
    expect(completed.jobs).toHaveLength(1);
    expect(completed.jobs![0]!).toMatchObject({ id: job.id, status: "succeeded" });
    expect(completed.jobs![0]!.videoRecoveryInput).toBeUndefined();
    expect(completed.shots[0]!.selectedVideoId).toBe(completed.shots[0]!.candidates[0]!.id);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(runPrepared).toHaveBeenLastCalledWith("generate-video", prepared, expect.any(AbortSignal), {
      projectId: "film", recoveryId: job.id, videoRecovery: "resume",
    });
    expect(clearVideoRecovery).toHaveBeenCalledWith(job.id);
  });

  it("a resume-only journal cannot start a generation when the receipt is missing or unconfirmed", async () => {
    const directory = path.join(workspace, "tasks");
    const identity = { model: "plugin.example", prompt: "A tram departs" };
    const resume = async () => {
      const journal = await mediaTaskJournal(directory, "test-job", { resumeOnly: true });
      try { return await journal.begin(identity); }
      finally { journal.release(); }
    };
    expect(await resume()).toEqual({ state: "unconfirmed" });
    expect(await inspectMediaTaskJournal(directory, "test-job")).toBe("missing");
    const submitted = await mediaTaskJournal(directory, "test-job");
    try { expect(await submitted.begin(identity)).toEqual({ state: "new" }); }
    finally { submitted.release(); }
    expect(await resume()).toEqual({ state: "unconfirmed" });
    const recorded = await mediaTaskJournal(directory, "test-job");
    try {
      await recorded.begin(identity);
      await recorded.save({ id: "vendor-task" });
    } finally { recorded.release(); }
    expect(await resume()).toEqual({ state: "resume", task: { id: "vendor-task" } });
  });

  it("exports local clips with trims, mixed sound and timed subtitles", async () => {
    const ffmpeg = (args: string[]) => exec(ffmpegExecutable(), ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args], { cwd: workspace });
    await ffmpeg(["-f", "lavfi", "-i", "color=red:size=160x90:rate=25", "-t", "2", "-c:v", "libx264", "first.mp4"]);
    await ffmpeg(["-f", "lavfi", "-i", "color=blue:size=90x160:rate=30", "-f", "lavfi", "-i", "sine=frequency=440", "-t", "2", "-c:v", "libx264", "-c:a", "aac", "second.mp4"]);
    await ffmpeg(["-f", "lavfi", "-i", "sine=frequency=660", "-t", "0.6", "voice.wav"]);
    const body = plan();
    body.shots.push({ ...body.shots[0], id: "shot-two", title: "Arrival", subtitle: "Arriving now." });
    body.shots[0] = { ...body.shots[0], trimStartSeconds: 0.4, trimEndSeconds: 1.2, subtitle: "And we are off." };
    body.shots[1] = { ...body.shots[1], trimEndSeconds: 1.1, videoVolume: 0.25, audioVolume: 0.75 };
    const saved = await store.save("film", body);
    const first = await store.attach("film", { revision: saved.revision, shotId: "shot-one", path: "first.mp4" });
    const second = await store.attach("film", { revision: first.revision, shotId: "shot-two", path: "second.mp4" });
    const voiced = await store.attach("film", { revision: second.revision, shotId: "shot-two", path: "voice.wav" });
    const rendered = await store.export("film", voiced.revision);
    const result = path.join(workspace, rendered.path);
    const input = new Input({ formats: ALL_FORMATS, source: new FilePathSource(result) });
    try {
      const video = await input.getPrimaryVideoTrack();
      expect(await video?.getDisplayWidth()).toBe(1920);
      expect(await video?.getDisplayHeight()).toBe(1080);
      expect(await video?.computeDuration()).toBeCloseTo(1.9, 1);
      expect(await input.getPrimaryAudioTrack()).toBeTruthy();
    } finally {
      input.dispose();
    }
    const captions = await ffmpeg(["-i", result, "-map", "0:s:0", "-f", "srt", "-"]);
    expect(captions.stdout).toContain("00:00:00,800 --> 00:00:01,900");
    expect(captions.stdout).toContain("Arriving now.");
    expect(runPrepared).not.toHaveBeenCalled();
  }, 25_000);
});
