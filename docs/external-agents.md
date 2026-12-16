# Connecting external agents to OhMyFilm

The desktop app can offer film projects, the Asset Canvas, and configured media tools to a local MCP client. This lets an agent in another terminal manage an identified workspace and call the same production operations as the app. [Running a coding agent inside OhMyFilm](coding-agents.md) is also supported.

1. Open **Settings → MCP Server** in the desktop application and enable the server.
2. Use the setup command for Claude Code, Codex, or Antigravity. Other clients use the command, arguments, and environment shown under **DeepSeek Harness and other MCP clients**.
3. In the agent, identify the film project before reading its storyboard, changing shot references, or requesting generation. Use the [OhMyFilm production Skill](../integrations/skills/ohmyfilm-production/SKILL.md) to guide the work.

The client registers the server as `ohmyfilm-studio`. The desktop provides the local launcher and shows recent connections. The daemon restricts operations to the selected project and configured provider capabilities. Keep the local application profile accessible only to your account. Disable the MCP Server in Settings to stop accepting connections.

For a source checkout, build and start the desktop before copying the setup command. A launcher for the source checkout can start its built desktop renderer on demand. After registering in Codex, restart the client to load the MCP server. In a client outside the project folder, call `list_projects` and `open_project` first.

| Panel | Common operations |
| --- | --- |
| Film | Read and save the storyboard, generate shots, select or remove candidates, adjust the video and separate audio levels with `select_film_take`, and export the saved cut or timed SRT with `export_film_subtitles`. |
| 3D previs | Search and place assets, edit sets and cameras, render framing stills, and run `export_previs_clip` for a shot's saved camera path and object state. The desktop renderer writes a project MP4. The clip also becomes a shot candidate by default. |
| Canvas | Use `get_canvas_workspace` to find the boards, documents and tables. Read each item for its revision, then apply edits with the corresponding save tool. `manage_canvas_boards` creates, renames, moves and deletes boards. `generate_canvas_text` returns a draft for review. |
| Assets | Search project media with `list_project_media`, inspect metadata and thumbnails with `inspect_project_media`, or use `import_project_media` to bring a project file into the managed library. Media used by a shot, stage or Canvas is protected against deletion and renaming. |
| Code | List, read and edit text files with `list_project_files`, `read_project_file` and `write_project_file`. Create, rename and delete entries through the corresponding tools. `get_project_git_changes` and `get_project_git_file` show current changes and diffs. |
| Browser | Open the selected project in the desktop app. Use `browser_use` to read, interact with, select, navigate and capture project tabs. Use `downloads` to monitor transfers and their IDs after a `download` request, and use those IDs to pause, resume or cancel them. Downloads use the desktop save flow. |

Call `list_canvas_jobs` to find saved Canvas jobs in the selected project, including jobs started in the desktop. Pass a saved ID to `get_canvas_job` to see the job's latest status, error, or output. A video job marked `resumeAvailable` can be continued with `resume_canvas_job`. Use `get_canvas_job` to follow that same ID, and `cancel_canvas_job` to stop a Canvas job when requested. `get_job` and `wait_job` take the separate IDs for long-running MCP calls. Select the same project to resume monitoring an MCP job after reconnecting.

In a Film project, `draft_film_storyboard` runs the director, writer, and reviewer against the saved script through the configured language model. If it returns a job ID, use `wait_job` to receive the draft. Apply reviewed changes with `save_film_storyboard` and the current revision. `sample_film_shot` returns stills within the selected take's trim range for a client that can inspect images.

Use `delete_film_candidate` with the shot ID, candidate ID, and current revision to remove a take from the shot. It returns the updated shot and revision. The source file stays in the project and remains available to other shots.

`analyze_film_video` uses FFmpeg on an existing project video and appends editable shots with individual source trims when requested. It takes the current Film revision and the workspace-relative video path. It uses local processing. For a job ID, use `wait_job` to retrieve the new scene and shot IDs.

Use `inspect_film_video` to check the duration, dimensions, and audio of a generated clip. Pass its project-relative `path` or the Canvas output `assetId` to `trim_film_video` or `crop_film_video` to save an edited copy. Use `join_film_clips` for a sequence and `review_film_video` to inspect a contact sheet. Other available [video tools](media-tools.md) cover resizing, area masking, frame extraction and frame composition. When an edit takes longer than the MCP wait window, call `wait_job` for the result.

`search_3d_library` and `search_stage_templates` find built-in models and furnished sets. Request thumbnails or previews to get a numbered contact sheet. Template results include era and set details. Use `matchType` and the matched and unmatched requirements to assess how closely each template fits the brief.

Use `place_library_model` with a model's `assetId`, the target `sceneId`, and the current revision from `get_film`. The tool imports the model into the project, reuses an existing copy when available, and adds a stage object with its own ID. Position is in stage meters, yaw in degrees, and scale is a multiplier of the catalog placement size.

Use `apply_stage_template` with the template ID and current revision. Preview returns an overview, top view and eye-level view, checking nearby geometry before choosing the eye-level position. Pass `hidePeople` to exclude person stand-ins or `camera` to supply a temporary position, target and focal length for the third view. Replace, merge or create a scene when ready. Existing camera tracks are preserved by default.

`save_film_previs` uses the current Film revision to save an editable 3D stage and camera tracks. A project GLB uses a workspace-relative path. For a shot that needs different blocking, call `set_shot_object_overrides` with the current revision, shot ID and object overrides for visibility, position, yaw, pitch, roll or scale. Rotations are in degrees. An entry with just the object ID resets that object to the shared stage. Use `replace: true` with an empty list to reset the whole shot.

On the desktop app, `render_previs_preview` returns stills of the saved stage or the camera framing and object state for selected shots. Pass `frame` from 0 to 1 to choose a time within each shot. Pass `camera` to add a temporary shared stage view, or `hidePeople` and `hiddenObjectIds` to change visibility in the rendered images. The images are temporary unless `saveToProject` is true and you pass the current revision. Saved stills appear as project assets.

Use `inspect_stage_model` with a scene and model object ID to inspect the GLB hierarchy. Pass the returned source hash, the current revision and selected node IDs to `split_stage_model` to make independent stage objects from the selected subtrees. The original GLB stays in the project. Geometry combined inside one mesh is split only at its existing node boundary. Use `edit_stage_objects` to apply ordered updates, duplicates and deletions to the shared scene in one revision. A duplicate uses the same GLB path as its source.

The period tea house, inn guestroom, study and academy now apply models with named object nodes. `search_stage_templates` returns those names in `componentModel.nodeNames`. For instance, inspect the tea house for a single named table or complete lantern, then pass that node's ID to the split tool. A remainder that keeps its pivot inherits shared position in shots with rotation-only overrides.

The daemon implementation is in `src/daemon/external-mcp.ts`, with the public contract in `src/shared/external-mcp.ts`. Tests exercise the launcher and session contracts.
