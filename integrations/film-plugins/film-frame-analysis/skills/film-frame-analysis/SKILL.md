---
name: film-frame-analysis
description: Analyze reference footage in OhMyFilm. Use for cut detection, shot-by-shot visual review, editable trim ranges, representative samples, and continuity notes.
---

# Analyze reference footage

Use a video already in the project and identify the actual source path. In Film, use **Detect shots** or call `analyze_film_video` with the current revision and source path when the person asks to create editable shots. Detection works locally and looks for abrupt visual transitions. Check weak or ambiguous boundaries by scrubbing the source.

For a written analysis, use `get_film` to identify the selected shot and `sample_film_shot` to retrieve frames inside its trim. With an image-capable model, describe shot size, camera angle, visible changes, scene facts, and recurring continuity cues. Treat implied motion, dialogue, and ambience as uncertain unless independently verified. When asked for actual extracted files, use `video_frame_strip` with the requested source interval and sampling rate. It returns an archive with frame images and a time manifest.

Keep source and cut timecodes distinct. Report the scene, shot IDs, source intervals, and the path of any exported frame archive.
