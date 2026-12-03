---
name: film-storyboard
description: Break a screenplay or treatment into storyboard panels and a shot list with coverage, continuity, time estimates, and editable Film panel handoff.
---

# Plan the storyboard

Read the source script and any existing Film plan. Preserve the story's scene divisions and the user's locked decisions. Name the reveal, decision, or visual information each shot must deliver before choosing framing.

- Make a short shot table in edit order. Include the scene and shot ID, beat, framing or point of view, screen action, estimated seconds, required audio, and a cut or continuity note. Mark optional coverage separately so it does not count toward the planned runtime.
- Establish the geography when it matters, then use closer coverage or a reaction when it changes what the viewer learns. Match eyelines, screen direction, wardrobe and prop states across cuts. Flag any crossing of the action axis that needs a neutral shot or a visible reorientation.
- Record where a reference can be reused. Specify the role of each reference, such as cast identity, lighting, composition, or location. Split a beat when action, blocking or time makes a single shot impractical. Add the required shot durations and flag any mismatch with the target runtime.
- If the user asks for a visual prompt, describe an observable frame, with foreground/background placement and the matching pose or prop state. Present panel prompts before generating images unless generation is already requested.

To apply the plan, use `get_film` and pass the complete scene and shot lists to `save_film_storyboard`. Carry through unaffected scenes and shots when saving part of the plan. Keep the IDs of shots already in the project so their takes and trims stay linked. Give new scenes and shots unique, stable IDs. Store description and blocking in the scene summary or shot prompt. Set playable shots to 1–30 seconds each, with a separate estimate if required coverage exceeds that limit. Re-read and reconcile if someone edited the project in the meantime.
