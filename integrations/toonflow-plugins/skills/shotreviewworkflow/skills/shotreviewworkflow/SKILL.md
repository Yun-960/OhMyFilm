---
name: shotreviewworkflow
description: Review film takes against their shot brief, rank concrete rework items, and verify a replacement candidate.
---

# 短剧审片与返工工作流

Use `get_film` to find the requested shot and selected take. Compare the shot prompt and supplied references against visible character, staging, continuity, composition, timing, and defects using `sample_film_shot` where there is a selected video. Record evidence with shot IDs and timecodes, impact, a keep/rework decision, and the smallest concrete repair. Keep the current take until the person requests a replacement or a selection change. Save an approved candidate via `select_film_take` using the latest revision.

Use workspace-relative assets and existing project IDs. Confirm the intended model, inputs, and scope before a paid generation, external upload, or project change the person has not already authorized. When a tool is unavailable, report the missing operation and any editorial results you can complete.
