---
name: film-storyboard
description: Draft and review a written storyboard for a Film project. Use for screenplay coverage, shot lists, director briefs, runtime estimates, and continuity checks before media generation.
---

# Draft and review a storyboard

Read `get_film` to locate the saved script, existing work, and current revision. Carry forward the user's locked decisions. Ask about any unresolved choice that materially changes the requested sequence.

## Draft new scenes and shots

- For a saved script in Film, call `draft_film_storyboard` with the revision and any requested focus or target seconds. Three configured text calls produce the director brief, the writer's ordered scenes and shots, and the reviewer's evidence-based findings. Present the plan and open questions. Mention any reviewer finding that affects the requested result.
- If a Film project or its storyboard tool is unavailable, plan directly from the supplied story using the same roles as editorial passes. First define the scope and locks. Then give each shot a purpose, framing, visible action, camera behavior, sound and duration. Finally compare coverage, total duration and continuity against the source. Explain what you could verify.
- For existing shots, work from their saved prompts and IDs. Use the [continuity reference](references/continuity.md) when assessing screen direction, action, props or sound. For a targeted review, give specific findings by shot and the smallest correction.

## Apply an approved plan

Use `save_film_storyboard` when the user requests saving. Pass the complete scene and shot lists and preserve unaffected scenes, their IDs, and the IDs of existing shots. Use the draft's generated IDs for new scenes and shots. Re-read and reconcile if the project changed while planning. Keep clip durations between 1 and 30 seconds and record continuity decisions in the scene summary or shot prompt.

Review written coverage and production feasibility. Describe visual or audio quality only after seeing or hearing material. A request for a storyboard draft ends with the written plan.
