---
name: film-image-generation
description: Generate film keyframes, reference images or viewpoint variations with OhMyFilm image models. Use for text-to-image and Asset Canvas image references.
---

# Generate production images

Use `inspect_media_models` for image dimensions, supported reference count, and model parameters. For a fresh image use `generate_image`, passing only supported options. For a frame tied to a Film shot use `generate_film_shot` with kind image, the shot ID and current revision.

For image editing, asset continuity, or multiple views, use a canvas generation node with the real ordered image references. Asset Canvas **Multi-angle reference** creates viewpoint drafts or generates one angle from the chosen existing asset version. Use `generate_canvas_media` for saved nodes when generation is requested. Keep approved outputs attached and use `attach_film_asset` when a newly approved frame should become a Film shot candidate.
