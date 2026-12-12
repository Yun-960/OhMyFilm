---
name: film-ffmpeg-media
description: Process film media locally with OhMyFilm's image, frame extraction and composition tools. Use for frame archives, timelines, GIFs and MP4 still sequences.
---

# Process project media locally

Identify the project and use real workspace-relative inputs. Use `video_frame_strip` to extract frames from a bounded interval, `video_compose_frames` to compose an ordered sequence into an MP4 or looping GIF, and `extract_gif_frames` or `compose_gif` for GIF work. For an individual image use `crop_image` or `image_grid_split`. For a cut of selected Film videos, verify the intended shot order and trims before `export_film`.

Each operation produces a separate file or frame archive in the project. Return the actual path, interval, frame rate or duration as relevant, and any transform that affects deliverables. Sample playback or inspect the resulting frames before making a quality claim.
