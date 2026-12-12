---
name: film-canvas
description: Organize, edit, or generate media on an OhMyFilm Asset Canvas. Use for film reference boards, connected image and video nodes, reusable assets, and checking a saved board.
---

# Build the film reference board

Use the project directory and board the person requested. Find an existing board by reading `canvas/index.json`. If the request needs a board and there is no Canvas workspace yet, call `canvas_initialize`, then read `canvas/AGENTS.md` and the schemas it points to. Use the host's canvas file contract and ordinary workspace file tools. Read existing nodes and assets before editing them, and leave unrelated boards and editor state untouched.

- For film reference work, keep one stable source image per character look, location, or prop. Use existing asset IDs and the actual source node when building a related shot, angle, or motion draft. Use file paths from the project and provider option values from `inspect_media_models`.
- Build reading order with short labels, grouped nodes, and space for outputs. Change the layout of a whole board only when requested. Saved Film shot IDs help locate the corresponding plan or approved take without matching on titles alone.
- Preserve the order of image references used by a prompt. Lead with the opening frame when using first/last-frame mode. Use project asset references across boards because node IDs are board-local.
- Run `canvas_check` after writes. Check the changed nodes, references, and any asset paths. See [production boards](references/production-boards.md) when translating a scene or storyboard into a canvas.
- For requested media, call `generate_canvas_media` with the real board and node IDs, in batches of at most eight nodes. Reuse existing output for the same settings. Only request another generation when a new variation is wanted. Treat returned job status, generated media, and an approved take as distinct outcomes.
