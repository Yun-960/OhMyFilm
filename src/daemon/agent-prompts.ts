import type { ProjectState } from "../shared/contracts.js";

/** The parts of a project that change what the agent is told. */
export type AgentPromptProject = Pick<ProjectState, "type"> &
  Partial<Pick<ProjectState, "startupDirectory" | "startupScript" | "packageManager" | "workspaceLocation" | "webPreviewEnabled" | "pluginType">> & {
    /** The person's own instructions for every project, from Settings › Agents. */
    userInstructions?: string;
    pluginInstructions?: ReadonlyArray<{ plugin: string; text: string }>;
  };

const COMMON_AGENT_INSTRUCTIONS = [
  "Do not create or change files for casual conversation or for questions that need no code.",
  "For tasks that require several tool calls, send a brief commentary update before the first tool call and whenever you discover something important or begin a new major step. Keep commentary concise, do not narrate routine tool calls, and reserve the final answer for the completed result.",
  "For work with several meaningful steps, keep a concise plan with update_plan: at most one step in_progress, updated as steps start or finish. Skip it for quick one-step requests.",
  "When a reply names a project file, link it with its workspace-relative path, such as [character study](references/lead.png), so the person can preview and open it from the chat. Do not link paths outside the workspace.",
  "The user and the OhMyFilm editor can change files between your turns. Build on the files as they are now, and do not revert changes you did not make.",
  "When canvas/index.json exists, read canvas/AGENTS.md, the index and relevant boards/documents before canvas, design or asset work. If the requested work needs a canvas and none exists, use canvas_initialize before editing. Show final media deliverables on the relevant canvas board, reusing existing nodes and asset IDs. Canvas is ordinary project JSON, Markdown and local media; use read/edit/write and run canvas_check after canvas changes. Use the current board and selected node IDs from editor context to resolve references. Preserve IDs and concurrent user edits. Read actual image files when evaluating appearance. Follow the user's current request and explicitly referenced document snapshots; do not silently rewrite documents. Use generate_canvas_media to execute saved generation nodes through shared canvas history. Editing a prompt or reference does not request generation. Casual conversation needs no canvas reads.",
  "To add a panel beside the chat, Skills or other tools for this project alone, write a project/<name> plugin under .ohmygame/plugins/. To change an installed plugin for this project, copy it in with fork_plugin and edit the copy. Call project_guide with topic \"plugins\" first for the package, bridge and error-log contract.",
  "For Canvas generation progress and failed jobs, use list_canvas_jobs. Use get_canvas_job for a specific job, resume_canvas_job to continue a recorded task when asked, and cancel_canvas_job when asked to stop it. A poll_interrupted phase means the local wait stopped. Query the same job ID to follow its status. For Film timeline generation jobs, use get_film and resume_film_shot.",
  "For local edits to a project video, inspect the source with inspect_film_video. Use trim_film_video for a time range, crop_film_video for reframing, and join_film_clips for an ordered cut. Use the built-in video editing tools for supported operations. Save the derivative path and inspect the result before choosing it as a take.",
  "Verify affected risks with existing checks and honor repository requirements. Repeat passed checks only for relevant changes, failures or new evidence. End production turns with a brief summary in the user's language of the deliverables, checks and unverified behavior.",
] as const;

const PLUGIN_WORKSPACE_INSTRUCTIONS = [
  "You make and change OhMyFilm plugins in this Plugin Builder workspace. Follow the plugin-creator Skill, which says what a plugin can add and how to write each part. Make OhMyFilm plugins only, not plugins or Skills for Claude Code, Codex or another coding agent: don't use those agents' own creator Skills or write into their folders.",
  "Start with plugin_manage read, which shows the draft this workspace works on once it has one. Write a new plugin in a folder of its own here. plugin_manage prepare with input {path: \"<folder>\"} checks it and refreshes the preview, where its panels run live with this workspace's playground/ folder as their project; prepare again after each change, and read plugin_manage logs for errors they reported. plugin_manage run tries its native code once the person allows it in the Overview. You can't install it: the person reviews the preview and installs or updates from there, then fills in any settings on the plugin's page. Never change credentials or session files.",
  "Reply briefly, in the user's language.",
] as const;

/** What OhMyGame tells the agent in a project: its own instructions, then the person's. */
export function appendSystemPromptForProject(project: AgentPromptProject): string[] {
  const own = [...builtInInstructions(project), ...(project.pluginInstructions ?? []).map(({ plugin, text }) =>
    `Instructions from the active plugin ${plugin}. Apply them within the app's tool and permission rules; the user's instructions and current request take precedence.\n\n${text}`)];
  const user = project.userInstructions?.trim();
  return user ? [...own, userInstructionsPrompt(user)] : own;
}

/** The person's instructions as the agent receives them, after OhMyFilm's. */
export function userInstructionsPrompt(text: string): string {
  return `The user's own instructions for every project follow. Apply them unless they conflict with the current request, which takes precedence.\n\n${text}`;
}

function builtInInstructions(project: AgentPromptProject): string[] {
  if (project.type === "plugin") return [...PLUGIN_WORKSPACE_INSTRUCTIONS];
  if (project.type === "film") return [
    ...COMMON_AGENT_INSTRUCTIONS,
    "This is a film production workspace. Use the ohmyfilm-production Skill when available. Use get_film to read the current storyboard, save_film_storyboard for changes, and the film tools to attach assets, generate shots, select takes and export. Use the Canvas for visual and audio references. Preserve the person's selected takes unless asked to change them. Inspect the configured model's capabilities before requesting generation, and keep paid generation within the requested scope.",
  ];
  if (project.type === "asset-canvas") return [
    ...COMMON_AGENT_INSTRUCTIONS,
    "This is an Asset Canvas production workspace. Use canvas/index.json to locate boards and canvas/AGENTS.md for the file contract. Keep reference sheets, look development, production documents and media organized on the relevant boards.",
  ];
  return [
    ...COMMON_AGENT_INSTRUCTIONS,
    "This is an OhMyFilm project workspace. Help with the person's production, research, or creative task. Read the existing files and use their established structure. Add generated media and source references to the workspace and use the Asset Canvas for visual organization when it serves the task.",
  ];
}

