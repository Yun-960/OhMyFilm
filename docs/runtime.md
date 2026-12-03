# Application runtime

The renderer shows projects, production tools, assets, and model settings. A local Fastify daemon manages the workspace files, active agent sessions, plugin hosts, and generation jobs. The Electron main process launches and supervises the desktop daemon. Desktop windows use its per-launch local address and token through the preload bridge.

## Development

`bun run dev` starts Vite on port 43120 and the daemon on port 43110. Vite forwards application API calls to the daemon. `bun run dev:desktop` builds the host and opens the Electron interface against Vite. The desktop daemon chooses free ports for its API and plugin pages.

A daemon entry point acquires its profile directories before loading settings. Set `OHMYGAME_DATA_DIR` and `PI_CODING_AGENT_DIR` to isolated temporary directories to run a second local instance. The [recovery guide](runtime-recovery.md) explains ownership and desktop restart behavior.

## Trusted local boundary

The app expects a trusted local user and listens on loopback by default. Desktop windows authenticate to the daemon and receive only the APIs exposed by the preload. Plugins use capability grants, scoped file access, and a separate origin for their pages. The optional [MCP server](external-agents.md) lets configured local clients use a scoped set of project tools. Provider calls use configured credentials and send the inputs needed for the requested generation.

## Network proxy

Network settings apply to provider and service requests handled by the application. The desktop can resolve the system proxy. An agent CLI or plugin may also have its own network configuration. See `src/daemon/network-settings.ts`, `src/daemon/proxy.ts`, and `src/desktop/system-proxy.ts`.

## Persistence

The browser development daemon defaults to `.data/` in the source tree. The desktop stores its settings in the OhMyFilm application profile. Managed projects live in daemon data, while projects opened from an existing folder use that folder.

The workspace stores portable project files, Canvas data, metadata, and assets. `ohmygame.json` identifies the project type and `.ohmygame/film.json` records the film plan, timeline, and take references. Host state such as credentials and active sessions stays in the profile. See [project archives](project-archives.md) for the ZIP layout and [film production](film-workspace.md) for the editing workflow.

## Agent instructions

The daemon assembles project, plugin, and personal instructions for a conversation. The film production Skill is staged for Film projects. See [coding agents](coding-agents.md) for the desktop-managed CLI settings.

## Agent notifications

Desktop notifications can open the related conversation when a turn needs attention or finishes. Configure them in General settings. A browser uses the notification capabilities of its own environment.

## Browser panel

The desktop Browser panel can navigate approved web pages and provide context to an agent. It uses its own desktop browser integration. See `src/daemon/browser-driver.ts`.

## Assets and their sources

Workspace Assets holds project media and generated outputs. The Asset Library also searches configured asset sources. Agents can use `asset_search` to find candidates and `asset_use` to add one to the project.
