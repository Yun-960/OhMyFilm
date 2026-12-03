# OhMyFilm workspace

OhMyFilm brings scripts, storyboards, production assets, AI generation, and a timeline into a local film project. Use the Film panel to assemble the cut and the Asset Canvas to develop reusable character, location, and lighting references.

## Produce a film

1. Create a **Film** project and open the **Film** panel. Add a script, scenes, and ordered shots. In **Chat**, use `$ohmyfilm-production` to turn a brief or script into an editable storyboard.
2. In **Settings → Providers**, connect the image, video, and audio providers you want to use. Build references in Film or Asset Canvas. Attach an existing project asset to reuse a reference across shots.
3. Generate or import takes and select video and optional audio for each shot. The first candidate of each kind is selected on arrival. Further candidates leave your current choice in place. Reorder or trim shots and adjust the levels of the source and selected audio. Add subtitle text and preview the cut.
4. Export once every shot has a selected video. The output is a 1920×1080 MP4 with a selectable subtitle track when the storyboard has caption text. The file is saved in the project's Assets and can be downloaded from the Film panel.

Your configured providers generate media. Model capabilities determine supported durations, reference images, and resolutions. Keep a reference attached to the project if it is needed for later takes. A failed or cancelled request stays in the shot history. If an interrupted video job has a verified provider record, use **Resume** to check and continue the original request.

## Use the filmmaking Skills

**Plugins → Discover** includes three bundled workflow plugins. Open a card to read its Skills and examples. In a Film project, enter `$` in Chat and select the Skill for the current task. The project’s plugin controls can turn these plugins on or off.

| Discover category | Plugin | Chat Skills |
| --- | --- | --- |
| Story & pre-production | Film Screenwriting | `$film-screenwriting` for treatments, scene drafts, dialogue revisions, and Fountain |
| Story & pre-production | Storyboard and Shot List | `$film-storyboard` for coverage, shot duration, framing, and continuity |
| Video | Video Direction and Rough Cut | `$film-video-direction` for shot and motion prompts, and `$film-rough-cut` for take selection, timing, and export preparation |

The bundled instructions and cards work offline. Chat uses your configured language model, and generating new media uses the selected media provider. The plugins include their upstream MIT licenses and the pinned source for each adapted workflow. [Screenwriting attribution](../integrations/film-plugins/film-screenwriting/NOTICE.md) · [Storyboard attribution](../integrations/film-plugins/film-storyboard/NOTICE.md) · [Video and editing attribution](../integrations/film-plugins/film-video-direction/NOTICE.md)

## Project portability and migration

Film projects record their type in `ohmygame.json`. The versioned storyboard, timeline, candidate paths, and recent generation jobs live in `.ohmygame/film.json`. Revision checks coordinate saves from Chat and the Film panel. Media stays in the workspace and travels with a project archive. Reattach an asset after an external move or rename if its recorded path is stale.

OhMyFilm and OhMyGame use separate application profiles. Import an existing project ZIP or open its folder to work with its media, Canvas documents, and files. Existing metadata and file names are retained for compatibility. Legacy game projects open as workspaces with their files and assets in OhMyFilm. Use OhMyGame if you need to run their original game preview.

## Local development and packaging

Use Node.js 22.19 or later and Bun 1.4.5 or later.

```sh
bun install --frozen-lockfile
bun run dev:desktop
```

Use `bun run package:win:dir` to build an unpacked Windows x64 app or `bun run package:win` to build the installer. The package includes Electron, FFmpeg, Node/npm, and six verified image, video, audio, and 3D provider plugins. An independent update feed can be configured with `OHMYFILM_UPDATE_URL`.

The workbench implementation lives in `src/renderer/film-workspace.tsx`, `src/daemon/film-store.ts`, and `src/daemon/film-export.ts`. The [production Skill](../integrations/skills/ohmyfilm-production/SKILL.md) defines the screenplay-to-shot workflow.
