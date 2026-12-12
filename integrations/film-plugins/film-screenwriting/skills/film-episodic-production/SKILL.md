---
name: film-episodic-production
description: Plan or continue a multi-episode film or short drama with Toonflow's v1.1.8 method. Use for adaptation maps, shared character and location assets, episode scripts, per-episode storyboards, and delivery status.
---

# Produce a series episode by episode

Find the confirmed source, shared series plan and asset records, and the target episode. Use [episode production](references/episode-production.md) to determine the next outcome. Keep one shared series source and asset inventory. Use Film projects and their own storyboard, take history, and exports for the episodes they contain. A library file or root project can index the episodes when the work spans multiple projects.

- Convert new sources to chapter events, a series story spine, character arcs, episode turns, and an adaptation log. For an already approved script, keep its supplied source and begin at the stage requested.
- Build a shared inventory of character, location, and prop references. Keep the parent style and asset versions stable across episodes. Record a new asset only for a real physical or story variation. Choose narrative and visual methods independently using [genres and art direction](references/genres-and-art-direction.md).
- For the current episode, prepare the script, scene decisions, staging and reference needs, shot list, motion prompts, and take choices in that order as dependencies require. Map references to real assets and planned shots to the source episode and its scene IDs. Keep the episode's story turn and handoff visible in its rough cut.
- Use `get_film` and `save_film_storyboard` when writing to the active Film project. Reuse the review state and actual media already available. Apply an upstream change only to its affected episodes, scenes, or references and preserve their approved versions for comparison.

At delivery, identify the episode and the result actually verified. If the assignment spans several episodes, keep separate statuses for script, storyboard, asset needs, selected takes, and export for each episode.
