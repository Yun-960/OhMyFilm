import type { MediaTaskJournal } from "./media-task-journal.js";
import type { VideoAspectRatio, VideoGenerationReference, VideoModelRef, VideoResolution, VideoReferenceMode } from "../shared/contracts.js";

export interface VideoGenerationInput {
  prompt: string;
  referenceMode?: VideoReferenceMode;
  model?: VideoModelRef;
  references?: VideoReferenceAsset[];
  duration?: number;
  resolution?: VideoResolution;
  aspectRatio?: VideoAspectRatio;
  generateAudio?: boolean;
}

export interface GeneratedVideo {
  bytes: Buffer;
  mediaType: "video/mp4";
  requestId?: string;
}

export type VideoGenerationPhase = "queued" | "processing" | "enhancing" | "downloading";

export interface VideoGenerationOptions {
  /**
   * Keeps a submitted task under the generation's recovery id, so a retry
   * resumes it. A generation that succeeds leaves the vendor's result in it:
   * the caller clears it once the video is stored.
   */
  journal?: MediaTaskJournal;
  /** Reports an observed provider phase or the start of downloading the result. */
  onPhase?: (phase: VideoGenerationPhase) => void;
}

export interface VideoGenerator {
  generate(input: VideoGenerationInput, signal?: AbortSignal, options?: VideoGenerationOptions): Promise<GeneratedVideo>;
  supportsResume?(model: VideoModelRef): Promise<boolean>;
  /** Whether resuming a confirmed task can skip loading the original workspace reference files. */
  supportsResumeWithoutReferences?(model: VideoModelRef): Promise<boolean>;
  /** Continue a journaled provider task through the journal's resume-only guard. */
  resume?(
    input: VideoGenerationInput,
    signal: AbortSignal | undefined,
    journal: MediaTaskJournal,
    options?: Pick<VideoGenerationOptions, "onPhase">,
  ): Promise<GeneratedVideo>;
}

/** Only expose recognized upstream statuses. Compatible gateways may provide more detail. */
export function videoProviderPhase(status: string): VideoGenerationPhase | undefined {
  switch (status) {
    case "pending":
    case "queued":
      return "queued";
    case "in_progress":
    case "running":
    case "processing":
      return "processing";
    case "enhancing":
    case "upscaling":
      return "enhancing";
    default:
      return undefined;
  }
}

export function videoPhaseReporter(onPhase: VideoGenerationOptions["onPhase"]): (phase: VideoGenerationPhase | undefined) => void {
  let previous: VideoGenerationPhase | undefined;
  return phase => {
    if (!phase || phase === previous) return;
    previous = phase;
    onPhase?.(phase);
  };
}

export interface VideoReferenceAsset {
  type: VideoGenerationReference["type"];
  name: string;
  mediaType: string;
  absolutePath: string;
  duration?: number;
}

export class VideoGenerationError extends Error {
  constructor(message: string, readonly statusCode = 502) {
    super(message);
  }
}
