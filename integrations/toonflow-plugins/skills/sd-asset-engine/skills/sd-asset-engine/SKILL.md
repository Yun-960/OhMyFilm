---
name: sd-asset-engine
description: Extract recurring characters, props, and locations and track the approved references used by Film shots.
---

# sd-asset-engine

Use `get_film` to map recurring characters, props, costume and visual environments to scene and shot IDs. Separate existing references from needed assets. Write reference identifiers, visual locking criteria, asset variants, and approved workspace-relative paths. On request use `attach_film_asset` to attach an existing asset to the intended shot, or `generate_film_shot` with a configured image model when generation is specifically requested. Label generated candidates as unreviewed until a person approves the visual reference.

Use workspace-relative assets and existing project IDs. Confirm the intended model, inputs, and scope before a paid generation, external upload, or project change the person has not already authorized. When a tool is unavailable, report the missing operation and any editorial results you can complete.
