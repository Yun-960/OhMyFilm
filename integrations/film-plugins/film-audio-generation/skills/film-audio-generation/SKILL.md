---
name: film-audio-generation
description: Generate and review dialogue, ambience, effects, or music using OhMyFilm audio providers and attach audio takes to the correct film shot.
---

# Generate sound

Use `inspect_media_models` with the intended audio kind. For speech use exact spoken text, the intended language, and a supported voice when one is required. For music and effects describe the references to the scene, the desired lead-in and tail, and any need for a loop or instrumental output the selected model supports.

Use `generate_audio` for a reusable project asset or `generate_film_shot` for the current shot's audio candidate. A target duration still needs playback review. Check for intelligibility, timing, and audible seams before applying a take. Keep existing approved audio available for comparison.
