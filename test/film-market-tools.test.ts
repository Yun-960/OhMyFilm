import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import yazl from "yazl";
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
  }), 60_000);
});

async function zip(destination: string, contents: Record<string, string>) {
  const archive = new yazl.ZipFile();
  for (const [name, text] of Object.entries(contents)) archive.addBuffer(Buffer.from(text), name);
  archive.end();
  const chunks: Buffer[] = [];
  for await (const chunk of archive.outputStream) chunks.push(chunk as Buffer);
  await writeFile(destination, Buffer.concat(chunks));
}
