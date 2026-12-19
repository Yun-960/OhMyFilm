import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import yazl from "yazl";
import { registerCanvasAsset } from "../src/daemon/canvas-assets.js";
import { createFilmCostTools } from "../src/daemon/film-cost-tools.js";
import { createFilmEditTools } from "../src/daemon/film-edit-tools.js";
import { createFilmReviewTools } from "../src/daemon/film-review-tools.js";
import { createFilmScriptTools } from "../src/daemon/film-script-tools.js";
import { readFilmVideoInfo } from "../src/daemon/film-video.js";
import { ffmpegExecutable } from "../src/daemon/media-tools.js";
import type { ProjectState } from "../src/shared/contracts.js";

const execute = promisify(execFile);

async function call(tools: ToolDefinition[], name: string, params: object) {
  return tools.find((tool) => tool.name === name)!.execute("test-call", params, undefined, undefined, {} as never);
}

async function withWorkspace(run: (project: ProjectState, media: {
  addMedia: (_id: string, name: string, source: { file: string } | { bytes: Uint8Array }) => Promise<string>;
  addGeneratedAsset: (_id: string, name: string, data: Uint8Array) => Promise<string>;
}) => Promise<void>) {
  const directory = await mkdtemp(path.join(tmpdir(), "ohmyfilm-market-tools-"));
  try {
    const project = { id: "test-project", workspacePath: directory } as ProjectState;
    await run(project, {
      addMedia: async (_id, name, source) => {
        const output = path.join(directory, name);
        await ("file" in source ? copyFile(source.file, output) : writeFile(output, source.bytes));
        return name;
      },
      addGeneratedAsset: async (_id, name, bytes) => {
        await writeFile(path.join(directory, name), bytes);
        return name;
      },
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

describe("Toonflow marketplace film tools", () => {
  it("estimates early stopping, rounding and the capped budget and distinguishes unknown actual costs", async () => {
    const tools = createFilmCostTools();
    const estimate = await call(tools, "estimate_shot_budget", {
      currency: "CNY", fixedCost: 5, budget: 50,
      groups: [{ label: "Exterior", shots: 2, usableSeconds: 3, passRate: 0.5, maxAttempts: 3,
        billing: { unit: "second", rate: 2, billedSeconds: 2.2, minimumSeconds: 2.5, incrementSeconds: 1 } }],
    });
    expect(estimate.details).toMatchObject({ expectedSpend: 26, maxSpend: 41, expectedUsableSeconds: 5.25, expectedUnfilledShots: 0.25, cappedHeadroom: 9 });
    const trials = await call(tools, "compare_shot_trials", { currency: "CNY", attempts: [
      { caseId: "shared", route: "A", outcome: "accepted", usableSeconds: 3, cost: 0 },
      { caseId: "shared", route: "B", outcome: "failed" },
      { caseId: "A-only", route: "A", outcome: "rejected", cost: 8 },
    ] });
    expect(trials.details).toMatchObject({ matchedCases: ["shared"], results: [
      { route: "A", all: { knownSpend: 8 }, matched: { costPerUsableSecond: 0 } },
      { route: "B", matched: { failed: 1, costPerUsableSecond: null, unknownCostCount: 1 } },
    ] });
  });

  it("splits screenplay ranges and extracts both EPUB spine order and DOCX headings", async () => withWorkspace(async (project, media) => {
    const tools = createFilmScriptTools(project, media);
    const dir = project.workspacePath;
    const script = "TITLE: Night shift\n\n# 第1集：到来\nINT. STATION – NIGHT\n\nEPISODE 2 – DEPARTURE\nEXT. TRACKS – DAY";
    await writeFile(path.join(dir, "story.fountain"), script);
    const split = await call(tools, "split_film_episodes", { path: "story.fountain", saveSections: true });
    const { episodes } = split.details as { episodes: Array<{ title: string; startLine: number; endLine: number; path: string }> };
    expect(episodes).toMatchObject([{ title: "第1集：到来", startLine: 3, endLine: 5 }, { startLine: 6, endLine: 7 }]);
    expect(await readFile(path.join(dir, episodes[1]!.path), "utf8")).toBe("EPISODE 2 – DEPARTURE\nEXT. TRACKS – DAY");
    expect(await readFile(path.join(dir, "story.fountain"), "utf8")).toBe(script);
    await expect(call(tools, "split_film_episodes", { path: "../story.fountain" })).rejects.toThrow();

    await zip(path.join(dir, "story.epub"), {
      "META-INF/container.xml": '<container><rootfiles><rootfile full-path="OPS/main.opf"/></rootfiles></container>',
      "OPS/main.opf": '<package><manifest><item id="a" href="a.xhtml"/><item id="z" href="nested/z.xhtml"/><item id="toc" href="toc.xhtml" properties="nav"/></manifest><spine><itemref idref="toc"/><itemref idref="z"/><itemref idref="a"/></spine></package>',
      "OPS/a.xhtml": "<h2>After</h2><p>第二幕</p>",
      "OPS/nested/z.xhtml": "<h1>Before</h1><p>A &amp; B</p><script>ignored()</script>",
    });
    await zip(path.join(dir, "story.docx"), {
      "word/document.xml": '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>A title</w:t></w:r></w:p><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>',
    });
    const epub = await call(tools, "convert_film_source_text", { path: "story.epub", format: "md" });
    expect(await readFile(path.join(dir, (epub.details as { path: string }).path), "utf8")).toBe("# Before\n\nA & B\n\n## After\n\n第二幕\n");
    const docx = await call(tools, "convert_film_source_text", { path: "story.docx", format: "md" });
    expect(await readFile(path.join(dir, (docx.details as { path: string }).path), "utf8")).toBe("# A title\n\nHello\n");
  }));

  it("reviews, resizes, masks, and joins a real local video and its audio", async () => withWorkspace(async (project, media) => {
    const dir = project.workspacePath;
    const ffmpeg = ffmpegExecutable();
    await execute(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=96x64:d=1:r=30",
      "-f", "lavfi", "-i", "sine=frequency=700:duration=1", "-c:v", "libx264", "-c:a", "aac", "-shortest", path.join(dir, "shot.mp4")]);
    const review = await call(createFilmReviewTools(project, media), "review_film_video", {
      path: "shot.mp4", minimumShortEdge: 70, requireAudio: true, expectedDialogue: "你好，你是谁？", transcript: "你好你是谁",
    });
    expect(review.details).toMatchObject({ width: 96, height: 64, estimatedFps: 30, hasAudio: true, needsVisualReview: true });
    const sheet = await sharp(path.join(dir, (review.details as { contactSheet: string }).contactSheet)).metadata();
    expect(sheet).toMatchObject({ width: 864, height: 540 });

    const tools = createFilmEditTools(project, media);
    const masked = await call(tools, "mask_film_video_regions", { path: "shot.mp4", regions: [{ x: 0.25, y: 0.25, width: 0.5, height: 0.5, startSeconds: 0.15, endSeconds: 0.7 }] });
    const file = path.join(dir, (masked.details as { path: string }).path);
    const centerRed = async (time: string) => {
      const { stdout } = await execute(ffmpeg, ["-loglevel", "error", "-ss", time, "-i", file, "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "pipe:1"], { encoding: "buffer" });
      return (await sharp(stdout).extract({ left: 48, top: 32, width: 1, height: 1 }).raw().toBuffer())[0];
    };
    expect(await centerRed("0.4")).toBeLessThan(10);
    expect(await centerRed("0.8")).toBeGreaterThan(200);

    const resized = await call(tools, "resize_film_video", { path: "shot.mp4", width: 128, height: 128 });
    const resizedPath = (resized.details as { path: string }).path;
    const resizedReview = await call(createFilmReviewTools(project, media), "review_film_video", { path: resizedPath });
    expect(resizedReview.details).toMatchObject({ width: 128, height: 128, hasAudio: true });
    const joined = await call(tools, "join_film_clips", { clips: [{ path: "shot.mp4", endSeconds: 0.5 }, { path: resizedPath, startSeconds: 0.5 }] });
    const metadata = await readFilmVideoInfo(path.join(dir, (joined.details as { path: string }).path));
    expect(metadata.duration).toBeCloseTo(1);
    expect(metadata.hasAudio).toBe(true);
    expect(metadata.fps).toBeCloseTo(30, 0);
  }), 60_000);

  it("preserves source 24fps in join_film_clips and mixes multi-track audio losslessly with mix_film_audio", async () => withWorkspace(async (project, media) => {
    const dir = project.workspacePath;
    const ffmpeg = ffmpegExecutable();
    await execute(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=navy:s=160x90:d=1:r=24",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", path.join(dir, "clip24a.mp4")]);
    await execute(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=teal:s=160x90:d=1:r=24",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", path.join(dir, "clip24b.mp4")]);
    await execute(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1.5", path.join(dir, "bgm.wav")]);
    await execute(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=880:duration=0.6", path.join(dir, "narration.wav")]);

    const tools = createFilmEditTools(project, media);
    const inspected = await call(tools, "inspect_film_video", { path: "clip24a.mp4" });
    expect((inspected.details as { fps?: number }).fps).toBeCloseTo(24, 0);

    const joined = await call(tools, "join_film_clips", {
      clips: [{ path: "clip24a.mp4" }, { path: "clip24b.mp4" }],
      fps: "source",
      width: 320,
      height: 180,
    });
    const joinedPath = (joined.details as { path: string; fps: number; width: number; height: number }).path;
    expect(joined.details).toMatchObject({ width: 320, height: 180, clipCount: 2 });
    expect((joined.details as { fps: number }).fps).toBeCloseTo(24, 0);
    const joinedInfo = await readFilmVideoInfo(path.join(dir, joinedPath));
    expect(joinedInfo.width).toBe(320);
    expect(joinedInfo.height).toBe(180);
    expect(joinedInfo.fps).toBeCloseTo(24, 0);
    // Exact rational 1/24000 timebase avoids MKV's 1ms timestamp quantization (exact 2.000s, not 1.999s).
    expect(joinedInfo.duration).toBeCloseTo(2.0, 3);
    // Verify all 48 frames exist with exact 1/24000 video timebase.
    const { stderr: showinfoErr } = await execute(ffmpeg, [
      "-loglevel", "info", "-i", path.join(dir, joinedPath),
      "-map", "0:v:0", "-vf", "showinfo", "-f", "null", "-",
    ]);
    const framePts = [...showinfoErr.matchAll(/pts_time:([0-9.]+)/g)].map((m) => Number(m[1]));
    expect(framePts).toHaveLength(48);
    expect(showinfoErr).toMatch(/24k tbn/);
    expect(showinfoErr).toMatch(/duration:\s*1000\s+duration_time:0\.0416667/);

    const mixed = await call(tools, "mix_film_audio", {
      path: joinedPath,
      videoVolume: 0,
      audioTracks: [
        { path: "bgm.wav", startSeconds: 0, volume: 0.4, fadeInSeconds: 0.2, fadeOutSeconds: 0.3 },
        { path: "narration.wav", startSeconds: 0.5, trimStartSeconds: 0.1, trimEndSeconds: 0.5, volume: 1 },
      ],
    });
    const mixedPath = (mixed.details as { path: string; trackCount: number }).path;
    expect(mixed.details).toMatchObject({ width: 320, height: 180, hasAudio: true, trackCount: 2 });
    const mixedInfo = await readFilmVideoInfo(path.join(dir, mixedPath));
    expect(mixedInfo.fps).toBeCloseTo(24, 0);
    expect(mixedInfo.hasAudio).toBe(true);
    expect(mixedInfo.duration).toBeCloseTo(2, 1);

    // Impulse alignment check: alimiter=latency=1 + sample-accurate adelay align even sub-ms 24fps cut times (11/24s = 458.333ms).
    const subMsStart = 11 / 24;
    await execute(ffmpeg, [
      "-loglevel", "error", "-f", "lavfi",
      "-i", "aevalsrc=if(lt(t\\,0.01)\\,0.8\\,0):s=48000:c=stereo:d=0.05",
      path.join(dir, "pulse.wav"),
    ]);
    const pulsed = await call(tools, "mix_film_audio", {
      path: joinedPath,
      videoVolume: 0,
      audioTracks: [
        { path: "bgm.wav", startSeconds: 0, volume: 0.0001 },
        { path: "pulse.wav", startSeconds: subMsStart, volume: 1 },
      ],
    });
    const pulsedPath = (pulsed.details as { path: string }).path;
    const { stdout: pcmBuf } = await execute(ffmpeg, [
      "-loglevel", "error", "-i", path.join(dir, pulsedPath),
      "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1",
    ], { encoding: "buffer" });
    const samples = new Float32Array(pcmBuf.buffer, pcmBuf.byteOffset, Math.floor(pcmBuf.byteLength / 4));
    let firstHitSample = -1;
    for (let i = 0; i < samples.length; i += 1) {
      if (Math.abs(samples[i]!) > 0.2) { firstHitSample = i; break; }
    }
    expect(firstHitSample).toBeGreaterThan(0);
    const onsetSeconds = firstHitSample / 48000;
    expect(Math.abs(onsetSeconds - subMsStart)).toBeLessThan(0.0005);

    // Also accepts a video file containing an audio stream directly as an audioTrack (L-cut / J-cut bridge).
    const voicedClip = "voiced-bridge.mp4";
    await execute(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=blue:s=96x64:d=1:r=24",
      "-f", "lavfi", "-i", "sine=frequency=500:duration=1", "-c:v", "libx264", "-c:a", "aac", "-shortest", path.join(dir, voicedClip)]);
    const mixedFromVideo = await call(tools, "mix_film_audio", {
      path: joinedPath,
      videoVolume: 0,
      audioTracks: [{ path: voicedClip, startSeconds: 0.2, trimStartSeconds: 0.1, trimEndSeconds: 0.9, volume: 0.9 }],
    });
    const mixedFromVideoPath = (mixedFromVideo.details as { path: string }).path;
    expect((await readFilmVideoInfo(path.join(dir, mixedFromVideoPath))).hasAudio).toBe(true);
  }), 60_000);

  it("inspects a generated Canvas video, then trims time and crops picture in separate files", async () => withWorkspace(async (project, media) => {
    const dir = project.workspacePath;
    const file = path.join(dir, "generated-shot.mp4");
    const ffmpeg = ffmpegExecutable();
    const filters = [
      "drawbox=x=48:y=0:w=48:h=32:color=lime:t=fill",
      "drawbox=x=48:y=32:w=48:h=32:color=yellow:t=fill",
      "drawbox=x=48:y=32:w=48:h=32:color=blue:t=fill:enable='gte(t,1)'",
    ];
    await execute(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=96x64:d=2:r=30",
      "-f", "lavfi", "-i", "sine=frequency=700:duration=2", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono:d=2",
      "-map", "0:v:0", "-map", "1:a:0", "-map", "2:a:0", "-vf", filters.join(","),
      "-c:v", "libx264", "-c:a", "aac", "-shortest", file]);
    const sourceBytes = await readFile(file);
    const { id: assetId } = await registerCanvasAsset(dir, { name: "Generated shot", path: "generated-shot.mp4" });
    const tools = createFilmEditTools(project, media);
    const inspection = await call(tools, "inspect_film_video", { assetId });
    expect(inspection.details).toMatchObject({ path: "generated-shot.mp4", width: 96, height: 64, hasAudio: true });
    expect((inspection.details as { durationSeconds: number }).durationSeconds).toBeCloseTo(2, 1);

    const trimmed = await call(tools, "trim_film_video", { assetId, startSeconds: 1.1, endSeconds: 1.7 });
    const cropped = await call(tools, "crop_film_video", { path: "generated-shot.mp4", x: 52, y: 34, width: 32, height: 24 });
    const trimPath = (trimmed.details as { path: string }).path;
    const cropPath = (cropped.details as { path: string }).path;
    expect(new Set([trimPath, cropPath, "generated-shot.mp4"]).size).toBe(3);
    expect(trimmed.details).toMatchObject({ sourcePath: "generated-shot.mp4", width: 96, height: 64, hasAudio: true,
      artifact: { type: "video", path: trimPath, mediaType: "video/mp4" } });
    expect(cropped.details).toMatchObject({ sourcePath: "generated-shot.mp4", width: 32, height: 24, hasAudio: true,
      artifact: { type: "video", path: cropPath, mediaType: "video/mp4" } });
    expect((await readFilmVideoInfo(path.join(dir, trimPath))).duration).toBeCloseTo(0.6, 1);
    expect((await readFilmVideoInfo(path.join(dir, cropPath))).duration).toBeCloseTo(2, 1);

    const frame = async (input: string) => (await execute(ffmpeg, ["-loglevel", "error", "-i", path.join(dir, input),
      "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "pipe:1"], { encoding: "buffer" })).stdout;
    const trimFrame = await frame(trimPath);
    const trimPixel = await sharp(trimFrame).extract({ left: 68, top: 45, width: 1, height: 1 }).raw().toBuffer();
    expect(trimPixel[0]).toBeLessThan(35);
    expect(trimPixel[1]).toBeLessThan(35);
    expect(trimPixel[2]).toBeGreaterThan(200);
    const cropFrame = await frame(cropPath);
    expect(await sharp(cropFrame).metadata()).toMatchObject({ width: 32, height: 24 });
    const cropPixel = await sharp(cropFrame).extract({ left: 16, top: 12, width: 1, height: 1 }).raw().toBuffer();
    expect(cropPixel[0]).toBeGreaterThan(200);
    expect(cropPixel[1]).toBeGreaterThan(200);
    expect(cropPixel[2]).toBeLessThan(35);
    for (const output of [trimPath, cropPath]) {
      const { stdout: pcm } = await execute(ffmpeg, ["-loglevel", "error", "-i", path.join(dir, output),
        "-map", "0:a:0", "-t", "0.12", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"], { encoding: "buffer" });
      expect(pcm.length).toBeGreaterThan(1_000);
      const samples = new Int16Array(Uint8Array.from(pcm).buffer);
      expect(samples.some((sample) => Math.abs(sample) > 100)).toBe(true);
    }
    expect(await readFile(file)).toEqual(sourceBytes);

    await execute(ffmpeg, ["-loglevel", "error", "-display_rotation:v:0", "90", "-i", file, "-map", "0:v:0",
      "-c", "copy", path.join(dir, "portrait.mp4")]);
    const portrait = await call(tools, "inspect_film_video", { path: "portrait.mp4" });
    expect(portrait.details).toMatchObject({ width: 64, height: 96, hasAudio: false });
    const portraitCrop = await call(tools, "crop_film_video", { path: "portrait.mp4", x: 34, y: 4, width: 20, height: 24 });
    expect(portraitCrop.details).toMatchObject({ width: 20, height: 24, hasAudio: false });
    const portraitFrame = await frame((portraitCrop.details as { path: string }).path);
    const portraitPixel = await sharp(portraitFrame).extract({ left: 10, top: 12, width: 1, height: 1 }).raw().toBuffer();
    expect(portraitPixel[0]).toBeGreaterThan(200);
    expect(portraitPixel[1]).toBeGreaterThan(200);
    expect(portraitPixel[2]).toBeLessThan(35);
  }), 60_000);

  it("rejects invalid video edits and sources outside the project without saving derivatives", async () => withWorkspace(async (project, media) => {
    const file = "local-shot.mp4";
    await execute(ffmpegExecutable(), ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=96x64:d=1:r=30",
      "-c:v", "libx264", path.join(project.workspacePath, file)]);
    const tools = createFilmEditTools(project, media);
    await expect(call(tools, "trim_film_video", { path: file, startSeconds: 0.8, endSeconds: 0.2 })).rejects.toThrow(/time range/i);
    await expect(call(tools, "trim_film_video", { path: file, startSeconds: 0, endSeconds: 2 })).rejects.toThrow(/time range/i);
    await expect(call(tools, "crop_film_video", { path: file, x: 80, y: 0, width: 32, height: 32 })).rejects.toThrow(/crop rectangle/i);
    await expect(call(tools, "crop_film_video", { path: file, x: 0, y: 0, width: 31, height: 32 })).rejects.toThrow(/even/i);
    await expect(call(tools, "inspect_film_video", {})).rejects.toThrow();
    await expect(call(tools, "inspect_film_video", { path: file, assetId: "foreign-asset" })).rejects.toThrow();
    await expect(call(tools, "mix_film_audio", {
      path: file,
      audioTracks: [{ path: file, startSeconds: 0 }],
    })).rejects.toThrow(/does not contain an audio track/i);
    await withWorkspace(async (other) => {
      const outside = path.join(other.workspacePath, file);
      await copyFile(path.join(project.workspacePath, file), outside);
      const { id } = await registerCanvasAsset(other.workspacePath, { name: "Other project's clip", path: file });
      const outsidePath = path.relative(project.workspacePath, outside).split(path.sep).join("/");
      await expect(call(tools, "trim_film_video", { path: outsidePath, startSeconds: 0, endSeconds: 0.5 })).rejects.toThrow();
      await expect(call(tools, "crop_film_video", { assetId: id, x: 0, y: 0, width: 32, height: 32 })).rejects.toThrow();
    });
    expect(await readdir(project.workspacePath)).toEqual([file]);
  }), 60_000);

  it("preserves exact frame counts and last-frame markers for NTSC fractional frame rates (23.976, 29.97, 59.94)", async () => withWorkspace(async (project, media) => {
    const dir = project.workspacePath;
    const ffmpeg = ffmpegExecutable();
    const tools = createFilmEditTools(project, media);
    const cases = [
      { label: "23976", rate: "24000/1001", displayFps: 23.976, framesPerClip: 120, tbn: "24k tbn" },
      { label: "2997", rate: "30000/1001", displayFps: 29.97, framesPerClip: 150, tbn: "30k tbn" },
      { label: "5994", rate: "60000/1001", displayFps: 59.94, framesPerClip: 300, tbn: "60k tbn" },
    ] as const;

    for (const item of cases) {
      const clipName = `ntsc-${item.label}.mp4`;
      await execute(ffmpeg, [
        "-loglevel", "error",
        "-f", "lavfi",
        "-i", `color=c=black:s=64x36:r=${item.rate}`,
        "-vf", `drawbox=x=0:y=0:w=64:h=36:color=white:t=fill:enable='eq(n,${item.framesPerClip - 1})'`,
        "-frames:v", String(item.framesPerClip),
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        path.join(dir, clipName),
      ]);

      const info = await readFilmVideoInfo(path.join(dir, clipName));
      expect(info.frameCount).toBe(item.framesPerClip);
      expect(info.fps).toBe(item.displayFps);

      const joined = await call(tools, "join_film_clips", {
        clips: [{ path: clipName }, { path: clipName }],
        fps: "source",
        width: 64,
        height: 36,
      });
      const joinedPath = (joined.details as { path: string; fps: number }).path;
      expect((joined.details as { fps: number }).fps).toBe(item.displayFps);

      const { stderr: showinfo } = await execute(ffmpeg, [
        "-loglevel", "info", "-i", path.join(dir, joinedPath),
        "-map", "0:v:0", "-vf", "showinfo", "-f", "null", "-",
      ]);
      const means = [...showinfo.matchAll(/mean:\[(\d+)/g)].map((m) => Number(m[1]));
      expect(means).toHaveLength(item.framesPerClip * 2);
      expect(showinfo).toContain(item.tbn);
      expect(showinfo).toMatch(/duration:\s*1001\b/);
      // Both clips' white last-frame markers must be preserved on exact last frames (and preceded by black).
      expect(means[item.framesPerClip - 2]).toBeLessThan(30);
      expect(means[item.framesPerClip - 1]).toBeGreaterThan(200);
      expect(means[item.framesPerClip]).toBeLessThan(30);
      expect(means[item.framesPerClip * 2 - 2]).toBeLessThan(30);
      expect(means[item.framesPerClip * 2 - 1]).toBeGreaterThan(200);
    }
  }), 90_000);

  it("preserves full duration and tail audio/video on VFR sources without truncating to packetCount/fps", async () => withWorkspace(async (project, media) => {
    const dir = project.workspacePath;
    const ffmpeg = ffmpegExecutable();
    const tools = createFilmEditTools(project, media);
    // Construct a true 6.000s VFR video: 3s @ 30fps black (90 frames), 2s @ 15fps black (30 frames),
    // and 1s @ 15fps white (15 frames) -> 135 packets over 6.000s, with a loud 1kHz beep in [5.2s..5.8s].
    await execute(ffmpeg, [
      "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=64x36:r=30:d=3",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-video_track_timescale", "30000",
      path.join(dir, "vfr-a.mp4"),
    ]);
    await execute(ffmpeg, [
      "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=64x36:r=15:d=2",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-video_track_timescale", "30000",
      path.join(dir, "vfr-b.mp4"),
    ]);
    await execute(ffmpeg, [
      "-loglevel", "error", "-f", "lavfi", "-i", "color=c=white:s=64x36:r=15:d=1",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-video_track_timescale", "30000",
      path.join(dir, "vfr-c.mp4"),
    ]);
    await writeFile(path.join(dir, "vfr.ffconcat"), "ffconcat version 1.0\nfile 'vfr-a.mp4'\nfile 'vfr-b.mp4'\nfile 'vfr-c.mp4'\n", "utf8");
    await execute(ffmpeg, [
      "-loglevel", "error",
      "-f", "concat", "-safe", "0", "-i", path.join(dir, "vfr.ffconcat"),
      "-f", "lavfi", "-i", "aevalsrc=if(between(t\\,5.2\\,5.8)\\,0.7*sin(2*PI*1000*t)\\,0):s=48000:c=stereo:d=6",
      "-map", "0:v:0", "-map", "1:a:0",
      "-c:v", "copy", "-fps_mode", "passthrough", "-c:a", "aac", "-b:a", "128k",
      path.join(dir, "vfr-6s.mp4"),
    ]);

    const info = await readFilmVideoInfo(path.join(dir, "vfr-6s.mp4"));
    expect(info.duration).toBeCloseTo(6.0, 1);
    expect(info.frameCount).toBe(135);

    for (const targetFps of ["source", 30] as const) {
      const joined = await call(tools, "join_film_clips", {
        clips: [{ path: "vfr-6s.mp4" }],
        fps: targetFps,
        width: 64,
        height: 36,
      });
      const outPath = (joined.details as { path: string; durationSeconds: number }).path;
      expect((joined.details as { durationSeconds: number }).durationSeconds).toBeCloseTo(6.0, 1);
      const outInfo = await readFilmVideoInfo(path.join(dir, outPath));
      expect(outInfo.duration).toBeCloseTo(6.0, 1);
      // Verify the white tail frame at 5.5s is preserved.
      const { stdout: tailPng } = await execute(ffmpeg, [
        "-loglevel", "error", "-ss", "5.5", "-i", path.join(dir, outPath),
        "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "pipe:1",
      ], { encoding: "buffer" });
      const px = await sharp(tailPng).extract({ left: 32, top: 18, width: 1, height: 1 }).raw().toBuffer();
      expect(px[0]).toBeGreaterThan(200);
      // Verify the audio beep in [5.2s..5.8s] is preserved.
      const { stdout: pcm } = await execute(ffmpeg, [
        "-loglevel", "error", "-ss", "5.25", "-t", "0.4", "-i", path.join(dir, outPath),
        "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1",
      ], { encoding: "buffer" });
      const samples = new Float32Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 4));
      let peak = 0;
      for (let i = 0; i < samples.length; i += 1) peak = Math.max(peak, Math.abs(samples[i]!));
      expect(peak).toBeGreaterThan(0.3);
    }
  }), 90_000);

  it("keeps gapless sample-exact audio and tail markers when joining 7 short fractional-FPS clips", async () => withWorkspace(async (project, media) => {
    const dir = project.workspacePath;
    const ffmpeg = ffmpegExecutable();
    const tools = createFilmEditTools(project, media);
    await execute(ffmpeg, [
      "-loglevel", "error", "-f", "lavfi",
      "-i", "aevalsrc=if(lt(t\\,0.015)\\,0.85\\,0):s=48000:c=stereo:d=0.05",
      path.join(dir, "global-marker.wav"),
    ]);

    const shortCases = [
      { label: "2997-23f", rate: "30000/1001", num: 30000, den: 1001, framesPerClip: 23 },
      { label: "5994-37f", rate: "60000/1001", num: 60000, den: 1001, framesPerClip: 37 },
    ] as const;

    for (const item of shortCases) {
      const clipSeconds = (item.framesPerClip * item.den) / item.num;
      const clipSamples = Math.round(clipSeconds * 48_000);
      const tailMarkerStart = clipSeconds - 0.012;
      const clipName = `short-${item.label}.mp4`;
      await execute(ffmpeg, [
        "-loglevel", "error",
        "-f", "lavfi", "-i", `color=c=black:s=64x36:r=${item.rate}`,
        "-f", "lavfi", "-i", `aevalsrc=if(between(t\\,${tailMarkerStart.toFixed(6)}\\,${(tailMarkerStart + 0.005).toFixed(6)})\\,0.35\\,0):s=48000:c=stereo:d=${(clipSeconds + 0.05).toFixed(6)}`,
        "-filter_complex", `[0:v:0]trim=end_frame=${item.framesPerClip},setpts=PTS-STARTPTS[v];[1:a:0]atrim=end_sample=${clipSamples},asetpts=N/SR/TB[a]`,
        "-map", "[v]", "-map", "[a]",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "192k",
        path.join(dir, clipName),
      ]);

      const clip7StartSeconds = (6 * item.framesPerClip * item.den) / item.num;
      const joined = await call(tools, "join_film_clips", {
        clips: Array.from({ length: 7 }, () => ({ path: clipName })),
        fps: "source",
        width: 64,
        height: 36,
        audioTracks: [{ path: "global-marker.wav", startSeconds: clip7StartSeconds, volume: 1 }],
      });
      const outPath = (joined.details as { path: string; frameCount: number }).path;
      expect((joined.details as { frameCount: number }).frameCount).toBe(item.framesPerClip * 7);

      const { stdout: pcmBuf } = await execute(ffmpeg, [
        "-loglevel", "error", "-i", path.join(dir, outPath),
        "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1",
      ], { encoding: "buffer" });
      const samples = new Float32Array(pcmBuf.buffer, pcmBuf.byteOffset, Math.floor(pcmBuf.byteLength / 4));
      const expectedTotalSamples = Math.round((7 * item.framesPerClip * item.den * 48_000) / item.num);
      // Audio length matches full cumulative duration (no ~20ms/clip truncation).
      expect(samples.length).toBeGreaterThanOrEqual(expectedTotalSamples - 128);

      // Verify the 7th clip's tail marker (10ms before end) is preserved.
      const tail7Center = Math.round(((6 * item.framesPerClip * item.den) / item.num + tailMarkerStart + 0.0025) * 48_000);
      let tail7Peak = 0;
      for (let i = Math.max(0, tail7Center - 240); i < Math.min(samples.length, tail7Center + 240); i += 1) {
        tail7Peak = Math.max(tail7Peak, Math.abs(samples[i]!));
      }
      expect(tail7Peak).toBeGreaterThan(0.15);

      // Verify the global audio track marker (amp 0.85, well above clip 6's 0.35 tail marker) lands right on clip7StartSeconds (< 1ms, NOT +129ms!).
      const searchStart = Math.max(0, Math.round((clip7StartSeconds - 0.004) * 48_000));
      const searchEnd = Math.min(samples.length, Math.round((clip7StartSeconds + 0.05) * 48_000));
      let globalOnset = -1;
      for (let i = searchStart; i < searchEnd; i += 1) {
        if (Math.abs(samples[i]!) > 0.55) { globalOnset = i; break; }
      }
      expect(globalOnset).toBeGreaterThan(0);
      expect(Math.abs(globalOnset / 48_000 - clip7StartSeconds)).toBeLessThan(0.001);
    }
  }), 90_000);

  it("supports keyframed dynamic pan/follow reframing in crop_film_video", async () => withWorkspace(async (project, media) => {
    const dir = project.workspacePath;
    const ffmpeg = ffmpegExecutable();
    const tools = createFilmEditTools(project, media);
    await execute(ffmpeg, [
      "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=128x64:d=1:r=24",
      "-vf", "drawbox=x=64:y=0:w=64:h=64:color=blue:t=fill",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      path.join(dir, "split-pan.mp4"),
    ]);

    const cropped = await call(tools, "crop_film_video", {
      path: "split-pan.mp4",
      width: 32,
      height: 32,
      keyframes: [
        { atSeconds: 0, x: 8, y: 16 },
        { atSeconds: 0.9, x: 88, y: 16 },
      ],
      easing: "ease-in-out",
    });
    const outPath = (cropped.details as { path: string }).path;
    const sampleAt = async (ss: string) => {
      const { stdout: png } = await execute(ffmpeg, [
        "-loglevel", "error", "-ss", ss, "-i", path.join(dir, outPath),
        "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "pipe:1",
      ], { encoding: "buffer" });
      return sharp(png).extract({ left: 16, top: 16, width: 1, height: 1 }).raw().toBuffer();
    };
    const startPx = await sampleAt("0.04");
    const endPx = await sampleAt("0.92");
    expect(startPx[0]).toBeGreaterThan(200);
    expect(startPx[2]).toBeLessThan(35);
    expect(endPx[2]).toBeGreaterThan(200);
    expect(endPx[0]).toBeLessThan(35);
  }), 60_000);

  it("handles VFR dynamic crop without stuttering, reframes with dynamic zoom at 29.97fps, and tracks a moving subject via optical flow", async () => withWorkspace(async (project, media) => {
    const dir = project.workspacePath;
    const ffmpeg = ffmpegExecutable();
    const tools = createFilmEditTools(project, media);

    // 1. VFR dynamic crop: passthrough preserves original 45 VFR frames (1s@30fps + 1s@15fps), while fps:30 renders smooth 60 CFR frames.
    await execute(ffmpeg, [
      "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=96x48:r=30:d=1",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-video_track_timescale", "30000",
      path.join(dir, "vc-a.mp4"),
    ]);
    await execute(ffmpeg, [
      "-loglevel", "error", "-f", "lavfi", "-i", "color=c=blue:s=96x48:r=15:d=1",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-video_track_timescale", "30000",
      path.join(dir, "vc-b.mp4"),
    ]);
    await writeFile(path.join(dir, "vc.ffconcat"), "ffconcat version 1.0\nfile 'vc-a.mp4'\nfile 'vc-b.mp4'\n", "utf8");
    await execute(ffmpeg, [
      "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", path.join(dir, "vc.ffconcat"),
      "-c:v", "copy", "-fps_mode", "passthrough", path.join(dir, "vfr-crop.mp4"),
    ]);
    const vfrPass = await call(tools, "crop_film_video", {
      path: "vfr-crop.mp4",
      width: 32,
      height: 32,
      keyframes: [{ atSeconds: 0, x: 0, y: 8 }, { atSeconds: 1.9, x: 64, y: 8 }],
      fps: "source",
    });
    expect((vfrPass.details as { frameCount?: number }).frameCount).toBe(45);
    const vfrCfr = await call(tools, "crop_film_video", {
      path: "vfr-crop.mp4",
      width: 32,
      height: 32,
      keyframes: [{ atSeconds: 0, x: 0, y: 8 }, { atSeconds: 1.9, x: 64, y: 8 }],
      fps: 30,
    });
    expect((vfrCfr.details as { frameCount?: number }).frameCount).toBe(60);

    // 2. Dynamic zoom + pan (reframe_film_video) at 29.97fps (30000/1001) preserving exact frame count, 1001 ticks, and AAC audio.
    await execute(ffmpeg, [
      "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=navy:s=160x90:r=30000/1001",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2.1",
      "-filter_complex", "[0:v:0]drawbox=x=60:y=25:w=40:h=40:color=yellow:t=fill,trim=end_frame=60,setpts=PTS-STARTPTS[v];[1:a:0]atrim=end_sample=96096,asetpts=N/SR/TB[a]",
      "-map", "[v]", "-map", "[a]",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-video_track_timescale", "30000",
      "-c:a", "aac", "-b:a", "128k",
      path.join(dir, "zoom-src.mp4"),
    ]);
    const reframed = await call(tools, "reframe_film_video", {
      path: "zoom-src.mp4",
      width: 160,
      height: 90,
      fps: "source",
      easing: "ease-in-out",
      keyframes: [
        { atSeconds: 0, centerX: 80, centerY: 45, zoom: 1 },
        { atSeconds: 2, centerX: 80, centerY: 45, zoom: 2 },
      ],
    });
    const reframedPath = (reframed.details as { path: string; frameCount?: number; hasAudio?: boolean; targetFps?: number }).path;
    expect(reframed.details).toMatchObject({ frameCount: 60, hasAudio: true, targetFps: 29.97 });
    const { stderr: zShowinfo } = await execute(ffmpeg, [
      "-loglevel", "info", "-i", path.join(dir, reframedPath),
      "-map", "0:v:0", "-vf", "showinfo", "-f", "null", "-",
    ]);
    expect(zShowinfo).toContain("30k tbn");
    expect(zShowinfo).toMatch(/duration:\s*1001\b/);
    // Also verify cross-aspect 16:9 -> 9:16 reframing up to 6x zoom (past legacy 3.16x cap!):
    // An 18px centered white marker in 640x360 reframed to 180x320 must scale ~16px at 1x and ~96px at 6x.
    await execute(ffmpeg, [
      "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=black:s=640x360:r=24:d=0.5",
      "-vf", "drawbox=x=311:y=171:w=18:h=18:color=white:t=fill",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      path.join(dir, "marker-16x9.mp4"),
    ]);
    const measureWhiteWidth = async (relPath: string): Promise<number> => {
      const { stdout } = await execute(ffmpeg, [
        "-loglevel", "error", "-i", path.join(dir, relPath),
        "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1",
      ], { encoding: "buffer" as never });
      const raw = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout, "binary");
      let count = 0;
      for (let x = 0; x < 180; x += 1) {
        if (raw[160 * 180 + x]! > 180) count += 1;
      }
      return count;
    };
    const portrait1x = await call(tools, "reframe_film_video", {
      path: "marker-16x9.mp4",
      width: 180,
      height: 320,
      keyframes: [
        { atSeconds: 0, centerX: 320, centerY: 180, zoom: 1 },
        { atSeconds: 0.5, centerX: 320, centerY: 180, zoom: 1 },
      ],
    });
    const portrait6x = await call(tools, "reframe_film_video", {
      path: "marker-16x9.mp4",
      width: 180,
      height: 320,
      keyframes: [
        { atSeconds: 0, centerX: 320, centerY: 180, zoom: 6 },
        { atSeconds: 0.5, centerX: 320, centerY: 180, zoom: 6 },
      ],
    });
    expect(portrait6x.details).toMatchObject({ width: 180, height: 320, inputFrameRateMode: "cfr", outputFrameRateMode: "cfr" });
    const w1x = await measureWhiteWidth((portrait1x.details as { path: string }).path);
    const w6x = await measureWhiteWidth((portrait6x.details as { path: string }).path);
    expect(w1x).toBeGreaterThanOrEqual(14);
    expect(w1x).toBeLessThanOrEqual(18);
    expect(w6x).toBeGreaterThanOrEqual(90);
    expect(w6x).toBeLessThanOrEqual(102);

    // 3. Lightweight pyramidal LK optical-flow tracking (track_film_subject): normal, truncation reporting, occlusion re-acquisition, and permanent exit.
    await execute(ffmpeg, [
      "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=0x202020:s=240x136:r=24:d=1",
      "-f", "lavfi", "-i", "color=c=white:s=36x36:r=24:d=1",
      "-filter_complex", [
        "[1:v]drawbox=x=6:y=6:w=24:h=24:color=black:t=fill,drawbox=x=12:y=12:w=12:h=12:color=white:t=fill,drawbox=x=16:y=16:w=4:h=4:color=black:t=fill[fg]",
        "[0:v][fg]overlay=x='24+120*t':y='24+48*t'",
      ].join(";"),
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      path.join(dir, "moving-subject.mp4"),
    ]);
    const tracked = await call(tools, "track_film_subject", {
      path: "moving-subject.mp4",
      target: { x: 20, y: 20, width: 44, height: 44 },
      cropWidth: 80,
      cropHeight: 80,
      smoothing: 0.4,
      maxKeyframes: 12,
    });
    const td = tracked.details as {
      method: string;
      frameCount: number;
      sourceFrameCount: number;
      processedFrameCount: number;
      coverageRatio: number;
      truncated: boolean;
      averageConfidence: number;
      averageFlowConfidence: number;
      averageAppearanceConfidence: number;
      lostRanges: Array<{ startSeconds: number; endSeconds: number }>;
      reacquiredAtSeconds: number[];
      requiresReview: boolean;
      keyframes: Array<{ atSeconds: number; centerX: number; centerY: number }>;
      cropKeyframes?: Array<{ atSeconds: number; x: number; y: number }>;
    };
    expect(td.method).toBe("optical-flow");
    expect(td.frameCount).toBe(24);
    expect(td.sourceFrameCount).toBe(24);
    expect(td.processedFrameCount).toBe(24);
    expect(td.coverageRatio).toBe(1);
    expect(td.truncated).toBe(false);
    expect(td.averageConfidence).toBeGreaterThan(0.5);
    expect(td.averageAppearanceConfidence).toBeGreaterThan(0.7);
    expect(td.lostRanges).toEqual([]);
    expect(td.requiresReview).toBe(false);
    // Initial center ~(42, 42), final center at t=23/24 ~(157, 88).
    expect(td.keyframes[0]!.centerX).toBeCloseTo(42, -1);
    expect(td.keyframes.at(-1)!.centerX).toBeGreaterThan(135);
    expect(td.keyframes.at(-1)!.centerY).toBeGreaterThan(72);
    expect(td.cropKeyframes?.length).toBeGreaterThanOrEqual(2);

    // Explicit truncation metadata when maxFrames stops before end of clip.
    const truncatedTrack = await call(tools, "track_film_subject", {
      path: "moving-subject.mp4",
      target: { x: 20, y: 20, width: 44, height: 44 },
      maxFrames: 12,
    });
    expect(truncatedTrack.details).toMatchObject({
      sourceFrameCount: 24,
      processedFrameCount: 12,
      coverageRatio: 0.5,
      truncated: true,
      requiresReview: true,
    });

    // Occlusion + re-acquisition: subject hidden between t=0.6s..1.1s, then reappears further right -> re-acquires instead of locking onto background!
    await execute(ffmpeg, [
      "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=0x202020:s=240x136:r=24:d=2",
      "-f", "lavfi", "-i", "color=c=white:s=36x36:r=24:d=2",
      "-filter_complex", [
        "[1:v]drawbox=x=6:y=6:w=24:h=24:color=black:t=fill,drawbox=x=12:y=12:w=12:h=12:color=white:t=fill,drawbox=x=16:y=16:w=4:h=4:color=black:t=fill[fg]",
        "[0:v][fg]overlay=x='16+84*t':y='48':enable='not(between(t,0.6,1.1))'",
      ].join(";"),
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      path.join(dir, "occluded-subject.mp4"),
    ]);
    const occluded = (await call(tools, "track_film_subject", {
      path: "occluded-subject.mp4",
      target: { x: 12, y: 44, width: 44, height: 44 },
      smoothing: 0.2,
    })).details as typeof td;
    expect(occluded.requiresReview).toBe(true);
    expect(occluded.lostRanges.length).toBeGreaterThanOrEqual(1);
    expect(occluded.lostRanges[0]!.endSeconds - occluded.lostRanges[0]!.startSeconds).toBeGreaterThan(0.3);
    expect(occluded.reacquiredAtSeconds.length).toBeGreaterThanOrEqual(1);
    // Final center at t=47/24 (~1.958s): 16 + 84*1.958 + 18 ≈ 198.5 -> must re-acquire near right side, NOT stuck at ~84!
    expect(occluded.keyframes.at(-1)!.centerX).toBeGreaterThan(175);

    // Permanent target exit: disappears at t=0.6s and never returns -> stays lost until end without locking onto background!
    await execute(ffmpeg, [
      "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=0x202020:s=240x136:r=24:d=1.5",
      "-f", "lavfi", "-i", "color=c=white:s=36x36:r=24:d=1.5",
      "-filter_complex", [
        "[1:v]drawbox=x=6:y=6:w=24:h=24:color=black:t=fill,drawbox=x=12:y=12:w=12:h=12:color=white:t=fill,drawbox=x=16:y=16:w=4:h=4:color=black:t=fill[fg]",
        "[0:v][fg]overlay=x='20+80*t':y='48':enable='lt(t,0.6)'",
      ].join(";"),
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      path.join(dir, "exiting-subject.mp4"),
    ]);
    const exited = (await call(tools, "track_film_subject", {
      path: "exiting-subject.mp4",
      target: { x: 16, y: 44, width: 44, height: 44 },
    })).details as typeof td;
    expect(exited.requiresReview).toBe(true);
    expect(exited.lostRanges.length).toBeGreaterThanOrEqual(1);
    expect(exited.lostRanges.at(-1)!.endSeconds).toBeGreaterThan(1.3);
    expect(exited.reacquiredAtSeconds).toEqual([]);

    // Tracked cropKeyframes plug straight into crop_film_video.
    const followed = await call(tools, "crop_film_video", {
      path: "moving-subject.mp4",
      width: 80,
      height: 80,
      keyframes: td.cropKeyframes!,
      easing: "linear",
    });
    expect(followed.details).toMatchObject({ width: 80, height: 80 });

    // 4. VFR tracking truncation detection: 45 raw packets over 2s (60 resampled frames @ 30fps) with maxFrames=45 MUST report truncated=true!
    const vfrTrunc = await call(tools, "track_film_subject", {
      path: "vfr-crop.mp4",
      target: { x: 10, y: 10, width: 24, height: 24 },
      maxFrames: 45,
    });
    expect(vfrTrunc.details).toMatchObject({
      sourceFrameCount: 45,
      processedFrameCount: 45,
      truncated: true,
      requiresReview: true,
    });
    expect((vfrTrunc.details as { expectedSampleCount: number; coverageRatio: number }).expectedSampleCount).toBeGreaterThan(45);
    expect((vfrTrunc.details as { coverageRatio: number }).coverageRatio).toBeLessThan(1);

    // 5. Late-clip VFR switch (> 256 packets before switch) must be detected across full video so reframe_film_video preserves full A/V duration!
    await execute(ffmpeg, [
      "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=navy:s=160x90:r=30:d=9.5",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-video_track_timescale", "30000",
      path.join(dir, "late-vfr-a.mp4"),
    ]);
    await execute(ffmpeg, [
      "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=white:s=160x90:r=15:d=2.5",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-video_track_timescale", "30000",
      path.join(dir, "late-vfr-b.mp4"),
    ]);
    await writeFile(path.join(dir, "late-vfr.txt"), [
      `file '${path.join(dir, "late-vfr-a.mp4").replace(/'/g, "'\\''")}'`,
      `file '${path.join(dir, "late-vfr-b.mp4").replace(/'/g, "'\\''")}'`,
    ].join("\n"));
    await execute(ffmpeg, [
      "-loglevel", "error",
      "-f", "concat", "-safe", "0", "-i", path.join(dir, "late-vfr.txt"),
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=12",
      "-map", "0:v:0", "-map", "1:a:0",
      "-c:v", "copy", "-c:a", "aac", "-b:a", "128k",
      path.join(dir, "late-vfr-av.mp4"),
    ]);
    const lateReframed = await call(tools, "reframe_film_video", {
      path: "late-vfr-av.mp4",
      width: 160,
      height: 90,
      fps: "source",
      keyframes: [
        { atSeconds: 0, centerX: 80, centerY: 45, zoom: 1 },
        { atSeconds: 12, centerX: 80, centerY: 45, zoom: 1.5 },
      ],
    });
    const lateDetails = lateReframed.details as { durationSeconds: number; inputFrameRateMode: string; outputFrameRateMode: string };
    expect(lateDetails.inputFrameRateMode).toBe("vfr");
    expect(lateDetails.outputFrameRateMode).toBe("cfr");
    expect(lateDetails.durationSeconds).toBeGreaterThan(11.8);
    expect(lateDetails.durationSeconds).toBeLessThan(12.2);

    // 6. High-res small target (24x24 inside 1920x1080) preserves exact center (972, 492) without box-min-size bias + supports anchorTargets.
    await execute(ffmpeg, [
      "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=0x202020:s=1920x1080:r=24:d=0.5",
      "-vf", "drawbox=x=960:y=480:w=24:h=24:color=white:t=fill,drawbox=x=966:y=486:w=12:h=12:color=black:t=fill",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      path.join(dir, "small-target-1080p.mp4"),
    ]);
    const smallTracked = (await call(tools, "track_film_subject", {
      path: "small-target-1080p.mp4",
      target: { x: 960, y: 480, width: 24, height: 24 },
      anchorTargets: [{ atSeconds: 0.25, x: 960, y: 480, width: 24, height: 24 }],
    })).details as typeof td;
    expect(Math.abs(smallTracked.keyframes[0]!.centerX - 972)).toBeLessThanOrEqual(2);
    expect(Math.abs(smallTracked.keyframes[0]!.centerY - 492)).toBeLessThanOrEqual(2);
    expect(Math.abs(smallTracked.keyframes.at(-1)!.centerX - 972)).toBeLessThanOrEqual(3);
    expect(Math.abs(smallTracked.keyframes.at(-1)!.centerY - 492)).toBeLessThanOrEqual(3);

    // 7. Sub-range VFR sourceFrameCount reports exact raw packets in [1s, 2s) (15 raw frames @ 15fps, NOT 30 resampled).
    const subRangeVfr = (await call(tools, "track_film_subject", {
      path: "vfr-crop.mp4",
      target: { x: 10, y: 10, width: 24, height: 24 },
      startSeconds: 1,
      endSeconds: 2,
    })).details as { sourceFrameCount: number; expectedSampleCount: number; processedFrameCount: number };
    expect(subRangeVfr.sourceFrameCount).toBe(15);
    expect(subRangeVfr.processedFrameCount).toBeGreaterThanOrEqual(28);

    // 8. Exact anchor preservation across an abrupt cut + framingRisk detection in soft mode.
    await execute(ffmpeg, [
      "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=0x202020:s=320x180:r=24:d=2",
      "-f", "lavfi", "-i", "color=c=white:s=36x36:r=24:d=2",
      "-filter_complex", [
        "[1:v]drawbox=x=6:y=6:w=24:h=24:color=black:t=fill,drawbox=x=12:y=12:w=12:h=12:color=white:t=fill[fg]",
        "[0:v][fg]overlay=x='if(lt(t,1),32,240)':y='72'",
      ].join(";"),
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      path.join(dir, "cut-anchor.mp4"),
    ]);
    const exactAnchor = (await call(tools, "track_film_subject", {
      path: "cut-anchor.mp4",
      target: { x: 28, y: 68, width: 44, height: 44 },
      anchorTargets: [{ atSeconds: 1, x: 236, y: 68, width: 44, height: 44 }],
      anchorMode: "exact",
      smoothing: 0.8,
      cropWidth: 96,
      cropHeight: 96,
    })).details as typeof td & { framingRisk?: { hasRisk: boolean; outOfBoundsFrames: number; maxDeviationPx: number } };
    const beforeCut = exactAnchor.keyframes.find((kf) => Math.abs(kf.atSeconds - 23 / 24) < 0.005)!;
    const atCut = exactAnchor.keyframes.find((kf) => Math.abs(kf.atSeconds - 1) < 0.005)!;
    expect(beforeCut.centerX).toBeLessThan(65);
    expect(atCut.centerX).toBeGreaterThan(245);
    expect(exactAnchor.framingRisk?.hasRisk).toBe(false);
    expect(exactAnchor.framingRisk?.outOfBoundsFrames).toBe(0);

    const softAnchor = (await call(tools, "track_film_subject", {
      path: "cut-anchor.mp4",
      target: { x: 28, y: 68, width: 44, height: 44 },
      anchorTargets: [{ atSeconds: 1, x: 236, y: 68, width: 44, height: 44 }],
      anchorMode: "soft",
      smoothing: 1,
      cropWidth: 96,
      cropHeight: 96,
    })).details as typeof td & { framingRisk?: { hasRisk: boolean; outOfBoundsFrames: number; maxDeviationPx: number } };
    expect(softAnchor.framingRisk?.hasRisk).toBe(true);
    expect(softAnchor.framingRisk!.outOfBoundsFrames).toBeGreaterThan(0);
    expect(softAnchor.requiresReview).toBe(true);

    // 9. Video track starting later than audio track (video 1..4s, audio 0..4s): both crop_film_video & reframe_film_video preserve relative 1.0s offset & full tail!
    await execute(ffmpeg, [
      "-loglevel", "error",
      "-itsoffset", "1", "-f", "lavfi", "-i", "color=c=navy:s=160x90:r=24:d=3",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=4",
      "-map", "0:v:0", "-map", "1:a:0",
      "-fps_mode", "passthrough",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-video_track_timescale", "24000",
      "-c:a", "aac", "-b:a", "128k",
      path.join(dir, "delayed-video-av.mp4"),
    ]);
    const delayedSrcInfo = await readFilmVideoInfo(path.join(dir, "delayed-video-av.mp4"));
    expect(delayedSrcInfo.videoStartSeconds).toBeCloseTo(1, 2);
    expect(delayedSrcInfo.videoEndSeconds).toBeCloseTo(4, 1);

    const delayedCrop = await call(tools, "crop_film_video", {
      path: "delayed-video-av.mp4",
      width: 120,
      height: 68,
      keyframes: [{ atSeconds: 0, x: 0, y: 0 }, { atSeconds: 3, x: 40, y: 22 }],
    });
    const delayedCropInfo = await readFilmVideoInfo(path.join(dir, (delayedCrop.details as { path: string }).path));
    expect(delayedCropInfo.videoStartSeconds).toBeCloseTo(1, 2);
    expect(delayedCropInfo.videoEndSeconds).toBeCloseTo(4, 1);
    expect(delayedCropInfo.audioEndSeconds).toBeCloseTo(4, 1);
    expect(delayedCropInfo.frameCount).toBe(72);

    const delayedReframe = await call(tools, "reframe_film_video", {
      path: "delayed-video-av.mp4",
      width: 160,
      height: 90,
      keyframes: [{ atSeconds: 0, centerX: 80, centerY: 45, zoom: 1 }, { atSeconds: 3, centerX: 80, centerY: 45, zoom: 1.5 }],
    });
    const delayedReframeInfo = await readFilmVideoInfo(path.join(dir, (delayedReframe.details as { path: string }).path));
    expect(delayedReframeInfo.videoStartSeconds).toBeCloseTo(1, 2);
    expect(delayedReframeInfo.videoEndSeconds).toBeCloseTo(4, 1);
    expect(delayedReframeInfo.audioEndSeconds).toBeCloseTo(4, 1);
    expect(delayedReframeInfo.frameCount).toBe(72);

    // 10. Delayed audio (video 0..4s, audio 1..4s with beep at container t=2.5s): mix_film_audio & join_film_clips preserve exact 2.5s beep sync!
    await execute(ffmpeg, [
      "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=black:s=160x90:r=24:d=4",
      "-itsoffset", "1", "-f", "lavfi", "-i", "aevalsrc='if(between(t,1.5,1.6),0.8*sin(2*PI*1000*t),0)':s=48000:d=3",
      "-map", "0:v:0", "-map", "1:a:0",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-video_track_timescale", "24000",
      "-c:a", "aac", "-b:a", "128k", "-movie_timescale", "240000",
      path.join(dir, "delayed-audio-av.mp4"),
    ]);
    await execute(ffmpeg, [
      "-loglevel", "error",
      "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=1",
      "-c:a", "pcm_s16le",
      path.join(dir, "silence-1s.wav"),
    ]);
    const detectFirstBeepSec = async (mediaFile: string): Promise<number> => {
      const pcmPath = `${mediaFile}.beep.pcm`;
      await execute(ffmpeg, [
        "-y", "-loglevel", "error", "-i", mediaFile,
        "-af", "aresample=48000:first_pts=0", "-ac", "1", "-f", "s16le", pcmPath,
      ]);
      const buf = await readFile(pcmPath);
      for (let i = 0; i < buf.length; i += 2) {
        if (Math.abs(buf.readInt16LE(i)) > 2000) return (i / 2) / 48000;
      }
      return -1;
    };
    const mixedDelayedAudio = await call(tools, "mix_film_audio", {
      path: "delayed-audio-av.mp4",
      audioTracks: [{ path: "silence-1s.wav", startSeconds: 0, volume: 0.5 }],
    });
    expect(await detectFirstBeepSec(path.join(dir, (mixedDelayedAudio.details as { path: string }).path))).toBeCloseTo(2.5, 1);

    const joinedDelayedAudio = await call(tools, "join_film_clips", {
      clips: [{ path: "delayed-audio-av.mp4" }],
      fps: "source",
      width: 160,
      height: 90,
    });
    expect(await detectFirstBeepSec(path.join(dir, (joinedDelayedAudio.details as { path: string }).path))).toBeCloseTo(2.5, 1);

    // 11. Delayed video (video 1..4s, audio 0..4s): mix_film_audio preserves all 72 frames & full tail, and trim_film_video can reach [3, 4]s!
    const mixedDelayedVideo = await call(tools, "mix_film_audio", {
      path: "delayed-video-av.mp4",
      audioTracks: [{ path: "silence-1s.wav", startSeconds: 0, volume: 0.5 }],
    });
    const mixedDelayedVideoInfo = await readFilmVideoInfo(path.join(dir, (mixedDelayedVideo.details as { path: string }).path));
    expect(mixedDelayedVideoInfo.frameCount).toBe(72);
    expect(mixedDelayedVideoInfo.videoStartSeconds).toBeCloseTo(1, 2);
    expect(mixedDelayedVideoInfo.videoEndSeconds).toBeCloseTo(4, 1);
    expect(mixedDelayedVideoInfo.audioEndSeconds).toBeCloseTo(4, 1);

    const trimmedTail = await call(tools, "trim_film_video", {
      path: "delayed-video-av.mp4",
      startSeconds: 3,
      endSeconds: 4,
    });
    const trimmedTailInfo = await readFilmVideoInfo(path.join(dir, (trimmedTail.details as { path: string }).path));
    expect(trimmedTailInfo.duration).toBeGreaterThan(0.9);
    expect(trimmedTailInfo.duration).toBeLessThan(1.1);

    // 12. Sub-frame video start offset (200ms @ 24fps) stays exact 0.200s (not 0.2083s), and dual-positive start (v:1.0s, a:0.5s) succeeds!
    await execute(ffmpeg, [
      "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=navy:s=160x90:r=24:d=2",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2.2",
      "-map", "0:v:0", "-map", "1:a:0",
      "-vf", "settb=1/24000,setpts=N*1000+4800",
      "-fps_mode", "passthrough", "-enc_time_base:v", "1/24000", "-video_track_timescale", "24000",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "128k", "-movie_timescale", "240000",
      path.join(dir, "subframe-200ms.mp4"),
    ]);
    const subFrameSrcInfo = await readFilmVideoInfo(path.join(dir, "subframe-200ms.mp4"));
    expect(Math.abs(subFrameSrcInfo.videoStartSeconds - 0.2)).toBeLessThan(0.001);
    const subFrameCrop = await call(tools, "crop_film_video", {
      path: "subframe-200ms.mp4",
      width: 120,
      height: 68,
      keyframes: [{ atSeconds: 0, x: 0, y: 0 }, { atSeconds: 2, x: 40, y: 22 }],
    });
    const subFrameCropInfo = await readFilmVideoInfo(path.join(dir, (subFrameCrop.details as { path: string }).path));
    expect(Math.abs(subFrameCropInfo.videoStartSeconds - 0.2)).toBeLessThan(0.001);

    const subFrameReframe = await call(tools, "reframe_film_video", {
      path: "subframe-200ms.mp4",
      width: 160,
      height: 90,
      keyframes: [{ atSeconds: 0, centerX: 80, centerY: 45, zoom: 1 }, { atSeconds: 2, centerX: 80, centerY: 45, zoom: 1.5 }],
    });
    const subFrameReframeInfo = await readFilmVideoInfo(path.join(dir, (subFrameReframe.details as { path: string }).path));
    expect(Math.abs(subFrameReframeInfo.videoStartSeconds - 0.2)).toBeLessThan(0.001);

    await execute(ffmpeg, [
      "-loglevel", "error", "-copyts",
      "-f", "lavfi", "-i", "color=c=0x202020:s=320x180:r=24:d=2",
      "-f", "lavfi", "-i", "color=c=white:s=36x36:r=24:d=2",
      "-itsoffset", "0.5", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2.5",
      "-filter_complex", [
        "[1:v]drawbox=x=6:y=6:w=24:h=24:color=black:t=fill,drawbox=x=12:y=12:w=12:h=12:color=white:t=fill[fg]",
        "[0:v][fg]overlay=x='if(lt(t,1),32,240)':y='72',settb=1/24000,setpts=N*1000+24000[vout]",
      ].join(";"),
      "-map", "[vout]", "-map", "2:a:0",
      "-fps_mode", "passthrough", "-enc_time_base:v", "1/24000", "-video_track_timescale", "24000",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "128k", "-movie_timescale", "240000",
      path.join(dir, "dual-positive-cut.mp4"),
    ]);
    const dualCrop = await call(tools, "crop_film_video", {
      path: "dual-positive-cut.mp4",
      width: 200,
      height: 120,
      keyframes: [{ atSeconds: 0, x: 0, y: 0 }, { atSeconds: 2, x: 120, y: 60 }],
    });
    const dualCropInfo = await readFilmVideoInfo(path.join(dir, (dualCrop.details as { path: string }).path));
    expect(dualCropInfo.videoStartSeconds).toBeCloseTo(1.0, 2);
    expect(dualCropInfo.audioStartSeconds).toBeCloseTo(0.5, 1);

    const dualReframe = await call(tools, "reframe_film_video", {
      path: "dual-positive-cut.mp4",
      width: 320,
      height: 180,
      keyframes: [{ atSeconds: 0, centerX: 160, centerY: 90, zoom: 1 }, { atSeconds: 2, centerX: 160, centerY: 90, zoom: 1.4 }],
    });
    const dualReframeInfo = await readFilmVideoInfo(path.join(dir, (dualReframe.details as { path: string }).path));
    expect(dualReframeInfo.videoStartSeconds).toBeCloseTo(1.0, 2);
    expect(dualReframeInfo.audioStartSeconds).toBeCloseTo(0.5, 1);

    // 13. Non-zero videoStartSeconds (dual-positive v:1.0s, a:0.5s): sub-range track_film_subject over [0.5, 1.5] hits the exact cut at local 1.0s!
    const dualSubTrack = (await call(tools, "track_film_subject", {
      path: "dual-positive-cut.mp4",
      target: { x: 28, y: 68, width: 44, height: 44 },
      startSeconds: 0.5,
      endSeconds: 1.5,
      smoothing: 0,
    })).details as typeof td;
    const dualBeforeCut = dualSubTrack.keyframes.find((kf) => Math.abs(kf.atSeconds - 0.5) < 0.05)!;
    const dualAfterCut = dualSubTrack.keyframes.find((kf) => kf.atSeconds >= 1.1)!;
    expect(dualBeforeCut.centerX).toBeLessThan(70);
    expect(dualAfterCut.centerX).toBeGreaterThan(220);

    // 14. anchorBudgetWarning + requiresReview when maxKeyframes omits anchorTargets even without cropWidth/cropHeight.
    const budgetTracked = (await call(tools, "track_film_subject", {
      path: "cut-anchor.mp4",
      target: { x: 28, y: 68, width: 44, height: 44 },
      anchorTargets: [{ atSeconds: 1, x: 236, y: 68, width: 44, height: 44 }],
      maxKeyframes: 2,
    })).details as typeof td & {
      anchorBudgetWarning?: { requiredKeyframes: number; maxKeyframes: number; omittedAnchorCount: number };
    };
    expect(budgetTracked.anchorBudgetWarning).toBeDefined();
    expect(budgetTracked.anchorBudgetWarning!.maxKeyframes).toBe(2);
    expect(budgetTracked.anchorBudgetWarning!.omittedAnchorCount).toBe(1);
    expect(budgetTracked.anchorBudgetWarning!.requiredKeyframes).toBeGreaterThanOrEqual(3);
    expect(budgetTracked.requiresReview).toBe(true);

    // 15. VFR held-frame gap ([2.0, 3.0) dropped frames): cut-in at 2.0s in join_film_clips keeps exact 120 frames
    // and exact [2.0s, 3.0s] flash/beep alignment for both zero-offset and delayed-video clips!
    for (const vOff of [0, 1]) {
      const vfrHoldPath = path.join(dir, `vfr-hold-${vOff}.mp4`);
      const offsetTicks = Math.round(vOff * 30000);
      await execute(ffmpeg, [
        "-y", "-loglevel", "error",
        "-f", "lavfi", "-i", "color=c=black:s=160x90:r=30:d=6",
        "-f", "lavfi", "-i", `aevalsrc='if(between(t,${vOff + 4},${vOff + 4.1})+between(t,${vOff + 5},${vOff + 5.1}),0.8*sin(2*PI*1000*t),0)':s=48000:d=${vOff + 6}`,
        "-map", "0:v:0", "-map", "1:a:0",
        "-vf", [
          "drawbox=x=0:y=0:w=160:h=90:color=white:t=fill:enable='between(t,4.0,4.09)+between(t,5.0,5.09)'",
          "select='not(between(n,60,89))'",
          `settb=1/30000,setpts=PTS+${offsetTicks}`,
        ].join(","),
        "-fps_mode", "passthrough", "-enc_time_base:v", "1/30000", "-video_track_timescale", "30000",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-movie_timescale", "240000", vfrHoldPath,
      ]);
      const joinedHold = await call(tools, "join_film_clips", {
        clips: [{ path: `vfr-hold-${vOff}.mp4`, startSeconds: 2, endSeconds: 6 }],
        fps: 30,
        width: 160,
        height: 90,
      });
      const joinedHoldDetails = joinedHold.details as { path: string; frameCount: number; durationSeconds: number };
      expect(joinedHoldDetails.frameCount).toBe(120);
      const joinedHoldFile = path.join(dir, joinedHoldDetails.path);
      const joinedHoldInfo = await readFilmVideoInfo(joinedHoldFile);
      expect(joinedHoldInfo.frameCount).toBe(120);
      expect(joinedHoldInfo.duration).toBeCloseTo(4, 1);
      // Verify first white flash appears at t=2.0s (frame 60), NOT t=1.0s (frame 30).
      const grayOut = `${joinedHoldFile}.gray`;
      await execute(ffmpeg, ["-y", "-loglevel", "error", "-i", joinedHoldFile, "-vf", "scale=16:9,format=gray", "-f", "rawvideo", grayOut]);
      const grayBuf = await readFile(grayOut);
      let firstWhiteFrame = -1;
      for (let f = 0; f * 144 < grayBuf.length; f += 1) {
        if (grayBuf[f * 144 + 72]! > 200) { firstWhiteFrame = f; break; }
      }
      expect(firstWhiteFrame / 30).toBeCloseTo(2.0, 1);
      expect(await detectFirstBeepSec(joinedHoldFile)).toBeCloseTo(2.0, 1);
    }

    // VFR held-frame gap in track_film_subject ([0.5, 1.5) dropped frames, target jumps at 2.5s): sub-range [0.75, 3.75] hits exact 2.5s!
    await execute(ffmpeg, [
      "-y", "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=0x202020:s=320x180:r=24:d=3.75",
      "-f", "lavfi", "-i", "color=c=white:s=36x36:r=24:d=3.75",
      "-filter_complex", [
        "[1:v]drawbox=x=6:y=6:w=24:h=24:color=black:t=fill,drawbox=x=12:y=12:w=12:h=12:color=white:t=fill[fg]",
        "[0:v][fg]overlay=x='if(lt(t,2.5),32,240)':y='72',select='not(between(n,12,35))',settb=1/24000,setpts=PTS+24000[vout]",
      ].join(";"),
      "-map", "[vout]",
      "-fps_mode", "passthrough", "-enc_time_base:v", "1/24000", "-video_track_timescale", "24000",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      path.join(dir, "vfr-hold-track.mp4"),
    ]);
    const holdTracked = (await call(tools, "track_film_subject", {
      path: "vfr-hold-track.mp4",
      target: { x: 28, y: 68, width: 44, height: 44 },
      startSeconds: 0.75,
      endSeconds: 3.75,
      smoothing: 0,
    })).details as typeof td;
    const beforeJump = holdTracked.keyframes.find((kf) => kf.atSeconds >= 2.4 && kf.atSeconds < 2.49)!;
    const afterJump = holdTracked.keyframes.find((kf) => kf.atSeconds >= 2.5)!;
    expect(beforeJump.centerX).toBeLessThan(70);
    expect(afterJump.centerX).toBeGreaterThan(220);

    // 16. Overlay fade-out preserves late audio beep on delayed-audio video (v:0..4, a:1..4, beep at 3.5s, fadeOut=0.25s)
    // AND dual-positive overlay (v:1..4, a:1..4, beep at 2.5s) lands identically on 0s-start and 1s-start base videos!
    await execute(ffmpeg, [
      "-y", "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=black:s=160x90:r=24:d=4",
      "-itsoffset", "1", "-f", "lavfi", "-i", "aevalsrc='if(between(t,2.5,2.6),0.8*sin(2*PI*1000*t),0)':s=48000:d=3",
      "-map", "0:v:0", "-map", "1:a:0",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "128k", "-movie_timescale", "240000",
      path.join(dir, "ov-delayed-audio-fade.mp4"),
    ]);
    await execute(ffmpeg, [
      "-y", "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=black:s=160x90:r=24:d=4",
      "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=4",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac",
      path.join(dir, "base-silent-4s.mp4"),
    ]);
    const mixedFade = await call(tools, "mix_film_audio", {
      path: "base-silent-4s.mp4",
      videoVolume: 0,
      audioTracks: [{ path: "ov-delayed-audio-fade.mp4", startSeconds: 0, fadeOutSeconds: 0.25 }],
    });
    expect(await detectFirstBeepSec(path.join(dir, (mixedFade.details as { path: string }).path))).toBeCloseTo(3.5, 1);
    const joinedFade = await call(tools, "join_film_clips", {
      clips: [{ path: "base-silent-4s.mp4" }],
      fps: "source",
      width: 160,
      height: 90,
      audioTracks: [{ path: "ov-delayed-audio-fade.mp4", startSeconds: 0, fadeOutSeconds: 0.25 }],
    });
    expect(await detectFirstBeepSec(path.join(dir, (joinedFade.details as { path: string }).path))).toBeCloseTo(3.5, 1);

    await execute(ffmpeg, [
      "-y", "-loglevel", "error", "-copyts",
      "-f", "lavfi", "-i", "color=c=black:s=160x90:r=24:d=3",
      "-itsoffset", "1", "-f", "lavfi", "-i", "aevalsrc='if(between(t,1.5,1.6),0.8*sin(2*PI*1000*t),0)':s=48000:d=3",
      "-map", "0:v:0", "-map", "1:a:0",
      "-vf", "settb=1/24000,setpts=N*1000+24000",
      "-fps_mode", "passthrough", "-enc_time_base:v", "1/24000", "-video_track_timescale", "24000",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac",
      path.join(dir, "ov-dual-pos.mp4"),
    ]);
    const mixDualOn0 = await call(tools, "mix_film_audio", {
      path: "base-silent-4s.mp4",
      videoVolume: 0,
      audioTracks: [{ path: "ov-dual-pos.mp4", startSeconds: 0 }],
    });
    const mixDualOn1 = await call(tools, "mix_film_audio", {
      path: "delayed-video-av.mp4",
      videoVolume: 0,
      audioTracks: [{ path: "ov-dual-pos.mp4", startSeconds: 0 }],
    });
    const beepOn0 = await detectFirstBeepSec(path.join(dir, (mixDualOn0.details as { path: string }).path));
    const beepOn1 = await detectFirstBeepSec(path.join(dir, (mixDualOn1.details as { path: string }).path));
    expect(beepOn0).toBeCloseTo(2.5, 1);
    expect(beepOn1).toBeCloseTo(2.5, 1);

    // 17. Explicit timeBase ("video" vs "presentation") across trim_film_video & join_film_clips on delayed-video-av.mp4 (v:1..4).
    const trimmedByVideoBase = await call(tools, "trim_film_video", {
      path: "delayed-video-av.mp4",
      startSeconds: 2,
      endSeconds: 3,
      timeBase: "video",
    });
    const trimmedByVideoInfo = await readFilmVideoInfo(path.join(dir, (trimmedByVideoBase.details as { path: string }).path));
    expect(trimmedByVideoInfo.duration).toBeCloseTo(1, 1);
    const joinedByPresBase = await call(tools, "join_film_clips", {
      clips: [{ path: "delayed-video-av.mp4", startSeconds: 3, endSeconds: 4, timeBase: "presentation" }],
      fps: "source",
      width: 160,
      height: 90,
    });
    expect((joinedByPresBase.details as { frameCount: number }).frameCount).toBe(24);
  }), 150_000);
});

async function zip(destination: string, contents: Record<string, string>) {
  const archive = new yazl.ZipFile();
  for (const [name, text] of Object.entries(contents)) archive.addBuffer(Buffer.from(text), name);
  archive.end();
  const chunks: Buffer[] = [];
  for await (const chunk of archive.outputStream) chunks.push(chunk as Buffer);
  await writeFile(destination, Buffer.concat(chunks));
}
