---
name: film-story-adaptation
description: Use Toonflow's archived production method to turn existing prose or a locked film script into source-traceable beats, shot blocks, and continuity-checked video prompts in OhMyFilm.
---

# Adapt a source story or locked script

Read the actual source and `get_film` when a Film project is active. Establish the source range, approved cuts or changes, and whether the user wants an adaptation or production of a locked script. Preserve the latter's events, dialogue and reveal order. Describe unfinished or unclear source ranges as such.

1. Index consequential beats and dialogue by source section and event order. Associate each beat with a planned scene, shot, or explicit omission for review. Keep the chronology of what happens distinct from when a character or the viewer learns it.
2. Budget the cut from its visible action, reaction, exact dialogue, and pauses. Split at changes in time, geography, or intention. A generation segment may cover one or more deliberate shots if it fits the chosen model. Use [the legacy planning guide](references/continuity-planning.md) for source locks, reference roles, prompt structure, and checking adjacent segments.
3. Write the starting and ending states for each planned shot. Track character and prop positions, screen direction, entrances and exits, and light or wardrobe changes. Use approved project media as references and record which output is selected. Save an editable storyboard with stable IDs and the current revision when asked.
4. Record the concrete version being reviewed and keep its generated takes associated with that version. When revising approved upstream material, identify only the affected downstream shots and references. Resume confirmed interrupted jobs via `resume_film_shot`.

Use the selected model's actual capabilities from `inspect_media_models`. Keep separate asset, dialogue, and motion instructions where the model or editing plan requires them. Report any source material, choices, or takes that remain unresolved.
