import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { ALL_FORMATS, FilePathSource, Input } from "mediabunny";
import sharp from "sharp";
import { Type } from "typebox";
import type { ProjectState } from "../shared/contracts.js";
import { FILM_MAX_SOURCE_BYTES, filmMediaInput } from "./film-video.js";
import { ffmpegExecutable, withMediaTask } from "./media-tools.js";
import type { ProjectManager } from "./projects.js";
import { getWorkspaceMedia } from "./workspace.js";

const execute = promisify(execFile);
const maxReviewSeconds = 300;
const tileWidth = 288;
const tileHeight = 180;
const dialogueText = Type.String({ minLength: 1, maxLength: 2_000 });
const minimumSize = Type.Integer({ minimum: 1, maximum: 8192 });
const textBlock = (value: unknown) => ({ type: "text" as const, text: JSON.stringify(value) });

export function createFilmReviewTools(project: ProjectState, projects: Pick<ProjectManager, "addGeneratedAsset">): ToolDefinition[] {
  return [defineTool({
    name: "review_film_video", label: "Review video and sample frames",
    description: "Inspect one project video locally. Reports dimensions, duration, estimated frame rate, audio and level checks, and creates an ordered contact sheet. Supply expected and observed dialogue to compare them. The contact sheet and the original playback still need visual review.",
    parameters: Type.Object({
      path: Type.String({ minLength: 1, maxLength: 1024 }), minimumShortEdge: Type.Optional(minimumSize),
      expectedDurationSeconds: Type.Optional(Type.Number({ minimum: 0.04, maximum: maxReviewSeconds })),
      requireAudio: Type.Optional(Type.Boolean()), includeImage: Type.Optional(Type.Boolean({ description: "Include the contact sheet in the tool result when the active model can read images." })),
      expectedDialogue: Type.Optional(dialogueText), transcript: Type.Optional(Type.String({ maxLength: 2_000 })),
    }, { additionalProperties: false }),
    execute: async (_callId, request, cancel) => withMediaTask(async () => {
      const deadline = AbortSignal.timeout(90_000);
      const signal = cancel ? AbortSignal.any([cancel, deadline]) : deadline;
      signal.throwIfAborted();
      const source = await getWorkspaceMedia(project.workspacePath, request.path);
      if (source.mediaType !== "video" || source.size > FILM_MAX_SOURCE_BYTES) throw new Error("Choose a project video up to 1 GiB.");
      const media = await videoMetadata(source.absolutePath);
      if (media.durationSeconds > maxReviewSeconds) throw new Error("Review a clip up to five minutes, or trim the source into shots.");
      const image = await contactSheet(source.absolutePath, media.durationSeconds, signal);
      const levels = media.hasAudio ? await audioLevels(source.absolutePath, signal) : undefined;
      const issues: string[] = [];
      if (request.minimumShortEdge && Math.min(media.width, media.height) < request.minimumShortEdge) issues.push("The shorter edge is below the requested pixel size.");
      if (request.expectedDurationSeconds && Math.abs(media.durationSeconds - request.expectedDurationSeconds) > 0.25) issues.push("Duration differs from the target by more than 0.25 seconds.");
      if (request.requireAudio && !media.hasAudio) issues.push("The required audio track is missing.");
      if (levels?.peakDb !== undefined && levels.peakDb <= -45) issues.push("The audio peak is below -45 dBFS.");
      const dialogue = request.expectedDialogue && request.transcript !== undefined ? compareDialogue(request.expectedDialogue, request.transcript) : undefined;
      signal.throwIfAborted();
      const path = await projects.addGeneratedAsset(project.id, `shot-review-${randomUUID()}.jpg`, image.bytes);
      const report = { path: source.relativePath, ...media, levels, issues, contactSheet: path, sampleSeconds: image.timestamps, dialogue, needsVisualReview: true };
      return { content: [textBlock(report), ...(request.includeImage ? [{ type: "image" as const, data: image.bytes.toString("base64"), mimeType: "image/jpeg" }] : [])], details: report };
    }),
  }), defineTool({
    name: "compare_film_dialogue", label: "Compare shot dialogue",
    description: "Compare the planned line and a supplied transcript. Ignores punctuation, spacing, and case. Reports a character-level edit distance. It does not create an audio transcript.",
    parameters: Type.Object({ expected: dialogueText, transcript: Type.String({ maxLength: 2_000 }) }, { additionalProperties: false }),
    execute: async (_callId, { expected, transcript }, signal) => {
      signal?.throwIfAborted();
      const comparison = compareDialogue(expected, transcript);
      return { content: [textBlock(comparison)], details: comparison };
    },
  })];
}

async function videoMetadata(file: string) {
  const input = new Input({ source: new FilePathSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("The file has no video track.");
    const durationSeconds = await track.computeDuration() - await track.getFirstTimestamp();
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) throw new Error("No playable video duration was found.");
    const sample = await track.computePacketStats(240);
    return {
      durationSeconds: Number(durationSeconds.toFixed(3)), width: await track.getDisplayWidth(), height: await track.getDisplayHeight(),
      estimatedFps: Number.isFinite(sample.averagePacketRate) ? Number(sample.averagePacketRate.toFixed(2)) : null,
      hasAudio: Boolean(await input.getPrimaryAudioTrack()),
    };
  } finally { input.dispose(); }
}

async function contactSheet(file: string, duration: number, signal: AbortSignal) {
  const count = duration < 0.5 ? 1 : 9;
  const samples: Array<{ input: Buffer; top: number; left: number }> = [];
  const timestamps: number[] = [];
  for (let index = 0; index < count; index++) {
    const seconds = count === 1 ? 0 : Number((duration * index / count).toFixed(3));
    const { stdout } = await execute(ffmpegExecutable(), ["-nostdin", "-hide_banner", "-loglevel", "error", "-max_alloc", "67108864",
      "-threads", "2", "-ss", String(seconds), ...filmMediaInput(file), "-map", "0:v:0", "-frames:v", "1", "-an", "-filter_threads", "1",
      "-vf", `scale=${tileWidth}:${tileHeight}:force_original_aspect_ratio=decrease,pad=${tileWidth}:${tileHeight}:(ow-iw)/2:(oh-ih)/2,setsar=1`,
      "-c:v", "mjpeg", "-q:v", "5", "-f", "image2pipe", "pipe:1"], { encoding: "buffer", maxBuffer: 2 * 1024 * 1024, windowsHide: true, signal });
    if (!stdout.length) continue;
    const offset = samples.length;
    samples.push({ input: stdout, top: Math.floor(offset / 3) * tileHeight, left: offset % 3 * tileWidth });
    timestamps.push(seconds);
  }
  if (!samples.length) throw new Error("FFmpeg did not decode any review frames.");
  const width = Math.min(3, samples.length) * tileWidth;
  const height = Math.ceil(samples.length / 3) * tileHeight;
  const bytes = await sharp({ create: { width, height, channels: 3, background: "#111318" } }).composite(samples).jpeg({ quality: 84 }).toBuffer();
  return { bytes, timestamps };
}

async function audioLevels(file: string, signal: AbortSignal) {
  const { stderr } = await execute(ffmpegExecutable(), ["-nostdin", "-hide_banner", "-loglevel", "info", "-threads", "2", ...filmMediaInput(file),
    "-vn", "-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"], { windowsHide: true, signal, maxBuffer: 512 * 1024 });
  const mean = stderr.match(/mean_volume:\s*(-?[\d.]+) dB/)?.[1];
  const peak = stderr.match(/max_volume:\s*(-?[\d.]+) dB/)?.[1];
  return { ...(mean ? { meanDb: Number(mean) } : {}), ...(peak ? { peakDb: Number(peak) } : {}) };
}

function compareDialogue(expected: string, transcript: string) {
  const characters = (line: string) => Array.from(line.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""));
  const target = characters(expected);
  const actual = characters(transcript);
  if (!target.length) throw new Error("Provide expected dialogue that contains letters or numbers.");
  let costs = Array.from({ length: actual.length + 1 }, (_, index) => index);
  for (const [index, character] of target.entries()) {
    const next = [index + 1];
    for (const [offset, other] of actual.entries()) {
      next.push(Math.min(costs[offset + 1]! + 1, next[offset]! + 1, costs[offset]! + Number(character !== other)));
    }
    costs = next;
  }
  const edits = costs[actual.length]!;
  return { expected, transcript, edits, expectedCharacters: target.length, observedCharacters: actual.length, matches: edits === 0 };
}
