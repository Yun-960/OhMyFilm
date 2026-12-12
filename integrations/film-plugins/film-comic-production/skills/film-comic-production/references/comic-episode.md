# Comic episode workflow

| Approach | Build and verify |
| --- | --- |
| Motion comic from panels | Give each frame a distinct readable beat. Plan holds, voice, ambience, and cuts to fit speech and reactions. Use existing panels or approved stills. Where `video_compose_frames` is available, render stills locally with `format: "mp4"` and project-relative `framePaths`. For a four-second hold on one still use `fps: 0.25`. For longer holds, use repeated images and divide their count by the intended seconds to obtain a frame rate within the tool's supported range. Attach the returned clip to Film and trim it. Use a video model for movement the cut calls for. |
| Animated comic drama | Use a stable stylized look and a small reference set. Show a rule or dilemma through the lead's choice and its visible consequence. Write distinct starts and ends for movement. Use short generations that the chosen model can produce consistently, then test identity, line of action, pose and wardrobe across the cut. |

## Pilot and continuity

- Start from a representative scene or pilot if the production has not yet established a look. Preserve the person's existing series plan. Record each approved portrait, alternate view, outfit state, prop, and location with its actual asset ID or project path. Avoid assigning an unrelated identifier to another version of a familiar character.
- Choose a purposeful change for each scene or shot. Track how the viewer learns the rule, what the lead gains and loses, and how the final beat leads to the next episode. Use a caption, voice or new frame where the current visuals do not communicate essential facts.
- Plan voice or held silence before locking durations. Use generated native video sound if the selected model supports it and the plan calls for it. Use a separate speech or music take when the mix needs control. Film can select separate shot audio, while layered sound beyond that can be premixed as a project asset.
- Film exports the current cut as a whole. Keep separate Film projects for episodes that need separate exports. The Film MP4 exporter delivers a 1920×1080 frame and fits vertical footage inside it. A native portrait deliverable can use the original portrait takes in an editor that supports the required output dimensions.
- Before selecting clips, confirm real output paths and note which looks or shots need another pass. A finished draft, submitted job, generated take and verified export are distinct milestones. Preserve approved takes when retrying an affected shot.
