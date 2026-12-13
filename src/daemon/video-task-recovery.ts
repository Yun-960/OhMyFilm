import { MediaTaskBusyError, type MediaTaskJournal } from "./media-task-journal.js";
import { VideoGenerationError, type VideoGenerationInput } from "./video-generation.js";

/** The saved task is already bound to its submitted references. Queries need no workspace asset reads. */
export function videoTaskRequestIdentity({ model, prompt, duration, resolution, aspectRatio, referenceMode, generateAudio }: VideoGenerationInput) {
  return { provider: model?.provider, model: model?.id, prompt, duration, resolution, aspectRatio, referenceMode, generateAudio };
}

export async function videoTaskTicket<T>(
  journal: MediaTaskJournal | undefined,
  identity: unknown,
  resumeOnly: boolean,
  readTicket: (value: unknown) => T | undefined,
  create: () => Promise<T>,
): Promise<T> {
  let previous;
  try {
    previous = await journal?.begin(identity);
  } catch (cause) {
    if (cause instanceof MediaTaskBusyError) throw new VideoGenerationError(cause.message, 409);
    throw cause;
  }
  if (previous?.state === "resume") {
    const ticket = readTicket(previous.task);
    if (!ticket) throw new VideoGenerationError("The saved video task ticket is invalid.", 409);
    return ticket;
  }
  if (previous?.state === "changed") {
    throw new VideoGenerationError("The provider connection or video request changed. Restore the original settings to continue the recorded task.", 409);
  }
  if (resumeOnly || (previous && previous.state !== "new")) {
    throw new VideoGenerationError("No matching confirmed video task is available to continue. Check the video provider before starting a new generation.", 409);
  }
  const ticket = await create();
  // Wait for the receipt before polling, even if the foreground request has just stopped.
  await journal?.save(ticket);
  return ticket;
}

export function videoTaskId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim();
  return id && id.length <= 1024 && !/[\x00-\x1f\x7f]/.test(id) ? id : undefined;
}

export function rejectedVideoSubmission(status: number): boolean {
  return [400, 401, 403, 404, 405, 422, 429].includes(status);
}
