# OhMyFilm

OhMyFilm is a local-first desktop studio for AI-assisted filmmaking. Develop a brief into a storyboard, generate and review takes, edit the cut, and export a finished MP4 from one project.

[简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [Film workspace guide](docs/film-workspace.md)

## From brief to final cut

1. Create a **Film** project. Write a script, or ask `$ohmyfilm-production` in Chat to break a brief into scenes and shots.
2. Configure your image, video, and audio providers in **Settings → Providers**. Use the canvas to develop references, then generate or import takes for each shot.
3. Select the takes for the cut. Reorder and trim the shots, balance dialog and music, add subtitles, and preview the result.
4. Export a **1080p MP4** from the Film panel. The export appears in the project's Assets.

## Run from source

Use Node.js 22.19 or later and Bun 1.4.5 or later.

```sh
bun install --frozen-lockfile
bun run dev:desktop
```

On Windows, open [OhMyFilm.cmd](OhMyFilm.cmd) after installing the project dependencies to build and launch the desktop workspace.

Run `bun run package:win` to build a Windows x64 installer. Run `bun run package:win:dir` to build an unpacked Windows app. See the [film workspace guide](docs/film-workspace.md) for provider setup, project files, and migration.

## License and attribution

OhMyFilm is based on [WhiteTowerAI's OhMyGame](https://github.com/WhiteTowerAI/ohmygame). The source is distributed under the [Apache License 2.0](LICENSE). Bundled third-party components keep their own licenses.
