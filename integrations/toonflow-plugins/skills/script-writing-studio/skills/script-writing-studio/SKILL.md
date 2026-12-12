---
name: script-writing-studio
description: Develop a motion comic from script and asset references through storyboard, video prompts, sound design, and delivery.
---

# 漫剧一体化生成

Use `get_film` to read the current script, scenes and shots. Develop story beats, characters, locations and prop references, then deliver a script and ordered storyboard with shot durations. Use `draft_film_storyboard` when the person requests a model-generated draft and `save_film_storyboard` when applying an approved change. Prepare per-shot visual prompts, dialogue or narration, sound cues, music and subtitles. Use `generate_film_shot` on the requested shots with an available model, preserving existing selections. Review the takes and use `export_film` only when the person requests delivery and the saved cut has a selected video for every shot.

Use workspace-relative assets and existing project IDs. Confirm the intended model, inputs, and scope before a paid generation, external upload, or project change the person has not already authorized. When a tool is unavailable, report the missing operation and any editorial results you can complete.
