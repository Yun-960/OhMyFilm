# OhMyFilm documentation

The [Film workspace guide](film-workspace.md) covers setup, model providers, the production Skill, editing, export, and opening earlier project folders or archives.

## Implementation map

| Area | Entry points |
| --- | --- |
| Film workbench and timeline | `src/renderer/film-workspace.tsx`, `src/renderer/film-playback.tsx`, `src/renderer/film-document.ts` |
| Film project state and export | `src/shared/film.ts`, `src/daemon/film-routes.ts`, `src/daemon/film-store.ts`, `src/daemon/film-export.ts` |
| Agent and production Skill | [ohmyfilm-production](../integrations/skills/ohmyfilm-production/SKILL.md), `src/daemon/film-agent-tools.ts` |
| Asset Canvas | `src/renderer/asset-canvas-workspace.tsx`, `src/daemon/canvas-routes.ts`, `src/shared/asset-canvas-schema.ts` |
| Projects and archives | `src/daemon/projects.ts`, `src/daemon/project-archive.ts`, `src/shared/project-file.ts` |
| Provider setup and integrations | [Custom models](custom-models.md), [media providers](media-provider-plugins.md), [audio providers](audio-providers.md) |
| Desktop and release checks | `src/desktop/main.ts`, `src/desktop/preload.cts`, `electron-builder.yml`, `scripts/check-packaged-desktop.mjs` |

## Project formats and compatibility

OhMyFilm uses the upstream workspace and archive formats for portability. The film timeline adds its own versioned file. Open a legacy folder or import a legacy ZIP to retrieve its files, assets, and Canvas boards. Historical file and plugin identifiers remain readable for that purpose.

Run `bun run typecheck`, `bun run lint`, and the film tests in `test/film.test.ts` and `test/film-workspace.test.tsx` when changing the workbench. The normal build verifies and prepares the signed Film provider set. `bun run prepare:preinstalled-plugins` prepares the broader historical fixtures for compatibility suites.
