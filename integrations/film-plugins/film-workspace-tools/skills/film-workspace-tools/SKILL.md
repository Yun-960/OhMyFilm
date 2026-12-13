---
name: film-workspace-tools
description: Use OhMyFilm through its connected MCP tools from an external assistant. Use for selecting the film project, inspecting configured models, making scoped edits, or tracking a media job by its ID.
---

# Operate OhMyFilm through MCP

1. Discover the connected OhMyFilm tools. Call `get_project` to verify the active project. If a different project is required, choose it with `list_projects` and `open_project`, then confirm the new target before editing. In the built-in Film chat, the workspace is already scoped to the current project.
2. Use the discovered tool schemas. Read `get_film` before editing the storyboard, and pass its latest revision whenever the edit takes a revision. Use `canvas_initialize` and `canvas_check` for requested Asset Canvas work. For ordinary file edits, read from the selected workspace and use its available file tools. If the environment exposes no such file tool, use the film and canvas operations it actually offers.
3. Look up media provider and model IDs with `inspect_media_models`. Use project-relative media paths from actual results. Keep a reference, take, or export associated with the requested project even if another project has a file with the same name.
4. When the MCP bridge returns a job ID for a long-running tool call, use `get_job` or `wait_job` with that ID. `cancel_job` may stop waiting after a provider has started charging.
5. For saved Asset Canvas jobs, find matches with `list_canvas_jobs` and check the latest status and error of a known job with `get_canvas_job`. When asked to continue a video marked `resumeAvailable`, pass its Canvas job ID to `resume_canvas_job` and follow it with `get_canvas_job`. Use `cancel_canvas_job` when asked to stop a Canvas job.
6. For Film shot jobs, read `jobs` in `get_film`. Use `resume_film_shot` with the Film job ID and latest revision when asked to continue a recoverable Film task.

Use `draft_film_storyboard` for a reviewable written draft or `sample_film_shot` to inspect reference frames inside a selected shot's trim. These tools are available in Film projects. The draft uses the project's language model, and a sample contains project images that the external client can inspect.

Report the resulting project-relative paths and whether the work was saved, generated, or is still running. Keep plugin setup and provider credentials inside the user's intended scope. The external bridge exposes its actual project tools and any enabled project plugin tools in the MCP catalog.
