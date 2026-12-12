---
name: video-analysis-frames
description: Break down reference footage by shot, inspect actual frames and timecodes, and produce an editable reshoot table.
---

# 视频抽帧分析｜漫剧复拍镜头表

Read the Film project with `get_film`. For an existing shot with video, inspect representative stills and timecodes with `sample_film_shot` using an image-capable model. If the person asks to add a cut-detected breakdown, use `analyze_film_video` with the latest revision and a real workspace-relative video path; this appends an editable scene and detected shots. Report shot number, in/out time, duration, framing, visible movement, lighting, location, and useful reconstruction cues. Distinguish observations from inferences. Frame sampling does not transcribe speech or recover between-frame movement.

Use workspace-relative assets and existing project IDs. Confirm the intended model, inputs, and scope before a paid generation, external upload, or project change the person has not already authorized. When a tool is unavailable, report the missing operation and any editorial results you can complete.
