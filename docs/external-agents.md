# Connecting external agents to OhMyFilm

The desktop app can offer film projects, the Asset Canvas, and configured media tools to a local MCP client. This lets an agent in another terminal manage an identified workspace and call the same production operations as the app. [Running a coding agent inside OhMyFilm](coding-agents.md) is also supported.

1. Open **Settings → MCP Server** in the desktop application and enable the server.
2. Use the setup command for Claude Code or Codex. Other clients use the command, arguments, and environment shown under **DeepSeek Harness and other MCP clients**.
3. In the agent, identify the film project before reading its storyboard, changing shot references, or requesting generation. Use the [OhMyFilm production Skill](../integrations/skills/ohmyfilm-production/SKILL.md) to guide the work.

The client registers the server as `ohmyfilm-studio`. The desktop provides the local launcher and shows recent connections. The daemon restricts operations to the selected project and configured provider capabilities. Keep the local application profile accessible only to your account. Disable the MCP Server in Settings to stop accepting connections.

In a Film project, `draft_film_storyboard` runs the director, writer, and reviewer against the saved script through the configured language model. If it returns a job ID, use `wait_job` to receive the draft. Apply reviewed changes with `save_film_storyboard` and the current revision. `sample_film_shot` returns stills within the selected take's trim range for a client that can inspect images.

`analyze_film_video` uses FFmpeg on an existing project video and appends editable shots with individual source trims when requested. It takes the current Film revision and the workspace-relative video path. It uses local processing. For a job ID, use `wait_job` to retrieve the new scene and shot IDs.

`save_film_previs` uses the current Film revision to apply an editable 3D stage and camera tracks to one scene. Use `get_film` to find scene and shot IDs. A project GLB uses a workspace-relative path. Check the framing and capture stills in the 3D Previsualization board.

The daemon implementation is in `src/daemon/external-mcp.ts`, with the public contract in `src/shared/external-mcp.ts`. Tests exercise the launcher and session contracts.
