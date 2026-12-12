---
name: film-comic-production
description: Produce a motion comic or animated comic drama in OhMyFilm from a brief, comic panels, novel, or approved script. Use for pilot or episode production, consistent character references, shot generation, dubbing, captions, and cut delivery.
---

# Produce a comic episode

Use `get_film` to read the project, revision, existing script, and selected takes. Locate the requested episode and preserve its approved story, designs and media. Read [episode workflow](references/comic-episode.md) for the two production techniques and their delivery checks.

1. Choose how much should move. For a panel-led cut, let selected stills, voice and deliberate holds carry the story. For continuous animation, define an opening pose, visible action, reaction and end state in each moving shot. Treat the chosen aspect ratio, target length and spoken language as project constraints.
2. Put the episode's rule or conflict on screen. Outline the initial situation, the lead's choice and its cost, and the episode ending. Save the requested script with `save_film_storyboard` and the current revision while keeping existing scenes and shots. Use `draft_film_storyboard` for a reviewed shot proposal when suitable, and apply its reviewed scene and shot IDs within the requested scope.
3. Build a reference set for recurring characters, locations and key props. Reuse approved assets across shots. Use Asset Canvas's Multi-angle reference when a new view matters. For precise spatial continuity, use the **3D Previsualization** board to stage the scene and save a framing still. Use `attach_film_asset` for real files already in the workspace.
4. Use `inspect_media_models` to choose the image, video and audio options supported by the configured providers. Send only the requested generation jobs. Use `generate_film_shot` for a specific shot with its real ordered reference IDs. For an image-to-video first and last frame, submit them in that order. Keep the approved take selected while comparing new versions. Use `resume_film_shot` for a recorded interrupted job.
5. Review the actual takes for appearance, screen direction, motion, timing and intelligibility. Select or replace media and set source trims with `select_film_take`. Verify that each shot has a video take before `export_film`. Write dialogue or subtitle text under the correct shot and use Film's separate SRT export if requested. Report the actual output paths and the parts still awaiting review.
