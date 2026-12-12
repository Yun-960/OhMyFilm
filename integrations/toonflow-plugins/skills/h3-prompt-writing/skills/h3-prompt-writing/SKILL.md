---
name: h3-prompt-writing
description: Convert a shot brief and approved references into a model-ready video prompt and review its consistency.
---

# MiniMax H3 提示词写作技能包

Use `get_film` to read the shot prompt, planned duration, and candidate IDs when working from the timeline. Translate each shot into subject and action, framing, camera movement, visual continuity, and sound intent. Specify opening and closing frames or reference images only when the chosen provider supports that mode. Keep model-specific constraints from the references separate from the creative brief. Deliver the reviewed prompt, mode, required inputs, and unresolved details. Use `generate_film_shot` only on an explicit request, with an available model and approved candidate IDs.

Use workspace-relative assets and existing project IDs. Confirm the intended model, inputs, and scope before a paid generation, external upload, or project change the person has not already authorized. When a tool is unavailable, report the missing operation and any editorial results you can complete.
