---
name: film-3d-director
description: Plan or update OhMyFilm whitebox previsualization for a scene. Use for positioning actors and props, blocking screen direction, composing camera moves, and producing 3D reference frames for a Film shot.
---

# Direct a scene in 3D

Read `get_film` for the real scene and shot IDs, scene stage, shot tracks, and revision. Carry forward existing blocking and approved camera choices. If the needed scene or shot does not exist and the user asks to create it, first add it through `save_film_storyboard`. The **3D Previsualization** board can also create a first scene and shot.

1. Read the scene's production intent. Choose a small number of standing figures, blocks, spheres, or approved project GLBs. Place them to establish foreground, background, eyelines and where the line of action runs. In the stage, `y` is vertical and `x` and `z` are floor coordinates. Rotate figures to indicate their facing. Preserve approved prop identities by keeping their IDs.
2. Plan camera position, aim point and focal length for each affected shot. Use one pose for a fixed composition and multiple poses for a move. Set relative key times from `0` to `1`, where `1` is the end of the shot. For matching shots, check screen direction and eyelines from their proposed camera views. Treat a stage built from a new script as an editable draft.
3. Use the native `save_film_previs` tool when the person asks to apply a proposal. Submit the scene and affected tracks together with the latest revision. Read the saved result to confirm which stage and track were changed. If the tool is unavailable, give concrete numbered placements and camera settings for the board. See [stage fields and reference handoff](references/stage-and-camera.md) for the native format.
4. Preview the camera tracks in the **3D Previsualization** board. Use its capture control to save the displayed frame as a shot image candidate. Select that image in the reference list when a video generation should use it. Existing edited shots, takes, and reference choices should stay associated with their IDs.
