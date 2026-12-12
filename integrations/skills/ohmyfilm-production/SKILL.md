---
name: ohmyfilm-production
description: Turn a film brief, idea, source story, finished script, or reference video into an editable OhMyFilm production. Use to plan or continue a project across screenwriting, storyboard, reference assets, generated takes, rough cut, and delivery.
---

# Plan and produce a film

Use `get_film` to read the current script, storyboard, selected takes, and revision. Resume from the first unresolved part of the requested work. If the person asks for advice or revisions to the Skill itself, use the supplied material for that request.

## Choose a starting point

- **Brief or assignment.** Identify the intended deliverable, audience, runtime or aspect constraints, and mandatory claims or assets. Offer decisions only when ambiguity changes the creative result.
- **Idea.** Establish the main subject, the change by the end, and the intended feeling. Propose a short treatment before expanding it.
- **Novel or story.** Track where each adapted event came from and which changes are approved. Use the canon-aware or episodic methods when needed.
- **Finished screenplay.** Read the approved scenes and preserve their story and dialogue. Start with the earliest requested production stage, often source breakdown or shot design.
- **Existing footage.** Inspect its project paths and choose whether it is reference material, footage for the cut, or both.

Use [format and production decisions](references/production-decisions.md) to pick a method for the project and to record the visual direction. Carry forward the person's chosen aspect ratio, language, visual references, and model choices. For a new look, a short editable visual rule covers palette, materials, lighting, framing, and finish. Use one approved reference or look test when it lowers the risk of a larger generation batch. A requested treatment or storyboard can use labeled provisional visual decisions.

## Plan the edit

- Translate the brief or script into scenes and ordered shots. Give each shot a visual beat, realistic duration, concrete action and framing, and dialogue or subtitle text where needed. For a complex sequence, use `draft_film_storyboard` with the current revision, focus, and target runtime if that tool is available. It returns a director brief, writer draft, and reviewer findings to inspect before applying. Preserve shot IDs across revisions so their takes remain linked.
- Record recurring characters, wardrobe, props, locations, lighting, and screen direction in the scene summaries. Reuse approved reference images for subsequent shots. Describe the intended cut between adjacent shots when their poses or camera direction need to match.
- Store the editable plan with `save_film_storyboard`, including the current revision, scenes and shots. Use `attach_film_asset` for approved image, video, or audio references. After a revision conflict, re-read and reconcile the person's edits before saving again.

## Study a reference video

- In the Film timeline, **Detect shots** can turn a project video into an editable scene. If the footage is already attached, read `get_film` and identify the reference shots by ID. Ask which source to use only if the footage is ambiguous.
- For each requested shot, use `sample_film_shot` with an image-capable language model. Compare the sampled frames in timestamp order. Identify recurring characters, locations, props and lighting, and use stable names across shots. The samples show selected moments and do not contain a soundtrack. Mark inferred motion, dialogue, and sound cues as proposals where needed.
- Offer editable notes for each shot: the continuity facts, a first-frame image prompt, a motion prompt with action and camera behavior, and separate dialogue, ambience, or effects cues. When asked to update the film, use `save_film_storyboard` to save continuity summaries and motion prompts under the existing IDs. Keep the source takes and trim ranges so the reference and later generations can be compared.

## Generate and review

- Use `inspect_media_models` for the chosen provider's reference modes, resolutions and clip durations. Adapt the request to that model. Describe movement for a video prompt and give a speech model the exact words to say.
- Share the proposed shot list and planned paid requests before starting a batch. Use an explicit generation request or an approved batch as the scope. Generate one reference or take at a time with `generate_film_shot`, passing the latest revision. Use `referenceCandidateIds` to submit image references in order. In frame mode, list the opening frame first and the optional closing frame second.
- Use `resume_film_shot` with the recorded job ID when a video task is interrupted. If the original receipt cannot be confirmed, check the provider before proposing a new paid request. Reuse completed takes and keep the selection in place when generating a new candidate.
- Review composition, continuity, intelligibility and cut points. Present alternate takes for selection when the brief leaves a choice open. Use `select_film_take` to set the approved take and trim range. Reorder the saved shot list to change the cut.

## Deliver

Export with `export_film` once every shot has a selected video. If separate captions are requested, use the Film panel's SRT export or an available subtitle export tool. Verify the resulting MP4 plays, then report the project-relative file paths and decisions still under review.
