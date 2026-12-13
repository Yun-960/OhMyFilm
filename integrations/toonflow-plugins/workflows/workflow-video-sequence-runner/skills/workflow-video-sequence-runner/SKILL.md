---
name: workflow-video-sequence-runner
description: "For an approved sequential run, call `generate_canvas_media` with one saved video node at a time in the requested order. Use `list_canvas_jobs` to find jobs and `get_canvas_job` to check a known job's status and errors. When asked to continue a video marked `resumeAvailable`, pass its saved job ID to `resume_canvas_job`. To arrange a manual run, select video nodes in Asset Canvas and use the video-only sequential mode in Generation Queue."
---

# 视频串行队列

For an approved sequential run, call `generate_canvas_media` with one saved video node at a time in the requested order. Use `list_canvas_jobs` to find jobs and `get_canvas_job` to check a known job's status and errors. When asked to continue a video marked `resumeAvailable`, pass its saved job ID to `resume_canvas_job`. To arrange a manual run, select video nodes in Asset Canvas and use the video-only sequential mode in Generation Queue.

Use OhMyFilm project files, native tools and providers that the person has configured. Preserve the source media. Ask before sending files outside the project or starting a billable generation the person did not request.
