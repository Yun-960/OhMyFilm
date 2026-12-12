/** Categories shown in the image node toolbar. Grid splitting has its own picker. */
export const MAX_MEDIA_FRAMES = 100;
export const MAX_MEDIA_OUTPUT_BYTES = 128 * 1024 * 1024;
export const MAX_MEDIA_TOTAL_PIXELS = 64_000_000;

/** Color filter amounts and the discrete noise reduction levels. */
export const IMAGE_GRADE_CONTROLS = [
  { key: "brightness", min: 50, max: 150 },
  { key: "contrast", min: 50, max: 150 },
  { key: "saturation", min: 0, max: 200 },
  { key: "temperature", min: -100, max: 100 },
  { key: "sharpness", min: 0, max: 100 },
  { key: "denoise", min: 0, max: 2 },
] as const;

export type ImageGrade = Record<(typeof IMAGE_GRADE_CONTROLS)[number]["key"], number>;
export const DEFAULT_IMAGE_GRADE: ImageGrade = { brightness: 100, contrast: 100, saturation: 100, temperature: 0, sharpness: 0, denoise: 0 };

export const MEDIA_TOOL_GROUPS = [
  { id: "image-processing", operations: ["remove-image-background", "ai-image-cutout", "crop-image", "grade-image", "reference-angle", "fix-pixel-art", "check-pixel-art"] },
  {
    id: "gif-frames",
    operations: [
      "extract-gif-frames",
      "compose-gif",
      "compose-video",
    ],
  },
] as const;

export type CanvasMediaToolbarAction = CanvasMediaOperation | "ai-image-cutout" | "remove-image-background" | "reference-angle";

/** Operations that consume the explicitly ordered image selection. */
export function isMultiImageOperation(operation: string): boolean {
  return (
    operation === "compose-gif" ||
    operation === "compose-image-layers" ||
    operation === "compose-video"
  );
}

// The agent and API retain independent processing functions beyond the toolbar.
export type CanvasMediaOperation =
  | "crop-image"
  | "grade-image"
  | "fix-pixel-art"
  | "check-pixel-art"
  | "transcribe-audio"
  | "extract-gif-frames"
  | "compose-gif"
  | "compose-video"
  | "compose-image-layers"
  | "split-image-grid"
  | "video-frame-strip";
