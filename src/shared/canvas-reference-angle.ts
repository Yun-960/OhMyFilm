export const REFERENCE_ANGLE_CONTROLS = [
  { key: "azimuth", min: -180, max: 180, step: 1 },
  { key: "elevation", min: -80, max: 80, step: 1 },
  { key: "distance", min: 2, max: 10, step: 0.1 },
] as const;

export interface ReferenceAngle {
  azimuth: number;
  elevation: number;
  distance: number;
  lens: 24 | 50;
}

export const DEFAULT_REFERENCE_ANGLE: ReferenceAngle = { azimuth: 0, elevation: 0, distance: 4.8, lens: 50 };

export const REFERENCE_ANGLE_PRESETS = {
  front: { azimuth: 0, elevation: 0 },
  frontLeft: { azimuth: -45, elevation: 0 },
  frontRight: { azimuth: 45, elevation: 0 },
  left: { azimuth: -90, elevation: 0 },
  right: { azimuth: 90, elevation: 0 },
  reverseLeft: { azimuth: -135, elevation: 0 },
  reverseRight: { azimuth: 135, elevation: 0 },
  reverse: { azimuth: 180, elevation: 0 },
  high: { azimuth: 0, elevation: 60 },
  low: { azimuth: 0, elevation: -60 },
} as const;

/** Camera azimuth and elevation are relative to the source photograph's view. */
export function referenceAnglePrompt({ azimuth, elevation, distance, lens }: ReferenceAngle): string {
  const angle = Math.abs(azimuth);
  const side = azimuth < 0 ? "left" : "right";
  const horizontal = angle === 0 ? "Keep the source camera's horizontal axis."
    : angle === 180 ? "Take the reverse view from the opposite side of the subject, 180 degrees from the source camera."
      : `Orbit the camera ${angle} degrees toward the ${side} edge of the reference image.${angle > 90 ? " Continue beyond the profile into the rear half of the scene." : ""}`;
  const vertical = elevation === 0 ? "Keep the source camera's elevation."
    : `Move the camera ${Math.abs(elevation)} degrees ${elevation > 0 ? "above the reference plane and look down" : "below the reference plane and look up"} toward the subject.`;
  const distanceRatio = (distance / DEFAULT_REFERENCE_ANGLE.distance).toFixed(2);
  return [
    `Reframe the scene from the attached reference image. ${horizontal} ${vertical} Move the camera around a stationary subject and aim it at the subject's original center.`,
    `Set camera-to-subject distance to ${distanceRatio} times the reference distance. Use a ${lens} mm equivalent ${lens === 24 ? "wide-angle lens with rectilinear perspective" : "standard lens"}.`,
    "Keep the same identity, proportions, pose, wardrobe, props, materials, lighting and style. Show the surfaces visible from the new position and update the background perspective. Preserve plausible occlusion and continuity across surfaces hidden in the source.",
    ...(angle > 90 ? ["A rear view can hide the face and show the back of the hair and wardrobe. Reveal only the side of the subject that the new camera sees."] : []),
    "Render one full-frame image from this viewpoint. Avoid mirroring the reference, turning the subject, or adding guides or labels.",
  ].join("\n");
}
