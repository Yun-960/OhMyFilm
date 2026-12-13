---
name: film-ffmpeg-media
description: Edit project videos locally using built-in tools for time trims, frame crops, clip joins, resizing, masking, and frame sequences.
---

# Process project media locally

Identify the project and use real workspace-relative inputs. For a generated video, use `inspect_film_video` with its path or Canvas asset ID. Use `trim_film_video` for a time range and `crop_film_video` for a rectangle in the displayed pixel frame. Use `join_film_clips` for a sequence, `resize_film_video` for a new output size, and `mask_film_video_regions` for explicitly marked areas. Use these OhMyFilm tools for the corresponding edits.

Use `video_frame_strip` to extract frames from a bounded interval, `video_compose_frames` to compose an ordered sequence into an MP4 or looping GIF, and `extract_gif_frames` or `compose_gif` for GIF work. For an individual image use `crop_image` or `image_grid_split`. For a cut of selected Film videos, verify the intended shot order and trims before `export_film`.

Each operation produces a separate file or frame archive in the project. Return the actual path, interval, frame rate or duration as relevant, and any transform that affects deliverables. Sample playback or inspect the resulting frames before making a quality claim.
