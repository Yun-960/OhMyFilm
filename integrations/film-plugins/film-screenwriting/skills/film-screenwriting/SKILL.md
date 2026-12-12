---
name: film-screenwriting
description: Develop and revise a film treatment, beat sheet, screenplay scene, dialogue pass, or Fountain draft before storyboard and shot planning.
---

# Develop the script

Use the supplied brief and any existing script. In a Film project, read `get_film` before revising material. Identify the intended format, approximate runtime, and the choices the user has already locked. State assumptions that will affect the story.

1. Classify the input as a brief, an idea, a source story, or a finished screenplay. For a treatment, give the protagonist a concrete goal, a credible obstacle and a decision with a cost. Build scenes around action and consequence.
2. Adapt prose through what can be shown or heard. Tie details to observable actions, timing, choices, props, or sound. Map each required source beat to the scene where the audience learns it. Present proposed changes to meaning or reveal order as explicit adaptation decisions.
3. On screenplay pages separate scene headings, visible or audible action, character cues, dialogue, and significant silence. Check that speaking and reaction time fit the intended runtime. Use plain Fountain markup when requested and keep revision notes outside the draft.
4. For a revision, preserve locked beats, dialogue, names, and the intended reveal order. Identify why a specific passage is failing. Record the continuity facts and remaining uncertainties for the shot planner, including what each character and the audience know when a scene begins and ends.

When the user asks to save a draft in the Film panel, call `save_film_storyboard` with the current revision, the script, and the existing scenes and shots. Preserve their IDs and order unless they are part of the requested edit. Keep alternate versions in a separate draft if the current script is approved. Re-read and reconcile on a revision conflict.
