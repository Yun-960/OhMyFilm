---
name: ohmyfilm-production
description: Plan and produce AI short films in a Film project. Use for script breakdown, continuity references, storyboard and shot planning, generating takes with configured media providers, selecting clips, and exporting a cut.
---

# Produce a short film

Use `get_film` to read the current script, storyboard, selected takes, and revision. The project owns its media files. Use `attach_film_asset` to link a suitable project asset and keep its workspace-relative path.

## Plan the edit

- Translate the brief or script into scenes and ordered shots. Give each shot a single visual beat, an estimated duration, a concrete action and framing, and dialogue or subtitle text where needed. Preserve shot IDs across revisions so their takes remain linked.
- Record recurring characters, wardrobe, props, locations, lighting, and screen direction in the scene summaries. Reuse approved reference images for subsequent shots. Describe the intended cut between adjacent shots when their poses or camera direction need to match.
- Store the editable plan with `save_film_storyboard`. Use the revision from `get_film`. After a revision conflict, read the project and reconcile the person's edits before saving again.

## Generate and review

- Use `inspect_media_models` for the chosen provider's reference modes, resolutions and clip durations. Adapt the request to that model. Describe movement for a video prompt and give a speech model the exact words to say.
- Share the proposed shot list and planned paid requests before starting a batch. Use an explicit generation request or an approved batch as the scope. Generate one reference or take at a time with `generate_film_shot`, passing the latest revision and, where applicable, the ID of the shot's image candidate.
- Use `resume_film_shot` with the recorded job ID when a video task is interrupted. If the original receipt cannot be confirmed, check the provider before proposing a new paid request. Reuse completed takes and keep the selection in place when generating a new candidate.
- Review composition, continuity, intelligibility and cut points. Present alternate takes for selection when the brief leaves a choice open. Use `select_film_take` to set the approved take and trim range. Reorder the saved shot list to change the cut.

## Deliver

Export with `export_film` once every shot has a selected video. Verify the resulting MP4 plays, then report its project-relative path and any creative decisions that still need review.
