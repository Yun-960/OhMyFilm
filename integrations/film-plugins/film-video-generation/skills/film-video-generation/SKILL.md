---
name: film-video-generation
description: Submit and review video generation for an OhMyFilm shot. Use for ordered reference images, first and last frames, sound settings, and recorded task recovery.
---

# Generate film video

Read `get_film` and use `inspect_media_models` for a provider's reference modes, limits, supported duration and dimensions, and audio option. Confirm the requested shot and the generation scope. Use `generate_film_shot` with the latest revision, the specific shot ID, and ordered image candidate IDs. In first/last-frame mode the opening frame comes first.

State motion, camera behavior and the desired ending. Keep the approved take while reviewing variants. Use `resume_film_shot` for an interrupted video with a recorded task. When a result is ready, attach or select it only within the requested shot and retain the actual output path.
