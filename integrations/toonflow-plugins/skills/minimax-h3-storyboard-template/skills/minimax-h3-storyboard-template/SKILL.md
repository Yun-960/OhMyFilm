---
name: minimax-h3-storyboard-template
description: Plan short-drama coverage, lock asset continuity, and develop shot prompts and previsualization in a Film project.
---

# Dyeven-H3资产分镜全流程

Read the saved script, scene and shot IDs with `get_film`. Prepare recurring character/wardrobe/prop/location references, establish screen direction and eyelines, and turn these into shot-level framing, action, camera movement, duration, and prompt constraints. Flag missing references and continuity decisions. If requested, apply stage and camera tracks with `save_film_previs` for existing scene and shot IDs. Use `save_film_storyboard` for an explicitly requested storyboard change, preserving existing IDs and takes. When the person authorizes generation, use `generate_film_shot` with the configured model and approved reference candidate IDs.

Use workspace-relative assets and existing project IDs. Confirm the intended model, inputs, and scope before a paid generation, external upload, or project change the person has not already authorized. When a tool is unavailable, report the missing operation and any editorial results you can complete.
