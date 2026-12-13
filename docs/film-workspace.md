# OhMyFilm workspace

OhMyFilm brings scripts, storyboards, production assets, AI generation, and a timeline into a local film project. Use the Film panel to assemble the cut and the Asset Canvas to develop reusable character, location, and lighting references.

## Produce a film

1. Create a **Film** project and open the **Film** panel. Add a script, scenes, and ordered shots. In **Chat**, use `$ohmyfilm-production` to turn a brief or script into an editable storyboard.
2. In **Settings → Providers**, connect the image, video, and audio providers you want to use. Build references in Film or Asset Canvas. Attach an existing project asset to reuse a reference across shots.
3. Click a shot in the timeline to edit its prompt, choose ordered references and provider options, review prior takes, and adjust its trim and mix. Confirm the selected shot before submitting a video job. Further candidates leave the current selection in place.
4. Export once every shot has a selected video. The 1920×1080 MP4 includes a selectable subtitle track when the storyboard has captions. The Film panel can also export an `.srt` file with the same cut timings.

Agents can adjust a shot's sound mix with `select_film_take` and retrieve the timed SRT with `export_film_subtitles`. Both use the current Film revision.

In the **Film** panel, choose **Expand script** for a larger reading and editing area that shares the panel’s autosave. Press **Escape** to close it.

Your configured providers generate media. Model capabilities determine supported durations, reference images, and resolutions. Keep a reference attached to the project if it is needed for later takes. A failed or cancelled request stays in the shot history. If an interrupted video job has a verified provider record, use **Resume** to check and continue the original request.

Use **Remove version** to remove a candidate from a shot. The media file remains in the project and can be attached again. Removing a selected version clears that selection. For a selected video, it clears the trim points as well. Agents can do the same with `delete_film_candidate` using the shot ID, candidate ID, and current revision from `get_film`.

With a saved script or brief, open **Storyboard team** in the Film planning panel. Set an optional focus and target runtime. The director, writer, and continuity reviewer make three requests through the configured language model. Review the proposed scenes, running time, and shot-specific findings. **Add draft scenes and shots** appends the selected draft to the editable film. Chat can run the same workflow through `$film-storyboard`.

## Connect Alibaba Wan video

In **Settings → Providers**, connect **Alibaba Model Studio · Video**. Enter your workspace HTTPS URL, such as `https://<workspace-id>.cn-beijing.maas.aliyuncs.com/api/v1`, and its API key. Load the presets to choose **HappyWan**, **HappyWan Prime**, **Wan 3.0 Video**, or **Wan 3.0 Video Prime** as available for your region. On an existing Model Studio video connection, refresh the model list and turn on the new models. Pick an enabled model in Film or Asset Canvas. This HappyWan workflow supports text, a first frame, first and last frames, or ordered image references, at fixed durations from 2 to 45 seconds. Model access must be active in the matching Alibaba workspace. [HappyWan video API](https://help.aliyun.com/zh/model-studio/happywan-video-generation-api-reference)

Connect **Alibaba Model Studio · Audio** in the same settings page with a Beijing or Singapore workspace address and matching API key. Choose **Qwen-Audio 3.1 TTS Plus** or **TTS Flash** for spoken lines, or **TTS Next** for sound effects and ambience from prompts. The models appear under their respective audio modes in Film and the Audio Canvas node. [Qwen voice synthesis API](https://help.aliyun.com/zh/model-studio/qwen-audio-tts-http-api) · [Sound generation API](https://help.aliyun.com/zh/model-studio/audio-generation-api)

For Qwen chat, add a custom provider using **OpenAI Chat Completions** and your matching Model Studio `/compatible-mode/v1` URL.

The connection supports text-to-video, local image references, and explicit first and last frames. In the Film shot inspector, you can choose whether the new video includes generated sound. Alibaba charges the configured account for submitted jobs. [Alibaba Model Studio API reference](https://help.aliyun.com/zh/model-studio/wan3-video-generation-api-reference)

## Work with reference footage

On the Film timeline, choose a video from the project or upload one to **Detect shots**. Local FFmpeg analysis checks for abrupt visual cuts in clips up to two minutes long and adds up to 32 editable shots in a new scene. The shots share the original file and have individual trim ranges. Check the boundaries on footage with fades or fast camera movement.

To study the cut for a new production, select an image-capable language model in Chat and use `$ohmyfilm-production` to analyze the reference scene. Chat can sample stills inside each shot's trim and draft continuity notes, first-frame and motion prompts, and proposed audio cues. The stills go to the language model you selected. The model cannot hear the source audio from the stills.

In Asset Canvas, select an image and open **Image tools → Color grade**. Compare the original and preview, adjust brightness, contrast, saturation, temperature, sharpening, and noise reduction, or apply a preset such as warm, cool, or black and white. Save to create a new PNG asset with the original dimensions and transparency.

Select a still and open **Image tools → Multi-angle reference** to choose the orbit, elevation, distance, lens, and an image model that accepts references. Generate one view or create three editable drafts for the original axis, right profile, and reverse view. Each generated view appears as a separate image asset. Both actions retain the original as a shared reference. Drafts run when you generate them individually. The camera controls guide an image model, so review continuity and framing in the result. This workflow adapts the camera controls in `packages/nodes/imageNode/src/imageMultiAngle.ts`. [Toonflow source repository](https://github.com/HBAI-Ltd/Toonflow-app)

For single-model framing, select a shot in the Film timeline and open **3D shot framing** in its inspector. Pick a project GLB, orbit or zoom to compose a still, and save it to the shot as an image candidate.

Open the **3D Previsualization** tab (`3D 白模预演`) beside **Film** to arrange several project GLBs and stand-ins. In an empty Film project, use **Add first scene and shot**. Choose a scene and shot at the top of the board. **Upload GLB** adds a model to the project, and **Two-person dialogue setup** adds two people and a table to an empty stage using built-in stand-ins. Each object has its own position, rotation and scale, and shots in the same scene share the stage. The single-model inspector also links to this tab.

Use **Scene templates** (`场景模板`) to start with a classroom, hospital ward, historic street market, Jiangnan water town, or another furnished set. You can move the classroom desks and chairs, ward beds and IV stands, and historic market buildings and stalls individually. The original furnished sets and compounds, including the 84 m water town, load as grouped GLBs. **Set overview** returns the camera to the template composition. [Toonflow scene recipe source](https://github.com/HBAI-Ltd/Toonflow-app/blob/master/packages/nodes/trumanMap/src/setTemplates.ts)

New applications of the period tea house, inn guestroom, study and academy use models with named nodes for individual props and furniture. The template picker shows how many parts can be separated. The Agent can inspect the node names and split selected items into separate stage objects. [3D tools for external agents](external-agents.md)

Apply a template directly to an empty scene. For a populated stage, the dialog defaults to creating a new scene and shot. Choose merge to add the template objects to the current stage, or confirm replacement to swap the set. Both preserve the scene's existing shots, takes, and camera tracks.

Use **Model library** (`3D 模型库`) to browse built-in architecture, furniture, props, nature, transport and actor models, or switch to the project's GLBs. Search by name or keyword, filter by category, and select a thumbnail to orbit the model and see its attribution. **Place on stage** copies a built-in model to the project the first time and reuses the same file for subsequent placements. A model already in the project is linked directly. Models travel with the project and work offline. Download the MIT license, notice and asset provenance from the library. [Asset provenance](../src/renderer/assets/previs-library/source-map.json)

For a camera move, set the playhead, orbit to compose the view, and save a camera key. Each shot keeps its own positions, aim points and focal lengths. Scrub or play the track, then use **Save stage frame to shot** to add a 1920×1080 PNG to the current shot's image candidates. **Render camera track to shot** (`渲染运镜为镜头视频`) adds a silent 1280×720, 24 fps clip to the same shot's video candidates. It uses the shot duration and the device's available MP4 or WebM encoder. The board and Film panel share the same selected shot and save the same project data. Stage editing and capture work locally without configuring a model provider.

An Agent can use `export_previs_clip` with the saved scene, shot, and Film revision to render that camera track and the shot's object overrides. The clip is added to the shot's video candidates by default. Set `attachToShot: false` to save it in project assets only.

With the 3D Previsualization board active, Chat shows a context chip for the selected scene and shot. Ask the Agent to compare built-in sets, preview a template before committing it, or render stills from the saved shot cameras. The desktop renders these previews locally in the background. [3D tools for external agents](external-agents.md)

The stage and per-shot camera workflow adapts ideas from Toonflow's `packages/nodes/trumanMap`. Classroom, ward and market layouts adapt its `setTemplates.ts` recipes to static stand-ins. The scene and camera keys travel with the Film document and project assets. [Toonflow source repository](https://github.com/HBAI-Ltd/Toonflow-app)

In **Object settings for** (`物件设置范围`), choose **Current shot** to save a selected object's visibility, position, rotation or scale for that shot. **Reset to shared stage** removes that object's override. The preview uses the chosen scope, and a shot with saved overrides opens in **Current shot** by default. Agent tools can inspect a grouped GLB and turn selected subtrees into stage objects. [3D tools for external agents](external-agents.md)

## Use the filmmaking Skills

In a Film project, type `$` in Chat and choose the Skill for the job. `$ohmyfilm-production` coordinates the production from brief to export. **Plugins → Discover** shows the bundled workflows and local Toonflow adaptations, with one card per equivalent workflow. The project's plugin controls can turn each plugin on or off.

| Discover category | Plugin | Chat Skills |
| --- | --- | --- |
| Story & pre-production | Film Screenwriting | `$film-screenwriting` for treatments, dialogue revisions, and Fountain. `$film-story-adaptation` for a locked script or source story. `$film-episodic-production` for a series with shared assets. |
| Story & pre-production | Storyboard Team | `$film-storyboard` for director, writer, and continuity reviewer passes that produce an editable shot proposal |
| Story & pre-production | Motion Comic Production | `$film-comic-production` for comic episode scripts, reference art, shots, dubbing, captions, and delivery |
| Video | Video Direction and Rough Cut | `$film-video-direction` for shot and motion prompts, and `$film-rough-cut` for take selection, timing, and export preparation |
| Video | Frame-by-Frame Analysis | `$film-frame-analysis` for editable cuts, reference stills, and visual continuity notes |
| Video | FFmpeg Media Processing | `$film-ffmpeg-media` for local frame extraction, GIFs, and image-sequence assembly |
| Art | Image Generation | `$film-image-generation` for asset images, keyframes, and multi-angle references |
| Art | Production Asset Management | `$film-asset-management` for reusing approved files and versions in Film and Asset Canvas |
| Video | Video Generation | `$film-video-generation` for ordered references, first and last frames, and recovery of recorded tasks |
| Audio | Audio Generation | `$film-audio-generation` for speech, effects, and music through connected models |
| 3D | 3D Director | `$film-3d-director` for blocking, camera poses and track edits, and stills from the 3D previsualization board |
| Workflow | Film Workspace Tools | `$film-canvas` for reference boards and media dependencies, and `$film-workspace-tools` for project selection and job tracking through MCP |

The bundled instructions and cards work offline. Chat uses your configured language model, and generating new media uses the selected media provider. The packages include source attribution and upstream MIT terms. [Production](../integrations/skills/ohmyfilm-production/NOTICE.md) · [Screenwriting](../integrations/film-plugins/film-screenwriting/NOTICE.md) · [Storyboard](../integrations/film-plugins/film-storyboard/NOTICE.md) · [Video and editing](../integrations/film-plugins/film-video-direction/NOTICE.md) · [Canvas and MCP](../integrations/film-plugins/film-workspace-tools/NOTICE.md)

| Toonflow Skill in the source checkout | OhMyFilm entry |
| --- | --- |
| `packages/skills/workflow` | `$ohmyfilm-production` with specialized writing, motion, and editing Skills |
| `packages/skills/workflow/references/sop/shortDrama` | `$film-comic-production` for the AI comic drama and motion comic workflows |
| `packages/skills/workflow/old` | `$film-story-adaptation` |
| `packages/skills/v118workflow` | `$film-episodic-production` |
| `packages/teams/storyboardTeam/skills/storyboard` | `$film-storyboard` |
| `packages/skills/canvas` | `$film-canvas` |
| `packages/mcp/skills/toonflow` | `$film-workspace-tools` |
| `packages/nodes/trumanMap` | Native 3D previsualization board and `$film-3d-director` |
| `packages/nodes/frameAnalysisNode` | `$film-frame-analysis`, Film's local cut detection, and shot frame sampling |
| `packages/nodes/imageGenerationNode`, `videoGenerationNode`, and `audioGenerationNode` | Native image, video and audio generation tools with individual Skill cards |
| `packages/tools/ffmpeg` and `assetOperator` | Native project media tools and asset reuse with dedicated Skill cards |

These entries use the OhMyFilm project format and its tools. Toonflow distributes additional node, tool, and Skill packages through its own marketplace and host. [Toonflow plugin marketplace](https://api.toonflow.net/console/plugIn)

## Project portability and migration

Film projects record their type in `ohmygame.json`. The versioned storyboard, timeline, candidate paths, and recent generation jobs live in `.ohmygame/film.json`. Revision checks coordinate saves from Chat and the Film panel. Media stays in the workspace and travels with a project archive. Reattach an asset after an external move or rename if its recorded path is stale.

OhMyFilm and OhMyGame use separate application profiles. Import an existing project ZIP or open its folder to work with its media, Canvas documents, and files. Existing metadata and file names are retained for compatibility. Legacy game projects open as workspaces with their files and assets in OhMyFilm. Use OhMyGame if you need to run their original game preview.

## Local development and packaging

Use Node.js 22.19 or later and Bun 1.4.5 or later.

```sh
bun install --frozen-lockfile
bun run dev:desktop
```

On Windows, use [OhMyFilm.cmd](../OhMyFilm.cmd) to build and launch the workspace after installing project dependencies. The desktop workspace opens locally and provider keys are configured when needed.

Use `bun run package:win:dir` to build an unpacked Windows x64 app or `bun run package:win` to build the installer. The package includes Electron, FFmpeg, Node/npm, and six verified image, video, audio, and 3D provider plugins. An independent update feed can be configured with `OHMYFILM_UPDATE_URL`.

The workbench implementation lives in `src/renderer/film-workspace.tsx`, `src/daemon/film-store.ts`, and `src/daemon/film-export.ts`. The [production Skill](../integrations/skills/ohmyfilm-production/SKILL.md) defines the screenplay-to-shot workflow.
