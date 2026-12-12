import type { PluginCategory } from "../shared/plugin-manifest.js";

interface SkillWorkflow {
  category: PluginCategory;
  description: string;
  instructions: string;
}

const screenwriting: SkillWorkflow = {
  category: "story",
  description: "Develop a short-drama script and carry it through a traceable Film storyboard, production plan, and review.",
  instructions: `Start with \`get_film\` to read the project script and current storyboard. Ask for the creative brief only where essentials are missing. Produce episode beats, scene objectives, character continuity, dialogue, and a shot plan. Use \`draft_film_storyboard\` only when the person requests a model-generated draft from the saved script; it makes three configured model calls. Preserve existing scene and shot IDs when the person asks to apply a proposed script or storyboard through \`save_film_storyboard\`.`,
};

const directing: SkillWorkflow = {
  category: "video",
  description: "Plan short-drama coverage, lock asset continuity, and develop shot prompts and previsualization in a Film project.",
  instructions: `Read the saved script, scene and shot IDs with \`get_film\`. Prepare recurring character/wardrobe/prop/location references, establish screen direction and eyelines, and turn these into shot-level framing, action, camera movement, duration, and prompt constraints. Flag missing references and continuity decisions. If requested, apply stage and camera tracks with \`save_film_previs\` for existing scene and shot IDs. Use \`save_film_storyboard\` for an explicitly requested storyboard change, preserving existing IDs and takes. When the person authorizes generation, use \`generate_film_shot\` with the configured model and approved reference candidate IDs.`,
};

const frameAnalysis: SkillWorkflow = {
  category: "video",
  description: "Break down reference footage by shot, inspect actual frames and timecodes, and produce an editable reshoot table.",
  instructions: `Read the Film project with \`get_film\`. For an existing shot with video, inspect representative stills and timecodes with \`sample_film_shot\` using an image-capable model. If the person asks to add a cut-detected breakdown, use \`analyze_film_video\` with the latest revision and a real workspace-relative video path; this appends an editable scene and detected shots. Report shot number, in/out time, duration, framing, visible movement, lighting, location, and useful reconstruction cues. Distinguish observations from inferences. Frame sampling does not transcribe speech or recover between-frame movement.`,
};

const shotReview: SkillWorkflow = {
  category: "video",
  description: "Review film takes against their shot brief, rank concrete rework items, and verify a replacement candidate.",
  instructions: `Use \`get_film\` to find the requested shot and selected take. Compare the shot prompt and supplied references against visible character, staging, continuity, composition, timing, and defects using \`sample_film_shot\` where there is a selected video. Record evidence with shot IDs and timecodes, impact, a keep/rework decision, and the smallest concrete repair. Keep the current take until the person requests a replacement or a selection change. Save an approved candidate via \`select_film_take\` using the latest revision.`,
};

const modelPrompt: SkillWorkflow = {
  category: "video",
  description: "Convert a shot brief and approved references into a model-ready video prompt and review its consistency.",
  instructions: `Use \`get_film\` to read the shot prompt, planned duration, and candidate IDs when working from the timeline. Translate each shot into subject and action, framing, camera movement, visual continuity, and sound intent. Specify opening and closing frames or reference images only when the chosen provider supports that mode. Keep model-specific constraints from the references separate from the creative brief. Deliver the reviewed prompt, mode, required inputs, and unresolved details. Use \`generate_film_shot\` only on an explicit request, with an available model and approved candidate IDs.`,
};

const assetContinuity: SkillWorkflow = {
  category: "art",
  description: "Extract recurring characters, props, and locations and track the approved references used by Film shots.",
  instructions: `Use \`get_film\` to map recurring characters, props, costume and visual environments to scene and shot IDs. Separate existing references from needed assets. Write reference identifiers, visual locking criteria, asset variants, and approved workspace-relative paths. On request use \`attach_film_asset\` to attach an existing asset to the intended shot, or \`generate_film_shot\` with a configured image model when generation is specifically requested. Label generated candidates as unreviewed until a person approves the visual reference.`,
};

const episodicProduction: SkillWorkflow = {
  category: "workflow",
  description: "Plan an episodic film production from script through shots, assets, generation inputs, and continuity review.",
  instructions: `Read the current Film with \`get_film\`. Preserve the script and existing scenes while defining the next requested episode, deliverables, and approval checkpoints. Produce episode beats, a scene and shot plan, recurring asset IDs, generation prompts, and an evidence-based review list. Use \`draft_film_storyboard\` for an explicitly requested model draft, \`save_film_storyboard\` to apply approved script or shot changes, and \`sample_film_shot\` to review existing selected clips. For generation, use \`generate_film_shot\` only for the approved shots, preserving selected takes while candidates are added.`,
};

const comicProduction: SkillWorkflow = {
  category: "story",
  description: "Develop a motion comic from script and asset references through storyboard, video prompts, sound design, and delivery.",
  instructions: `Use \`get_film\` to read the current script, scenes and shots. Develop story beats, characters, locations and prop references, then deliver a script and ordered storyboard with shot durations. Use \`draft_film_storyboard\` when the person requests a model-generated draft and \`save_film_storyboard\` when applying an approved change. Prepare per-shot visual prompts, dialogue or narration, sound cues, music and subtitles. Use \`generate_film_shot\` on the requested shots with an available model, preserving existing selections. Review the takes and use \`export_film\` only when the person requests delivery and the saved cut has a selected video for every shot.`,
};

const workflows: Record<string, SkillWorkflow> = {
  "muse-first-frame-lock-qa": {
    category: "video",
    description: "Review the opening frame against the approved reference and record a concrete pass, revise, or insufficient-evidence decision.",
    instructions: `Use \`get_film\` to find the shot and approved visual reference. If the selected take is a video, check the earliest timecode returned by \`sample_film_shot\` against the intended opening; identify when its earliest sample occurs after the actual first frame. Compare subject identity, costume and props, framing, eye lines, screen direction, exposure, and transitions against the requested lock. Give a pass, revise, or insufficient-evidence decision with exact visual evidence and a focused repair.`,
  },
  "drama-script-review": {
    category: "story",
    description: "Review a short-drama script against the supplied production and submission criteria, with evidence and actionable revisions.",
    instructions: `Use \`get_film\` to read the current script. Identify the target audience, jurisdiction, and release platform only when the person supplies them or when a policy conclusion depends on them. Apply the supplied rules and separate editorial concerns, production constraints, and rules requiring current authoritative verification. Quote or identify the scene/line, explain the issue, give severity and an edit, and mark uncertainties. Treat bundled checklists as review templates. Keep the script unchanged unless the person approves specific edits; use \`save_film_storyboard\` with the complete existing scenes and shots, IDs, and latest revision.`,
  },
  "minimax-h3-storyboard-template": directing,
  "video-analysis-frames": frameAnalysis,
  djzs: screenwriting,
  "h3-duanju-director": directing,
  "script-writing-studio": comicProduction,
  shotreviewworkflow: shotReview,
  "manju-laoli-skill": episodicProduction,
  "leos-six-department-directing-team-skill-v1": {
    category: "workflow",
    description: "Review a film through six directing, performance, staging, photography, prompt, and continuity perspectives.",
    instructions: `Use \`get_film\` to ground the session in the current script, storyboard, and selected takes. Present distinct notes for direction, performance, in-shot staging, photography, model prompt, and continuity. Tie each note to a scene, shot, take, or timecode and finish with minimal repairs and unresolved decisions. Use \`sample_film_shot\` for evidence from selected videos and \`save_film_previs\` or \`save_film_storyboard\` when the person asks you to apply approved changes.`,
  },
  "cinematic-director-zh": modelPrompt,
  "impact-frame-studio": {
    category: "video",
    description: "Plan impact-frame inserts against the source action and assemble approved stills into a reviewable clip.",
    instructions: `Read the target shot and selected take with \`get_film\`. Identify the buildup, contact frame, accent, and return to normal exposure with exact shot timecodes. When requested, use \`video_frame_strip\` for a short local sequence around the chosen action. Draft contrast, directional composition, and punctuation options. Use \`video_compose_frames\` to assemble approved workspace image paths in the intended order and \`attach_film_asset\` to attach the result as a candidate on request. The original scripts’ inversion and procedural radial effects have no built-in equivalent in this Skill.`,
  },
  "fuyaoai-vip": episodicProduction,
  "sd-storyboard-engine": directing,
  "sd-feed-engine": modelPrompt,
  "sd-script-engine": screenwriting,
  "sd-asset-engine": assetContinuity,
  "sd-qc-engine": shotReview,
  "h3-prompt-writing": modelPrompt,
  "short-drama-factory": screenwriting,
  v118workflow: episodicProduction,
  "minimax-h3-prompt-optimizer": modelPrompt,
  nggaigc: {
    category: "workflow",
    description: "Use the NGGAIGC workflow references to plan a Film pipeline with the configured OhMyFilm tools.",
    instructions: `Use \`get_film\` to identify the existing context. Translate a supplied workflow into explicit local inputs, asset paths, generation steps, and checkpoints. Map supported steps to current Film tools, preserving existing takes. Only use \`generate_film_shot\` with an available model after the person requests it. The original NGGAIGC published workflow service, credits, task history, and account actions require a separate integration; give the local production plan and label those unavailable service steps.`,
  },
  "koc-video": {
    category: "video",
    description: "Plan a creator-led product video with verified claims and a short, editable Film storyboard.",
    instructions: `Use \`get_film\` when a film is open. Confirm supplied product facts, audience, format, and the requested disclosure or call to action. Draft an original hook, point-of-view or demonstration shots, dialogue or voiceover, and image/video directions. Distinguish draft testimonial lines from verified statements about a real person. Use \`save_film_storyboard\` only to apply approved edits and \`generate_film_shot\` only for requested takes.`,
  },
  "shejian-food-aesthetic-film": {
    category: "video",
    description: "Direct an original food film with macro coverage, tactile sound, and an intentional shot progression.",
    instructions: `Use \`get_film\` to recover the project brief and existing shots. Turn the supplied dish or tradition into a shot plan covering ingredients, hands and tools, transformation through heat or texture, and a finished plate. Record authentic locations, season, light direction, motion, and practical sound. Provide original narration and a continuity-aware visual plan. Use \`save_film_storyboard\` after the person approves applying it. Generate any reference image, clip, or speech only on request using \`generate_film_shot\` with an available model.`,
  },
  "animal-pawnshop-marketing": {
    category: "story",
    description: "Outline a short anthropomorphic-animal marketing comic with a clear premise, storyboard, and original promotional claims.",
    instructions: `Use \`get_film\` to locate the setting, characters, and existing shot IDs. Plan a hook, a grounded transaction conflict, a clear resolution, and a requested call to action, with original animal-character and prop designs. Use supplied verified business facts and flag examples or pricing that need review. Produce a concise shot list and visual prompt set. Apply to the Film via \`save_film_storyboard\` only when asked.`,
  },
};

export function toonflowSkillWorkflow(name: string, title: string, upstreamDescription: string): SkillWorkflow {
  const specific = Object.hasOwn(workflows, name) ? workflows[name] : undefined;
  if (specific) return specific;
  const subject = `${title} ${upstreamDescription}`;
  if (/抽帧|拉片|镜头拆解|shot breakdown|frame analy/i.test(subject)) return frameAnalysis;
  if (/审片|返工|质检|shot review|continuity review/i.test(subject)) return shotReview;
  if (/提示词|prompt writ|prompt optim/i.test(title)) return modelPrompt;
  if (/资产管理|资产锁定|asset engine/i.test(subject)) return assetContinuity;
  if (/分镜|导演|预演|导演台|storyboard|director|previs/i.test(subject)) return directing;
  if (/剧本|编剧|改编|剧集|screenwrit|script writ|episode/i.test(subject)) return screenwriting;
  return {
    category: "video",
    description: `Apply the ${title} workflow to a Film project using the available OhMyFilm tools.`,
    instructions: `Use \`get_film\` when the work needs the current project or shot context. Identify the requested inputs and deliverable, then adapt the relevant editorial templates from the included references. Apply only the capabilities present in the active project. When a Toonflow-specific action has no OhMyFilm equivalent, give the usable editorial output and identify the unavailable operation.`,
  };
}
