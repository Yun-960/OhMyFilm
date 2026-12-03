---
name: film-video-direction
description: Write or revise text-to-video and image-to-video shot briefs in a Film project, including motion, references, audio cues, and continuity.
---

# Direct an individual video shot

Start from one storyboard beat or supplied keyframe. Identify the opening frame, the main movement, the camera behavior, and the state the shot must reach for the next edit. Query `inspect_media_models` when a provider is selected, so duration, aspect ratio, and reference inputs match its supported modes.

- For text-to-video, establish subject, location, framing, and lighting before describing motion. For image-to-video, name the selected reference and the visual facts that must carry through. Concentrate on what moves and where it settles.
- For a short shot, keep one primary action and one camera behavior. Add a time cue or an observable consequence such as a shadow changing, an object sliding to a stop, or a character looking toward a sound. Move costly or unreliable secondary actions to separate coverage.
- Put exact spoken words, ambient sound and any required silence on separate lines when the model supports audio. If it cannot produce reliable dialogue, plan the recorded or generated dialogue separately and keep the shot's timing compatible.
- Check the proposed shot against adjacent takes for screen direction, identity, geometry, and lighting. If a returned clip fails, isolate the failure and change the affected instruction while keeping useful references. Use the recorded job to resume interrupted work rather than submitting a replacement by default.

Deliver a compact motion brief that includes the shot ID, supported duration, prompt, intended ending and reference role. A request for a prompt ends with the brief. For requested generation, read the latest revision and shot with `get_film`. `generate_film_shot` sends the stored shot length rounded to whole seconds and uses a 16:9 frame. Surface any mismatch with the requested duration or framing before submitting. Pass the requested model's provider and ID and the correct image candidate ID when applicable. Review the returned candidate before recommending it for the cut.
