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
});

async function zip(destination: string, contents: Record<string, string>) {
  const archive = new yazl.ZipFile();
  for (const [name, text] of Object.entries(contents)) archive.addBuffer(Buffer.from(text), name);
  archive.end();
  const chunks: Buffer[] = [];
  for await (const chunk of archive.outputStream) chunks.push(chunk as Buffer);
  await writeFile(destination, Buffer.concat(chunks));
}
