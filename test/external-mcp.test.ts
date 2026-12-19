import { defineTool } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Type } from "typebox";
import { afterEach, expect, it, vi } from "vitest";
import { createApp } from "../src/daemon/app.js";
import { ExternalMcpService } from "../src/daemon/external-mcp.js";
import { ffmpegExecutable } from "../src/daemon/media-tools.js";
import type { ProjectState } from "../src/shared/contracts.js";
import type { FilmDocument } from "../src/shared/film.js";
import type {
  ExternalMcpCatalog,
  ExternalMcpEndpoint,
} from "../src/shared/external-mcp.js";

const cleanup: Array<() => unknown | Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function temporaryDirectory() {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "ohmygame-external-mcp-"),
  );
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function project(
  id: string,
  workspacePath: string,
  type: ProjectState["type"] = "web-game",
): ProjectState {
  return {
    id,
    name: id,
    type,
    updatedAt: "",
    workspacePath,
    preview: { status: "stopped" },
  };
}

async function fixture() {
  const root = await temporaryDirectory();
  const game = path.join(root, "game");
  const story = path.join(root, "story");
  await mkdir(path.join(game, "src"), { recursive: true });
  await mkdir(story);
  const projects = [
    project("game", game),
    project("story", story, "asset-canvas"),
  ];
  const released: string[] = [];
  const signals: AbortSignal[] = [];
  let finish: (() => void) | undefined;
  const tools = (current: ProjectState) => [
    defineTool({
      name: "generate_image",
      label: "Generate Image",
      description: "Generate an image",
      parameters: Type.Object({ prompt: Type.String() }),
      execute: async (_id, input, signal) => {
        signals.push(signal!);
        await new Promise<void>((resolve, reject) => {
          finish = resolve;
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
        return {
          content: [
            { type: "text", text: `image of ${input.prompt} in ${current.id}` },
          ],
          details: {},
        };
      },
    }),
    defineTool({
      name: "canvas_check",
      label: "Check Canvas",
      description: "Check the canvas",
      parameters: Type.Object({}),
      execute: async () => ({
        content: [{ type: "text", text: `canvas of ${current.id}` }],
        details: {},
      }),
    }),
    defineTool({
      name: "questionnaire",
      label: "Ask",
      description: "Ask the user",
      parameters: Type.Object({}),
      execute: async () => ({ content: [], details: {} }),
    }),
    ...(current.type === "asset-canvas"
      ? [
          defineTool({
            name: "get_film",
            label: "Get Film",
            description: "Get the film",
            parameters: Type.Object({}),
            execute: async () => ({
              content: [{ type: "text", text: "story ok" }],
              details: {},
            }),
          }),
          defineTool({
            name: "draft_film_storyboard",
            label: "Draft film storyboard",
            description: "Draft a storyboard",
            parameters: Type.Object({ revision: Type.Integer() }),
            execute: async (_id, input) => ({
              content: [{ type: "text", text: `draft for ${current.id} at ${input.revision}` }],
              details: {},
            }),
          }),
          defineTool({
            name: "sample_film_shot",
            label: "Sample a film shot",
            description: "Get reference frames",
            parameters: Type.Object({ shotId: Type.String() }),
            execute: async () => ({
              content: [{ type: "image", mimeType: "image/jpeg", data: "/9j/" }],
              details: {},
            }),
          }),
        ]
      : []),
  ];
  const service = new ExternalMcpService({
    dataDirectory: root,
    projects: () => projects,
    tools: (current) => tools(current),
    catalog: () => tools(projects[1]!),
    pluginTools: async (current) =>
      current.id === "game"
        ? [
            defineTool({
              name: "acme__tiles__where",
              label: "Tiles: where",
              description: "Say which project the plugin runs in",
              parameters: Type.Object({ detail: Type.Optional(Type.String()) }),
              execute: async () => ({
                content: [{ type: "text", text: `tiles in ${current.id}` }],
                details: {},
              }),
            }),
          ]
        : [],
    release: (projectId, sessionId) => {
      released.push(`${projectId}:${sessionId}`);
    },
    waitMs: 20,
  });
  cleanup.push(() => service.close());
  await service.load();
  await service.listening("http://127.0.0.1:1/external-mcp");
  await service.setEnabled(true);
  const endpoint = JSON.parse(
    await readFile(path.join(root, "external-mcp", "endpoint.json"), "utf8"),
  ) as ExternalMcpEndpoint;
  const authorization = `Bearer ${endpoint.token}`;
  let id = 0;
  const rpc = async (
    session: string | undefined,
    method: string,
    params: Record<string, unknown> = {},
    roots?: string[],
  ) =>
    service.handle({
      authorization,
      sessionId: session,
      roots: roots ? JSON.stringify(roots) : undefined,
      body: { jsonrpc: "2.0", id: ++id, method, params },
    });
  const open = async (roots?: string[]) => {
    const answer = await rpc(
      undefined,
      "initialize",
      { protocolVersion: "2025-06-18" },
      roots,
    );
    return answer.headers!["mcp-session-id"]!;
  };
  const call = async (
    session: string,
    name: string,
    args: Record<string, unknown> = {},
    roots?: string[],
  ) => {
    const answer = await rpc(
      session,
      "tools/call",
      { name, arguments: args },
      roots,
    );
    const result = (
      answer.body as {
        result: { content: Array<{ text: string }>; isError?: boolean };
      }
    ).result;
    return {
      text: result.content.map((item) => item.text).join("\n"),
      isError: result.isError === true,
    };
  };
  return {
    root,
    game,
    story,
    service,
    endpoint,
    authorization,
    rpc,
    open,
    call,
    released,
    signals,
    finish: () => finish?.(),
  };
}

it("publishes a token only while enabled and revokes it when turned off", async () => {
  const { root, service, endpoint, authorization, open, rpc } = await fixture();
  const file = path.join(root, "external-mcp", "endpoint.json");
  expect(endpoint).toMatchObject({
    version: 1,
    url: "http://127.0.0.1:1/external-mcp",
    contractVersion: 1,
  });
  if (process.platform !== "win32")
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  const catalog = JSON.parse(
    await readFile(path.join(root, "external-mcp", "tools.json"), "utf8"),
  ) as ExternalMcpCatalog;
  expect(catalog).toMatchObject({
    version: 1,
    contractVersion: 1,
    instructions: expect.stringContaining("wait_job"),
  });
  expect(catalog.tools.map((tool) => tool.name)).toContain("generate_image");
  expect(
    await service.handle({
      authorization: "Bearer wrong",
      sessionId: undefined,
      roots: undefined,
      body: {},
    }),
  ).toMatchObject({ status: 401 });
  const session = await open();
  expect((await rpc(session, "ping")).status).toBe(200);

  await service.setEnabled(false);
  await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
  expect(
    await service.handle({
      authorization,
      sessionId: session,
      roots: undefined,
      body: { jsonrpc: "2.0", id: 1, method: "ping" },
    }),
  ).toMatchObject({ status: 401 });

  await service.setEnabled(true);
  const renewed = JSON.parse(
    await readFile(file, "utf8"),
  ) as ExternalMcpEndpoint;
  expect(renewed.token).not.toBe(endpoint.token);
  expect(
    JSON.parse(
      await readFile(path.join(root, "external-mcp", "settings.json"), "utf8"),
    ),
  ).toEqual({ version: 1, enabled: true });
});

it("requires an initialized session", async () => {
  const { service, authorization, rpc, open } = await fixture();
  expect(await rpc(undefined, "tools/list")).toMatchObject({ status: 400 });
  expect(await rpc("unknown", "tools/list")).toMatchObject({ status: 404 });
  const session = await open();
  const notified = await service.handle({
    authorization,
    sessionId: session,
    roots: undefined,
    body: { jsonrpc: "2.0", method: "notifications/initialized" },
  });
  expect(notified.status).toBe(202);
  expect(notified.body).toBeUndefined();
});

it("lists the public tools only, the same before a project is chosen", async () => {
  const { open, rpc } = await fixture();
  const session = await open();
  const answer = await rpc(session, "tools/list");
  const tools = (
    answer.body as {
      result: { tools: Array<{ name: string; _meta?: unknown }> };
    }
  ).result.tools;
  expect(tools.map((tool) => tool.name)).toEqual([
    "list_projects",
    "open_project",
    "get_project",
    "get_job",
    "wait_job",
    "cancel_job",
    "generate_image",
    "canvas_check",
    "get_film",
    "draft_film_storyboard",
    "sample_film_shot",
  ]);
  expect(tools.some((tool) => tool._meta)).toBe(false);
});

it("exposes film drafts and sampled images to the selected external project", async () => {
  const { game, story, open, call, rpc } = await fixture();
  const otherProject = await open([game]);
  expect(await call(otherProject, "draft_film_storyboard", { revision: 4 })).toMatchObject({ isError: true });
  const session = await open([story]);
  expect(await call(session, "draft_film_storyboard", { revision: 4 })).toEqual({ text: "draft for story at 4", isError: false });
  const sampled = await rpc(session, "tools/call", { name: "sample_film_shot", arguments: { shotId: "shot-one" } });
  expect(sampled.body).toMatchObject({ result: { content: [{ type: "image", mimeType: "image/jpeg", data: "/9j/" }] } });
});

it("binds the project containing the client's folder, until one is opened explicitly", async () => {
  const { game, story, open, call } = await fixture();
  const unbound = await open();
  expect(await call(unbound, "canvas_check")).toMatchObject({
    isError: true,
    text: expect.stringContaining("list_projects"),
  });

  const session = await open([path.join(game, "src")]);
  expect(await call(session, "canvas_check")).toEqual({
    isError: false,
    text: "canvas of game",
  });
  expect(JSON.parse((await call(session, "get_project")).text)).toMatchObject({
    id: "game",
    type: "web-game",
  });

  expect(
    JSON.parse((await call(session, "open_project", { project: story })).text),
  ).toMatchObject({ id: "story" });
  expect(await call(session, "canvas_check", {}, [`file://${game}`])).toEqual({
    isError: false,
    text: "canvas of story",
  });
  const listed = JSON.parse((await call(session, "list_projects")).text) as {
    projects: Array<{ id: string; current: boolean }>;
  };
  expect(listed.projects.find((item) => item.current)?.id).toBe("story");
});

it("refuses tools outside the public list and those the project does not have", async () => {
  const { game, open, call } = await fixture();
  const session = await open([game]);
  expect(await call(session, "questionnaire")).toMatchObject({
    isError: true,
    text: "Tool questionnaire is not available",
  });
  expect(await call(session, "get_film")).toMatchObject({
    isError: true,
    text: "Tool get_film is not available for project game (web-game).",
  });
  expect(
    await call(session, "open_project", { project: "missing" }),
  ).toMatchObject({ isError: true });
});

it("remembers which clients connected and how many tools they called", async () => {
  const { game, rpc, call, service, authorization } = await fixture();
  const answer = await rpc(undefined, "initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code", version: "2.1.0" } }, [game]);
  const session = answer.headers!["mcp-session-id"]!;
  await call(session, "canvas_check");
  await call(session, "canvas_check");
  await rpc(undefined, "initialize", { protocolVersion: "2025-06-18" });
  expect(service.recentClients()).toEqual([
    { name: "claude-code", lastUsedAt: expect.any(String), calls: 2, active: true },
  ]);
  await service.end(authorization, session);
  expect(service.recentClients()).toMatchObject([{ name: "claude-code", calls: 2, active: false }]);
});

it("keeps slow jobs available to reconnected clients in the same project", async () => {
  const { game, story, open, call, signals, finish } = await fixture();
  const session = await open([game]);
  const started = await call(session, "generate_image", { prompt: "a fox" });
  expect(started.isError).toBe(false);
  const jobId = started.text.match(/job ([0-9a-f-]+)/)?.[1];
  expect(jobId).toBeTruthy();
  expect((await call(session, "get_job", { jobId })).text).toContain(
    "still running",
  );

  const otherProject = await open([story]);
  expect(await call(otherProject, "get_job", { jobId })).toMatchObject({ isError: true });
  expect(await call(otherProject, "cancel_job", { jobId })).toMatchObject({ isError: true });
  expect(signals[0]!.aborted).toBe(false);

  // A reconnected client that uses the same project can still collect the result.
  const later = await open([game]);
  finish();
  expect(await call(later, "wait_job", { jobId, timeoutSeconds: 1 })).toEqual({
    isError: false,
    text: "image of a fox in game",
  });
  expect(signals[0]!.aborted).toBe(false);
  expect(await call(later, "get_job", { jobId: "missing" })).toMatchObject({
    isError: true,
  });
});

it("cancels a job", async () => {
  const { game, open, call, signals } = await fixture();
  const session = await open([game]);
  const jobId = (
    await call(session, "generate_image", { prompt: "a fox" })
  ).text.match(/job ([0-9a-f-]+)/)?.[1];
  expect(await call(session, "cancel_job", { jobId })).toMatchObject({
    isError: true,
    text: `Job ${jobId} was cancelled`,
  });
  expect(signals[0]!.aborted).toBe(true);
});

it("releases a session's project resources when it ends or changes project", async () => {
  const { game, story, service, authorization, open, call, released } =
    await fixture();
  const session = await open([game]);
  await call(session, "open_project", { project: story });
  expect(released).toEqual([`game:${session}`]);
  expect(await service.end(authorization, session)).toBe(204);
  expect(released).toEqual([`game:${session}`, `story:${session}`]);
  expect(await service.end(authorization, session)).toBe(404);
});

/** Removal refuses a folder, as it refuses a file another program holds on Windows. */
async function holdEndpointFile(root: string) {
  const file = path.join(root, "external-mcp", "endpoint.json");
  await rm(file);
  await mkdir(file);
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  // Undone before the fixture closes the service, which then has nothing to warn of.
  cleanup.push(async () => {
    await rm(file, { recursive: true });
    warned.mockRestore();
  });
  return warned;
}

it("ends every session when turned off, even if the endpoint file cannot be removed", async () => {
  const { root, game, service, authorization, open, released } = await fixture();
  const session = await open([game]);
  const warned = await holdEndpointFile(root);
  await service.setEnabled(false);
  expect(released).toEqual([`game:${session}`]);
  expect(
    await service.handle({
      authorization,
      sessionId: session,
      roots: undefined,
      body: { jsonrpc: "2.0", id: 1, method: "ping" },
    }),
  ).toMatchObject({ status: 401 });
  expect(warned).toHaveBeenCalledOnce();
});

it("stops running jobs when closing, even if the endpoint file cannot be removed", async () => {
  const { root, game, service, open, call, signals } = await fixture();
  await call(await open([game]), "generate_image", { prompt: "a fox" });
  const warned = await holdEndpointFile(root);
  await service.close();
  expect(signals[0]!.aborted).toBe(true);
  expect(warned).toHaveBeenCalledOnce();
});

it("serves the public contract from the daemon without the app token", async () => {
  const dataDirectory = await temporaryDirectory();
  const app = createApp({
    dataDirectory,
    piAgentDirectory: path.join(dataDirectory, "pi-agent"),
    accessToken: "app-token",
  });
  cleanup.push(() => app.close());
  await app.listen({ host: "127.0.0.1", port: 0 });
  const settings = await app.inject({
    method: "PUT",
    url: "/settings/external-agents",
    headers: { authorization: "Bearer app-token" },
    payload: { enabled: true },
  });
  expect(settings.json()).toMatchObject({ enabled: true });
  const endpoint = JSON.parse(
    await readFile(
      path.join(dataDirectory, "external-mcp", "endpoint.json"),
      "utf8",
    ),
  ) as ExternalMcpEndpoint;
  expect(endpoint.url).toBe(
    `http://127.0.0.1:${(app.server.address() as { port: number }).port}/external-mcp`,
  );

  const post = (
    payload: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) =>
    app.inject({
      method: "POST",
      url: "/external-mcp",
      headers: { authorization: `Bearer ${endpoint.token}`, ...headers },
      payload,
    });
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/external-mcp",
        headers: { authorization: "Bearer app-token" },
        payload: {},
      })
    ).statusCode,
  ).toBe(401);
  const initialized = await post({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18" },
  });
  expect(initialized.json()).toMatchObject({
    result: { serverInfo: { name: "ohmyfilm-studio", version: "1" } },
  });
  const session = initialized.headers["mcp-session-id"] as string;
  const listed = await post(
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { "mcp-session-id": session },
  );
  const names = (
    listed.json() as { result: { tools: Array<{ name: string }> } }
  ).result.tools.map((tool) => tool.name);
  // Additive tools are compatible; retain every existing tool, see docs/external-agents.md.
  expect(names).toEqual([
    "list_projects",
    "open_project",
    "get_project",
    "get_job",
    "wait_job",
    "cancel_job",
    "web_fetch",
    "inspect_film_video",
    "trim_film_video",
    "crop_film_video",
    "reframe_film_video",
    "track_film_subject",
    "join_film_clips",
    "mix_film_audio",
    "mask_film_video_regions",
    "resize_film_video",
    "review_film_video",
    "project_guide",
    "panel_screenshot",
    "asset_search",
    "fork_plugin",
    "inspect_media_models",
    "generate_image",
    "list_background_removal_models",
    "remove_image_background",
    "generate_3d_asset",
    "animate_3d_asset",
    "generate_video",
    "video_frame_strip",
    "video_compose_frames",
    "generate_audio",
    "canvas_check",
    "canvas_initialize",
    "list_canvas_jobs",
    "get_canvas_job",
    "resume_canvas_job",
    "cancel_canvas_job",
    "generate_canvas_media",
    "get_canvas_workspace",
    "get_canvas_board",
    "save_canvas_board",
    "patch_canvas_board",
    "layout_canvas_board",
    "manage_canvas_boards",
    "get_canvas_document",
    "create_canvas_document",
    "save_canvas_document",
    "set_canvas_main_document",
    "get_canvas_table",
    "create_canvas_table",
    "save_canvas_table",
    "generate_canvas_text",
    "register_canvas_asset",
    "insert_canvas_image",
    "regenerate_canvas_from",
    "list_project_media",
    "inspect_project_media",
    "import_project_media",
    "rename_project_media",
    "delete_project_media",
    "query_media_references",
    "list_unused_media",
    "find_duplicate_media",
    "batch_manage_media",
    "replace_media_references",
    "list_project_files",
    "read_project_file",
    "write_project_file",
    "patch_project_file",
    "search_project_files",
    "create_project_entry",
    "rename_project_entry",
    "delete_project_entry",
    "get_project_git_changes",
    "get_project_git_file",
    "get_film",
    "analyze_film_video",
    "sample_film_shot",
    "draft_film_storyboard",
    "save_film_storyboard",
    "update_film_shot",
    "set_film_audio_tracks",
    "save_film_previs",
    "set_shot_object_overrides",
    "attach_film_asset",
    "generate_film_shot",
    "resume_film_shot",
    "select_film_take",
    "delete_film_candidate",
    "export_film",
    "export_film_subtitles",
    "edit_stage_objects",
    "set_shot_object_tracks",
    "inspect_stage_spatial",
    "inspect_stage_model",
    "inspect_stage_model_topology",
    "split_stage_model",
    "get_editor_state",
    "switch_panel",
    "select_editor_items",
    "focus_editor_item",
    "capture_editor_panel",
    "control_playback",
    "restore_editor_window",
    "minimize_editor_window",
    "reload_canvas_board",
    "create_project_checkpoint",
    "list_project_checkpoints",
    "preview_restore_checkpoint",
    "restore_project_checkpoint",
  ]);

  const created = await app.inject({
    method: "POST",
    url: "/projects",
    headers: { authorization: "Bearer app-token" },
    payload: { name: "Canvas job history", type: "asset-canvas" },
  });
  expect(created.statusCode).toBe(201);
  const { id: projectId, workspacePath } = created.json<ProjectState>();
  const call = async (id: number, name: string, args: Record<string, unknown> = {}) => (await post(
    { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } },
    { "mcp-session-id": session },
  )).json<{ result: { isError?: boolean; content: Array<{ text: string }> } }>().result;

  expect(await call(3, "list_canvas_jobs")).toMatchObject({ isError: true });
  expect(await call(4, "open_project", { project: projectId })).not.toMatchObject({ isError: true });
  const history = await call(5, "list_canvas_jobs");
  expect(history).not.toMatchObject({ isError: true });
  expect(JSON.parse(history.content[0]!.text)).toMatchObject({ jobs: [] });
  for (const [index, name] of ["get_canvas_job", "resume_canvas_job", "cancel_canvas_job"].entries()) {
    expect(await call(6 + index, name, { jobId: "missing-canvas-job" })).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining("Generation job not found") }],
    });
  }

  const fixtureVideo = "mcp-edit-fixture.mp4";
  await promisify(execFile)(ffmpegExecutable(), [
    "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=64x48:d=1:r=30",
    "-f", "lavfi", "-i", "sine=frequency=700:duration=1", "-c:v", "libx264", "-c:a", "aac", "-shortest",
    path.join(workspacePath, fixtureVideo),
  ]);
  const videoDetails = async (id: number, name: string, args: Record<string, unknown>) => {
    const response = await call(id, name, args);
    expect(response.isError, response.content[0]?.text).not.toBe(true);
    return JSON.parse(response.content[0]!.text) as { path: string; durationSeconds: number; width: number; height: number; hasAudio: boolean };
  };
  const inspected = await videoDetails(9, "inspect_film_video", { path: fixtureVideo });
  expect(inspected).toMatchObject({ path: fixtureVideo, width: 64, height: 48, hasAudio: true });
  const trimmed = await videoDetails(10, "trim_film_video", { path: fixtureVideo, startSeconds: 0.2, endSeconds: 0.7 });
  expect(trimmed.path).not.toBe(fixtureVideo);
  expect(trimmed.durationSeconds).toBeCloseTo(0.5, 1);
  expect(trimmed.hasAudio).toBe(true);
  const cropped = await videoDetails(11, "crop_film_video", { path: trimmed.path, x: 8, y: 4, width: 48, height: 32 });
  expect(cropped).toMatchObject({ width: 48, height: 32, hasAudio: true });
  expect((await stat(path.resolve(workspacePath, cropped.path))).size).toBeGreaterThan(0);

  const structured = async (id: number, name: string, args?: Record<string, unknown>) => {
    const response = await call(id, name, args);
    expect(response.isError, response.content[0]?.text).not.toBe(true);
    return JSON.parse(response.content[0]!.text);
  };
  expect(await structured(20, "get_canvas_workspace")).toMatchObject({ initialized: false });
  expect(await call(29, "canvas_initialize")).not.toMatchObject({ isError: true });
  expect(await structured(30, "get_canvas_workspace")).toMatchObject({ initialized: true });
  const newDocument = await structured(21, "create_canvas_document", { title: "Production notes" });
  const document = { ...newDocument.document, markdown: "# Production notes\n\nMatch the color of the previous shot." };
  const editedDocument = await structured(22, "save_canvas_document", { document, revision: newDocument.revision });
  expect(editedDocument.document).toMatchObject(document);
  const staleDraft = await call(23, "generate_canvas_text", {
    instruction: "Draft a note", target: { type: "document", id: document.id, revision: newDocument.revision },
  });
  expect(staleDraft).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("document changed") }] });
  const media = await structured(24, "list_project_media", { mediaType: "video" });
  expect(media.items).toEqual(expect.arrayContaining([expect.objectContaining({ path: cropped.path, mediaType: "video" })]));
  const entry = await structured(25, "create_project_entry", { kind: "file", name: "mcp-notes.md" });
  const entryBefore = await structured(26, "read_project_file", { path: entry.path });
  await structured(27, "write_project_file", { path: entry.path, revision: entryBefore.revision, content: "# Notes\n" });
  expect(await readFile(path.join(workspacePath, entry.path), "utf8")).toBe("# Notes\n");

  const filmProjectResponse = await app.inject({
    method: "POST", url: "/projects", headers: { authorization: "Bearer app-token" },
    payload: { name: "Candidate removal", type: "film" },
  });
  expect(filmProjectResponse.statusCode).toBe(201);
  const filmProject = filmProjectResponse.json<ProjectState>();
  const candidatePath = path.join(filmProject.workspacePath, fixtureVideo);
  await copyFile(path.join(workspacePath, fixtureVideo), candidatePath);
  const savedFilm = await app.inject({
    method: "PUT", url: `/projects/${filmProject.id}/film`, headers: { authorization: "Bearer app-token" },
    payload: {
      version: 1, revision: 0, script: "", scenes: [{ id: "scene", title: "Scene", summary: "" }],
      shots: [{ id: "shot", sceneId: "scene", title: "Shot", prompt: "", durationSeconds: 1,
        selectedVideoId: "take", trimEndSeconds: 0.8, subtitle: "Production test",
        candidates: [{ id: "take", kind: "video", path: fixtureVideo, name: fixtureVideo, createdAt: "2026-12-01T00:00:00Z" }] }],
    } satisfies FilmDocument,
  });
  expect(savedFilm.statusCode, savedFilm.body).toBe(200);
  expect(await call(12, "open_project", { project: filmProject.id })).not.toMatchObject({ isError: true });
  const revision = savedFilm.json<FilmDocument>().revision;
  const subtitles = await structured(28, "export_film_subtitles", { revision });
  expect(subtitles.text).toContain("00:00:00,000 --> 00:00:00,800\nProduction test");
  const deleted = await call(13, "delete_film_candidate", { revision, shotId: "shot", candidateId: "take" });
  expect(deleted.isError, deleted.content[0]?.text).not.toBe(true);
  const deletion = JSON.parse(deleted.content[0]!.text);
  expect(deletion).toMatchObject({ revision: revision + 1, removedCandidateId: "take", shot: { id: "shot", candidates: [] } });
  expect(deletion.shot).not.toHaveProperty("selectedVideoId");
  expect(deletion.shot).not.toHaveProperty("trimEndSeconds");
  expect((await stat(candidatePath)).size).toBeGreaterThan(0);

  // External MCP fork_plugin must NOT deadlock on nested projectWrites.write -> pluginWrites.run(exclusive),
  // and subsequent ordinary workspace writes must complete immediately.
  const forkMissing = await call(29, "fork_plugin", { id: "missing/nonexistent-plugin" });
  expect(forkMissing.isError).toBe(true);
  const afterForkCreate = await call(30, "create_project_entry", { name: "after-fork.txt", kind: "file" });
  expect(afterForkCreate.isError, afterForkCreate.content[0]?.text).not.toBe(true);

  // While an interrupted checkpoint restore is pending, mutating tools that write files (including review_film_video
  // even with includeImage=false and render_previs_preview with saveToProject=true) must be blocked.
  const cpCreated = await call(301, "create_project_checkpoint", { name: "before-unfinished" });
  expect(cpCreated.isError, cpCreated.content[0]?.text).not.toBe(true);
  const cpCommit = (JSON.parse(cpCreated.content[0]!.text) as { checkpoint: { commit: string } }).checkpoint.commit;
  const unfinishedDir = path.join(dataDirectory, "projects", filmProject.id, "checkpoints");
  await mkdir(unfinishedDir, { recursive: true });
  const unfinishedFile = path.join(unfinishedDir, "ohmygame-unfinished.json");
  await writeFile(unfinishedFile, JSON.stringify({ previous: cpCommit }), "utf8");
  try {
    const blockedReview = await call(31, "review_film_video", { path: fixtureVideo, includeImage: false });
    expect(blockedReview.isError).toBe(true);
    expect(blockedReview.content[0]?.text).toMatch(/Recover the interrupted file restore/i);

    const stillReadable = await call(33, "get_film", {});
    expect(stillReadable.isError, stillReadable.content[0]?.text).not.toBe(true);
  } finally {
    await rm(unfinishedFile, { force: true });
  }

  expect(
    (
      await app.inject({
        method: "DELETE",
        url: "/external-mcp",
        headers: {
          authorization: `Bearer ${endpoint.token}`,
          "mcp-session-id": session,
        },
      })
    ).statusCode,
  ).toBe(204);

  await app.close();
  await expect(
    stat(path.join(dataDirectory, "external-mcp", "endpoint.json")),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

it("lists and runs the plugin tools of the project a session uses", async () => {
  const { game, story, open, rpc, call } = await fixture();
  const names = async (session: string) =>
    (
      (await rpc(session, "tools/list")).body as {
        result: { tools: Array<{ name: string }> };
      }
    ).result.tools.map((tool) => tool.name);
  const unbound = await open();
  expect(await names(unbound)).not.toContain("acme__tiles__where");
  expect(await call(unbound, "acme__tiles__where")).toMatchObject({
    isError: true,
  });

  const inGame = await open([game]);
  expect(await names(inGame)).toContain("acme__tiles__where");
  expect(await call(inGame, "acme__tiles__where")).toEqual({
    text: "tiles in game",
    isError: false,
  });
  // The plugin's schema is checked like any other tool's.
  expect(await call(inGame, "acme__tiles__where", { detail: 1 })).toMatchObject(
    { isError: true },
  );

  const inStory = await open([story]);
  expect(await names(inStory)).not.toContain("acme__tiles__where");
  expect((await call(inStory, "acme__tiles__where")).text).toContain(
    "not available for project",
  );
});

it("guards render_previs_preview during unfinished recovery only when saveToProject is true", async () => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), "ohmygame-previs-guard-"));
  const tinyJpeg = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";
  const app = createApp({
    dataDirectory,
    previsRender: async ({ views }) => ({ images: views.map(() => tinyJpeg) }),
  });
  cleanup.push(() => app.close());
  cleanup.push(() => rm(dataDirectory, { recursive: true, force: true }));
  await app.listen({ host: "127.0.0.1", port: 0 });

  expect((await app.inject({ method: "PUT", url: "/settings/external-agents", payload: { enabled: true } })).statusCode).toBe(200);
  const endpoint = JSON.parse(await readFile(path.join(dataDirectory, "external-mcp", "endpoint.json"), "utf8")) as { token: string };
  const created = await app.inject({ method: "POST", url: "/projects", payload: { name: "Previs Guard", type: "film" } });
  const project = created.json<{ id: string }>();
  const savedFilm = await app.inject({
    method: "PUT",
    url: `/projects/${project.id}/film`,
    payload: {
      version: 1,
      revision: 0,
      script: "",
      scenes: [{
        id: "scene",
        title: "Scene 1",
        summary: "",
        stage: { version: 1, objects: [{ id: "box", name: "Box", kind: "block", position: { x: 0, y: 0, z: 0 }, yaw: 0, scale: 1, color: "#cccccc" }] },
      }],
      shots: [{ id: "shot", sceneId: "scene", title: "Shot 1", prompt: "", durationSeconds: 2, candidates: [] }],
    } satisfies FilmDocument,
  });
  expect(savedFilm.statusCode, savedFilm.body).toBe(200);
  const rev = savedFilm.json<FilmDocument>().revision;

  const init = await app.inject({
    method: "POST",
    url: "/external-mcp",
    headers: { authorization: `Bearer ${endpoint.token}` },
    payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0" } } },
  });
  const session = String(init.headers["mcp-session-id"]);
  const call = async (id: number, name: string, args: Record<string, unknown> = {}) => {
    const res = await app.inject({
      method: "POST",
      url: "/external-mcp",
      headers: { authorization: `Bearer ${endpoint.token}`, "mcp-session-id": session },
      payload: { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } },
    });
    return res.json<{ result: { isError?: boolean; content: Array<{ type: string; text?: string }> } }>().result;
  };
  expect((await call(2, "open_project", { project: project.id })).isError).not.toBe(true);
  const cp = await call(3, "create_project_checkpoint", { name: "base" });
  const commit = (JSON.parse(cp.content[0]!.text!) as { checkpoint: { commit: string } }).checkpoint.commit;
  const unfinishedFile = path.join(dataDirectory, "projects", project.id, "checkpoints", "ohmygame-unfinished.json");
  await writeFile(unfinishedFile, JSON.stringify({ previous: commit }), "utf8");
  try {
    // saveToProject=true writes project media -> MUST be blocked during unfinished recovery.
    const blockedSave = await call(4, "render_previs_preview", { sceneId: "scene", saveToProject: true, revision: rev });
    expect(blockedSave.isError).toBe(true);
    expect(blockedSave.content[0]?.text).toMatch(/Recover the interrupted file restore/i);

    // saveToProject=false (default) is read-only -> remains allowed during unfinished recovery.
    const allowedReadOnly = await call(5, "render_previs_preview", { sceneId: "scene", saveToProject: false });
    expect(allowedReadOnly.isError, allowedReadOnly.content[0]?.text).not.toBe(true);
  } finally {
    await rm(unfinishedFile, { force: true });
  }
});
