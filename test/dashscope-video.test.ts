import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inspectMediaTaskJournal, mediaTaskJournal } from "../src/daemon/media-task-journal.js";
import { discoverProviderModels } from "../src/daemon/provider-model-discovery.js";
import { normalizeCustomProvider } from "../src/daemon/provider-model-settings.js";
import { ProviderVideos } from "../src/daemon/provider-videos.js";
import type { VideoGenerationInput } from "../src/daemon/video-generation.js";
import type { CustomProviderDetails } from "../src/shared/contracts.js";

const baseUrl = "https://studio.cn-beijing.maas.aliyuncs.com/api/v1";
const resultUrl = "https://dashscope-result.oss-cn-beijing.aliyuncs.com/video.mp4?signed=true";
const connection = { name: "Alibaba Model Studio", baseUrl, api: "openai-completions", authentication: "api_key", preset: "dashscope", apiKey: "sk-sample" } as const;
const model = { provider: "custom.alibaba", id: "wan3.0-video-prime" };
const happyWan = { ...model, id: "happywan" };
const happyWanPrime = { ...model, id: "happywan-prime" };
const virginia = "https://studio.us-east-1.maas.aliyuncs.com/api/v1";
const mp4 = Buffer.from([0, 0, 0, 8, 102, 116, 121, 112]);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function setup(request: typeof fetch) {
  const presets = await discoverProviderModels(connection, request);
  const saved = normalizeCustomProvider({ ...connection, models: presets.models });
  const provider: CustomProviderDetails = { ...connection, id: model.provider, models: saved.models ?? [], hiddenModelIds: [] };
  const runtime = () => Promise.resolve({ getProvider: () => undefined, hasConfiguredAuth: (id: string) => id === model.provider,
    getAuth: () => Promise.resolve({ auth: { apiKey: connection.apiKey } }),
  } as unknown as ModelRuntime);
  return new ProviderVideos(runtime, request, undefined, undefined, { customProviders: () => Promise.resolve([provider]) });
}

describe("Alibaba DashScope video", () => {
  it("lists native model presets with no request and rejects an invalid workspace URL", async () => {
    const request = vi.fn<typeof fetch>();
    const videos = await setup(request);
    const catalog = await videos.catalog();
    expect(await videos.supportsResume(model)).toBe(true);
    expect(await videos.supportsResume({ provider: "custom.unknown", id: model.id })).toBe(false);
    expect(catalog.models.map(({ id, durations, maxImageReferences, referenceModes, supportsGenerateAudio }) => ({
      id, first: durations[0], last: durations.at(-1), maxImageReferences, referenceModes, supportsGenerateAudio,
    }))).toEqual([
      { id: "wan3.0-video", first: 5, last: 30, maxImageReferences: 10, referenceModes: ["reference", "frame"], supportsGenerateAudio: true },
      { id: "wan3.0-video-prime", first: 5, last: 30, maxImageReferences: 10, referenceModes: ["reference", "frame"], supportsGenerateAudio: true },
      { id: "happywan", first: 5, last: 45, maxImageReferences: 50, referenceModes: ["reference", "frame"], supportsGenerateAudio: true },
      { id: "happywan-prime", first: 5, last: 45, maxImageReferences: 50, referenceModes: ["reference", "frame"], supportsGenerateAudio: true },
    ]);
    const us = await discoverProviderModels({ ...connection, baseUrl: virginia }, request);
    expect(us.models.map(({ id }) => id)).toEqual(["wan3.0-video", "wan3.0-video-prime", "happywan-prime-us"]);
    expect(() => normalizeCustomProvider({ ...connection, models: [us.models[2]] })).toThrow("Virginia");
    await expect(discoverProviderModels({ ...connection, baseUrl: "https://example.com/api/v1" }, request)).rejects.toThrow("workspace URL");
    expect(request).not.toHaveBeenCalled();
  });

  it("submits an actual 45-second HappyWan text-video body without changing the Wan 3.0 capability range", async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ output: { task_id: "happywan-job" } }))
      .mockResolvedValueOnce(Response.json({ output: { task_status: "SUCCEEDED", video_url: resultUrl } }))
      .mockResolvedValueOnce(new Response(mp4));
    const videos = await setup(request);
    await expect(videos.generate({ prompt: "A snowy street", model, duration: 45 })).rejects.toThrow("video settings");
    await expect(videos.generate({ prompt: "A snowy street", model: happyWan, duration: 45, generateAudio: false })).resolves.toEqual({
      bytes: mp4, requestId: "happywan-job", mediaType: "video/mp4",
    });
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({ model: "happywan", input: { prompt: "A snowy street" },
      parameters: { duration: 45, resolution: "720P", ratio: "16:9", audio: false, reference_task_type: "auto" } });
  });

  it.each(["frame", "reference"] as const)("receives ordered HappyWan Prime %s input", async (referenceMode) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "ohmyfilm-happywan-"));
    directories.push(directory);
    const absolutePath = path.join(directory, "reference.webp");
    await sharp({ create: { width: 256, height: 256, channels: 3, background: "blue" } }).webp().toFile(absolutePath);
    const count = referenceMode === "frame" ? 2 : 11;
    const references = Array.from({ length: count }, () => ({ type: "image" as const, absolutePath, name: "reference.webp", mediaType: "image/webp" }));
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ output: { task_id: "image-task" } }))
      .mockResolvedValueOnce(Response.json({ output: { task_status: "SUCCEEDED", video_url: resultUrl } }))
      .mockResolvedValueOnce(new Response(mp4));
    const videos = await setup(request);
    await videos.generate({ prompt: "Continue the panning shot", model: happyWanPrime, referenceMode, references, duration: 35, aspectRatio: "adaptive" });
    const { model: id, input, parameters } = JSON.parse(String(request.mock.calls[0]?.[1]?.body));
    expect(id).toBe("happywan-prime");
    expect(input.media.map(({ type }: { type: string }) => type)).toEqual(referenceMode === "frame" ? ["first_frame", "last_frame"] : Array(count).fill("reference_image"));
    expect(parameters).toMatchObject({ reference_task_type: referenceMode === "frame" ? "auto" : "reference", duration: 35, ratio: "adaptive" });
  });

  it("uploads ordered first and last frames, retains an explicit audio false, and resumes an already submitted job", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "ohmyfilm-dashscope-"));
    directories.push(directory);
    const references: NonNullable<VideoGenerationInput["references"]> = [];
    for (const [index, background] of ["red", "blue"].entries()) {
      const name = `${index}.png`;
      const absolutePath = path.join(directory, name);
      await sharp({ create: { width: 240, height: 240, channels: 3, background } }).png().toFile(absolutePath);
      references.push({ type: "image", absolutePath, name, mediaType: "image/png" });
    }
    const input: VideoGenerationInput = { prompt: "A quiet wide shot", model, referenceMode: "frame", references, duration: 6,
      aspectRatio: "21:9", resolution: "1080p", generateAudio: false };
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ output: { task_id: "job-dashscope" } }))
      .mockRejectedValueOnce(new Error("Network interruption"))
      .mockResolvedValueOnce(Response.json({ output: { task_status: "SUCCEEDED", video_url: resultUrl } }))
      .mockResolvedValueOnce(new Response(mp4));
    const videos = await setup(request);
    await expect(videos.generate(input, undefined, { journal: await mediaTaskJournal(directory, "shot-generation") })).rejects.toThrow("network connection");
    await expect(videos.resume(input, undefined, await mediaTaskJournal(directory, "shot-generation", { resumeOnly: true }))).resolves.toEqual({ bytes: mp4, requestId: "job-dashscope", mediaType: "video/mp4" });
    expect(request.mock.calls.map(([url]) => String(url))).toEqual([
      `${baseUrl}/services/aigc/video-generation/video-synthesis`, `${baseUrl}/tasks/job-dashscope`, `${baseUrl}/tasks/job-dashscope`, resultUrl,
    ]);
    const init = request.mock.calls[0]?.[1];
    expect(init?.headers).toMatchObject({ authorization: `Bearer ${connection.apiKey}`, "x-dashscope-async": "enable" });
    const submitted = JSON.parse(String(init?.body));
    expect(submitted).toEqual({ model: model.id, input: { prompt: input.prompt, media: [
      { type: "first_frame", url: expect.stringMatching(/^data:image\/jpeg;base64,/) },
      { type: "last_frame", url: expect.stringMatching(/^data:image\/jpeg;base64,/) },
    ] }, parameters: { duration: 6, resolution: "1080P", ratio: "21:9", audio: false } });
    expect(submitted.input.media[0].url).not.toBe(submitted.input.media[1].url);
    expect(request.mock.calls[3]?.[1]?.headers).toBeUndefined();
    expect(await readFile(path.join(directory, "shot-generation.json"), "utf8")).not.toMatch(/data:image|sk-sample/);
  });

  it("uses prompt-only input for text video and rejects an unexpected result host", async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ output: { task_id: "test-job" } }))
      .mockResolvedValueOnce(Response.json({ output: { task_status: "SUCCEEDED", video_url: "https://example.com/video.mp4" } }));
    const videos = await setup(request);
    await expect(videos.generate({ prompt: "A snowy street", model })).rejects.toThrow("invalid video storage URL");
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body)).input).toEqual({ prompt: "A snowy street" });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not offer to resume a terminal provider failure", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "ohmyfilm-dashscope-"));
    directories.push(directory);
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ output: { task_id: "failed-job" } }))
      .mockResolvedValueOnce(Response.json({ output: { task_status: "FAILED", code: "InvalidParameter" } }));
    const videos = await setup(request);
    await expect(videos.generate({ prompt: "A snowy street", model }, undefined, { journal: await mediaTaskJournal(directory, "failed-shot") })).rejects.toThrow("InvalidParameter");
    expect(await inspectMediaTaskJournal(directory, "failed-shot")).toBe("missing");
  });
});
