# OhMyFilm

OhMyFilm is a local-first desktop AI film studio built for both human filmmakers and **fully autonomous AI agent video production**. Take a story brief all the way through script and storyboard breakdown, 3D whitebox previsualization, visual reference canvas, multi-provider image/video/audio generation, precision local FFmpeg editing, and final MP4 delivery—all inside one portable project.

[简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [Film workspace guide](docs/film-workspace.md) · [External agents & MCP](docs/external-agents.md) · [Documentation index](docs/README.md)

## Fully autonomous agent video production

OhMyFilm is designed so AI agents can direct, generate, inspect, and edit an entire film end to end—without fragile GUI scripting or screen-clicking. Run agents right inside the built-in Chat panel (`$ohmyfilm-production`) or connect external agents (**Claude Code**, **Codex**, **Antigravity**, **DeepSeek Harness**, or any MCP client) over the local **Model Context Protocol (MCP)** server (`ohmyfilm-studio`).

1. **Autonomous Script & Storyboard** — Break a story brief into scenes, shots, durations, prompts, and timed subtitles, then iterate shot by shot with concurrency-safe incremental updates (`draft_film_storyboard`, `save_film_storyboard`, `update_film_shot`).
2. **3D Whitebox Previsualization & Spatial QA** — Assemble shared 3D sets from the built-in model library and period templates, pose and animate articulated character stand-ins (`pose`, `lookAt`, `objectTracks`), verify overlaps, camera occlusion, sightlines, and GLB watertightness via BVH triangle-mesh checks (`inspect_stage_spatial`, `inspect_stage_model_topology`), and render framing stills or whitebox clips.
3. **Visual Reference & Resumable Generation Canvas** — Build character sheets, scene boards, and dependency-chained image/video/audio pipelines; submit batch jobs, track history, and resume interrupted video generations without duplicate spend (`list_canvas_jobs`, `resume_canvas_job`).
4. **Precision Local Editing, Tracking & Reframing** — Perform frame-accurate trimming and joining with exact source/fractional FPS (`23.976`, `24`, `29.97`, `59.94`), full-file VFR protection, and preserved A/V start offsets; mix multi-track narration, BGM, SFX, and L-cut/J-cut video sound bridges (`mix_film_audio`); track moving subjects locally with streaming pyramidal optical flow and multi-timepoint anchors (`track_film_subject`); and render keyframed dynamic pan or 1×–8× cross-aspect zoom reframing (`crop_film_video`, `reframe_film_video`, including 16:9 → 9:16).
5. **Live Studio Co-Pilot & Safe Unattended Runs** — Inspect and control every open panel (`get_editor_state`, `switch_panel`, `select_editor_items`, `focus_editor_item`, `capture_editor_panel`, `control_playback`, even while minimized) and protect long autonomous runs with content-addressed, rollback-safe project checkpoints (`create_project_checkpoint`, `preview_restore_checkpoint`, `restore_project_checkpoint`).

## Six integrated studio panels

| Panel | Capabilities |
| --- | --- |
| **Film** | Script & storyboard editor, multi-candidate take management, timeline trimming, global audio tracks, frame-accurate local MP4 export, and timed SRT subtitles. |
| **3D Previs** | Built-in 3D model library and furnished scene templates, GLB node splitting, articulated actor poses & animated walking tracks, camera keyframes, BVH mesh collision/sightline checks, and whitebox clip rendering. |
| **Canvas** | Infinite node workspace for prompts, image/video/audio/3D generation chains, Markdown documents, structured tables, auto-layout, conflict-safe autosave, and resumable generation queues. |
| **Assets** | Project media browser with thumbnails and metadata inspection, deep reference auditing (Film, Canvas, and project JSON/HTML/text files), duplicate detection with safe reclaimable size stats, and reference-safe batch move/delete/replace. |
| **Code** | Workspace file tree, syntax-highlighted viewer/editor, paged reading and line-accurate patching for large production files (up to 8 MiB), full-text search, and read-only Git diff inspection. |
| **Browser** | Embedded desktop browser with tab and download management plus agent automation (`click`, `type`, `drag`, `wait_for`, workspace-restricted file upload, and screenshots). |

## Key highlights

- **Local-first & portable**: Scripts, storyboards, 3D stages, canvas boards, and media live as ordinary files in one project folder—easy to inspect, back up, version with Git, or export as an archive.
- **Multi-agent & multi-provider**: First-class support for **Claude Code**, **Codex**, **Antigravity**, and generic MCP clients, paired with configurable image, video, audio, 3D, and text providers plus extensible plugins.
- **Production-grade data safety**: Content-addressed project checkpoints deduplicate large media bytes, persist automatic pre-restore backups inside a rollback-safe transaction, guard against concurrent edits, and keep paid generation receipts resumable.
- **Bilingual interface**: Full English and Simplified Chinese UI (`Settings → Language`).

## From brief to final cut

1. Create a **Film** project. Write a script, or ask `$ohmyfilm-production` in Chat to break a brief into scenes and shots.
2. Configure your image, video, and audio providers in **Settings → Providers**. Use the Canvas and 3D Previs panels to develop references and blocking, then generate or import takes for each shot.
3. For autonomous external-agent workflows, enable **Settings → MCP Server** and copy the setup command for **Claude Code**, **Codex**, **Antigravity**, or another MCP client.
4. Select takes, refine timing, mix dialog and music, add subtitles, and export a **1080p MP4** (or custom-FPS master) straight to project Assets.

## Run from source

Use Node.js 22.19 or later and Bun 1.4.5 or later.

```sh
bun install --frozen-lockfile
bun run dev:desktop
```

On Windows, open [OhMyFilm.cmd](OhMyFilm.cmd) after installing the project dependencies to build and launch the desktop workspace.

Run `bun run package:win` to build a Windows x64 installer. Run `bun run package:win:dir` to build an unpacked Windows app.

## Documentation

- [Film workspace guide](docs/film-workspace.md) — provider setup, project files, storyboard workflow, and migration.
- [Connecting external agents (MCP)](docs/external-agents.md) — Claude Code, Codex, Antigravity, and full MCP tool catalog.
- [Built-in coding agents](docs/coding-agents.md) — running autonomous coding and production agents inside OhMyFilm.
- [Local media & video tools](docs/media-tools.md) — trimming, cropping, reframing, optical-flow tracking, and audio mixing.
- [Checkpoints & recovery](docs/checkpoints.md) — content-addressed snapshots, diff previews, and rollback safety.
- [Full documentation index](docs/README.md) — architecture, module map, and developer guides.

## License and attribution

OhMyFilm is based on [WhiteTowerAI's OhMyGame](https://github.com/WhiteTowerAI/ohmygame). The source is distributed under the [Apache License 2.0](LICENSE). Bundled third-party components keep their own licenses.
