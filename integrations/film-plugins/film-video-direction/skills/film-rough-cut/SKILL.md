---
name: film-rough-cut
description: Plan and revise a rough cut from Film project takes or a footage log, including source trims, running time, transitions, and export readiness.
---

# Assemble the rough cut

Read the current storyboard and selected versions with `get_film`, or use the user's footage log if there is no Film project. Establish the target runtime and which story beats must survive the cut. Keep source timecodes separate from the cut's cumulative timeline.

1. List each proposed edit in playback order, with shot ID, take, source in and out, playable duration and reason for cutting there. Express time in seconds unless the user supplies frame rate and asks for timecode. If clip timing is unknown, mark it for inspection and give a provisional estimate instead of inventing an offset.
2. Add the usable durations and compare to the target. Shorten repeated information before cutting the beat that establishes geography, emotion, or cause. Check that dialogue has room to land and that a cut preserves screen direction and prop states.
3. Listen for abrupt changes in ambience, uneven dialogue, and mismatched subtitles. Recommend sound bridges or alternate takes where warranted. Present any transition that needs an external editor as a handoff note.
4. When the user asks to apply the cut, reorder by re-saving the complete storyboard with stable shot IDs. Apply selected takes and verified source trims with `select_film_take` using the latest revision from the previous operation. Keep a usable alternative take available.

Review playback in the Film panel when available. If the user needs to play the cut themselves, identify what they should check and mark playback review as pending. Export on request with `export_film` once each shot has a selected video. Report the resulting project-relative file path, verified runtime when available, and any remaining delivery notes.
