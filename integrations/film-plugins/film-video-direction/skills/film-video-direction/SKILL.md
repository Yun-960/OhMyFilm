---
name: film-video-direction
description: Write or revise text-to-video and image-to-video shot briefs in a Film project, including motion, references, audio cues, and continuity.
---

# Direct an individual video shot

Start from a storyboard beat or approved keyframe. Identify the opening state, what physically moves and why, the camera behavior, and where the shot must end to support the next edit. Query `inspect_media_models` for the chosen provider's supported duration, aspect ratio, reference mode, and audio settings.

- Write text-to-video with readable subject, location, framing, materials, and light before motion. For image-to-video, assign each actual reference a purpose and describe the visual facts that must carry through. Use opening then closing in frame mode. In reference mode, number images in the same order as the submitted candidates.
- For a short shot, favor one primary action and one camera behavior. Give movement a starting pose, a motivating cue, and a readable end state. When useful, turn a general emotion into a change of gaze, posture, breath or distance that can be filmed. Keep time for the viewer to see the reaction.
- Specify dialogue exactly, with a speaker and approximate time when needed. Separate ambience, effects, music and silence. Plan a separate dialogue or sound take if that will be easier to control. Keep legible overlays and titles for editing.
- Check the proposed shot against adjacent takes for screen direction, identity, geometry, and lighting. If a returned clip fails, isolate the failure and change the affected instruction while keeping useful references. Use the recorded job to resume interrupted work rather than submitting a replacement by default.

Deliver a compact motion brief that includes the shot ID, supported duration, prompt, intended ending and reference role. A request for a prompt ends with the brief. For requested generation, read the latest revision and shot with `get_film`. `generate_film_shot` picks a supported duration based on the shot length. Pass the requested model's provider and ID, a supported aspect ratio and resolution if specified, and any image candidate IDs in submission order. For an existing selected source video, use `sample_film_shot` with a vision-capable model to study the shot within its trim range. Review the returned candidate before recommending it for the cut.
