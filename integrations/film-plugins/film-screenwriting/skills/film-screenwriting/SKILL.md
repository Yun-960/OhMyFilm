---
name: film-screenwriting
description: Develop and revise a film treatment, beat sheet, screenplay scene, dialogue pass, or Fountain draft before storyboard and shot planning.
---

# Develop the script

Use the supplied brief and any existing script. In a Film project, read `get_film` before revising material. Identify the intended format, approximate runtime, and the choices the user has already locked. State assumptions that will affect the story.

1. For a new treatment, give the protagonist a concrete goal, a credible obstacle and a decision with a cost. Build the outline around decisions and consequences. Give each scene an entry condition and a change that carries into the next one.
2. For screenplay pages, separate scene headings, visible or audible action, character cues, and dialogue. Give each character a reason to speak now and let choices or interruptions carry information where dialogue would over-explain. Keep shot directions for the storyboard unless a point of view is essential to the story.
3. For a revision, preserve locked beats and names. Identify the passage where tension, causality or pacing breaks, then supply the revised text. If the target is Fountain, use plain screenplay markup and keep revision notes outside the draft.
4. Finish with the continuity facts the shot planner needs, such as time, locations, recurring props, and which details the audience already knows. Flag meaningful disagreements between the draft and the existing storyboard.

When the user asks to save a draft in the Film panel, call `save_film_storyboard` with the current revision, the script, and the existing scenes and shots. Preserve their IDs and order unless they are part of the requested edit. Keep alternate versions in a separate draft if the current script is approved. Re-read and reconcile on a revision conflict.
