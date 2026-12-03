# Connecting external agents to OhMyFilm

The desktop app can offer film projects, the Asset Canvas, and configured media tools to a local MCP client. This lets an agent in another terminal manage an identified workspace and call the same production operations as the app. [Running a coding agent inside OhMyFilm](coding-agents.md) is also supported.

1. Open **Settings → MCP Server** in the desktop application and enable the server.
2. Use the setup command for Claude Code or Codex. Other clients use the command, arguments, and environment shown under **DeepSeek Harness and other MCP clients**.
3. In the agent, identify the film project before reading its storyboard, changing shot references, or requesting generation. Use the [OhMyFilm production Skill](../integrations/skills/ohmyfilm-production/SKILL.md) to guide the work.

The client registers the server as `ohmyfilm-studio`. The desktop provides the local launcher and shows recent connections. The daemon restricts operations to the selected project and configured provider capabilities. Keep the local application profile accessible only to your account. Disable the MCP Server in Settings to stop accepting connections.

The daemon implementation is in `src/daemon/external-mcp.ts`, with the public contract in `src/shared/external-mcp.ts`. Tests exercise the launcher and session contracts.
