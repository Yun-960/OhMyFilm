# Project archives

Use **Export project** in a project card's menu or an open project's menu to save a portable ZIP. A workspace folder or an archive from OhMyGame can also be opened in OhMyFilm. Use **Import project ZIP** on the Projects page, or drop the ZIP onto that page.

## Layout

The archive contains the workspace folder. Its data includes:

| Entry | Contents |
| --- | --- |
| `ohmygame.json` | Project type and project plugin settings |
| `.ohmygame/settings.json` | Project name, settings, and appearance |
| `.ohmygame/film.json` | Film storyboard, timeline, and chosen takes |
| `.ohmygame/assets.json` | Asset metadata |
| `.ohmygame/plugins/` | Plugins carried in the workspace |
| `canvas/` | Asset Canvas files |
| Other workspace files | Media, production documents, and user files |

Exports exclude dependency trees, Git repositories, build output at the workspace root, environment files, symlinks, and machine-local state. Automatic cover images can travel separately from other local state. Agent sessions and credentials live in the profile, outside the workspace ZIP.

A busy project or an archive over the import limits cannot be exported. The daemon builds the ZIP as a temporary file and streams it to the desktop save dialog or browser download.

## Import

Imported projects receive a new local identifier. The daemon reads the saved workspace metadata and checks extraction paths, entry count, and file sizes before registering the project. An invalid archive is removed from staging and reported. The import endpoint accepts the historical media type `application/vnd.ohmygame.project-archive`.

Legacy ZIP layouts with `ohmygame-project.json` and `workspace/` are still supported. Existing project types remain readable, including old game and Interactive Story workspaces. Their assets, files, and Canvas data are accessible in the film studio. The [Film workspace guide](film-workspace.md) explains the editing flow for a new Film project.

Start with `src/daemon/project-archive.ts`. Focused coverage is in `test/project-archive.test.ts` and `test/project-archive-ui.test.tsx`.
