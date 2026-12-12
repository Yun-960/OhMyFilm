import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/daemon/app.js";
import { PluginIndex } from "../src/daemon/plugin-index.js";
import { PluginServices } from "../src/daemon/plugin-services.js";
import { releaseMessage } from "../src/daemon/plugin-releases.js";
import { createPluginArchive } from "../src/daemon/plugin-archive.js";
import type { ConversationCapabilities } from "../src/shared/contracts.js";
import type { StorePlugin } from "../src/shared/plugins.js";

/** The Godot release the app ships, as pinned in the lock. */

const apps: ReturnType<typeof createApp>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

/** Adds the package in `source` the way the Add plugin dialog does. */
async function addPlugin(app: ReturnType<typeof createApp>, source: string) {
  const payload = { source: { type: "directory", path: source } };
  const inspected = await app.inject({ method: "POST", url: "/plugin-sources/inspect", payload });
  expect(inspected.statusCode, inspected.body).toBe(200);
  const added = await app.inject({ method: "POST", url: "/plugin-sources/install", payload: { ...payload, digest: inspected.json().digest } });
  expect(added.statusCode, added.body).toBe(201);
}

describe("plugin catalog API", () => {
  it("indexes the bundled Toonflow library for a fresh profile without granting plugin execution", async () => {
    const dataDirectory = await mkdtemp(path.join(tmpdir(), "ohmyfilm-toonflow-bundled-"));
    const bundledToonflowPluginsDirectory = path.resolve("integrations/toonflow-plugins");
    const app = createApp({ dataDirectory, bundledToonflowPluginsDirectory });
    apps.push(app);

    const store = await app.inject({ method: "GET", url: "/plugin-store/plugins?locale=zh-CN" });
    expect(store.statusCode, store.body).toBe(200);
    const plugins = store.json<StorePlugin[]>().filter(({ id }) => id.startsWith("toonflow-local/"));
    for (const plugin of plugins) {
      expect(plugin, plugin.id).toMatchObject({
        bundled: true, appliesTo: ["film"], capabilities: [], grants: null, adds: { skills: 1, tools: 0 },
      });
    }
    expect(plugins).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "toonflow-local/drama-script-review", displayName: "短剧剧本合规审查" }),
      expect.objectContaining({ id: "toonflow-local/workflow-batch-generate-node", longDescription: expect.stringContaining("Toonflow 节点") }),
      expect.objectContaining({ id: "toonflow-local/workflow-shot-review", longDescription: expect.stringContaining("Toonflow 工具") }),
      expect.objectContaining({ id: "toonflow-local/workflow-html-preview", longDescription: expect.stringContaining("Toonflow 文件拓展") }),
    ]));

    // The catalog coalesces equivalent workflows, while their IDs stay indexed for existing projects.
    const index = new PluginIndex(path.join(dataDirectory, "plugin-store", "index.json"));
    await index.load();
    const entries = index.entries().filter(({ id }) => id.startsWith("toonflow-local/"));
    expect(entries).toHaveLength(62);
    for (const [group, count] of [["skills", 26], ["workflows", 36]] as const) {
      const groupDirectory = path.join(bundledToonflowPluginsDirectory, group);
      expect(entries.filter(({ root }) => path.dirname(root) === groupDirectory)).toHaveLength(count);
    }
    const entry = plugins.find(({ id }) => id === "toonflow-local/workflow-html-preview")!;
    const skillUrl = `/plugins/${encodeURIComponent(entry.id)}/skill-content?id=${encodeURIComponent(entry.skills[0]!.id)}&locale=zh-CN`;
    const content = await app.inject({ method: "GET", url: skillUrl });
    expect(content.statusCode, content.body).toBe(200);
    expect(content.json().content).toContain("在代码工作区打开项目中的 HTML 或 HTM 文件");
  });

  it("lists one copy of an equivalent workflow and preserves a project's existing choice", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "ohmyfilm-toonflow-alias-"));
    const bundledToonflowPluginsDirectory = path.join(directory, "bundled-toonflow");
    const localToonflowPluginsDirectory = path.join(directory, "toonflow");
    const primary = "workflow-batch-generate-node";
    const legacy = "workflow-shanmao-batch-generate";
    const ids = [primary, legacy].map((name) => `toonflow-local/${name}`);
    const skillDescription = "在资产画布批量运行所选生成节点。";
    for (const name of [primary, legacy]) {
      const root = path.join(localToonflowPluginsDirectory, "workflows", name);
      const manifest = path.join(root, ".ohmygame-plugin");
      const skill = path.join(root, "skills", name);
      const locales = path.join(root, "locales");
      await Promise.all([manifest, skill, locales].map((folder) => mkdir(folder, { recursive: true })));
      await writeFile(path.join(manifest, "plugin.json"), JSON.stringify({
        id: `toonflow-local/${name}`, version: "1.0.0", engines: { "ohmygame-api": "^2.0.0" },
        displayName: "批量生成", description: "Run a generation queue.", appliesTo: ["film"],
        activation: "project", contributes: { skills: "./skills/" },
      }));
      await writeFile(path.join(skill, "SKILL.md"), `---\nname: ${name}\ndescription: Run a generation queue.\n---\nSelect configured nodes.\n`);
      await writeFile(path.join(skill, "SKILL.zh-CN.md"), "# 批量生成\n\n打开生成队列。\n");
      await writeFile(path.join(locales, "zh-CN.json"), JSON.stringify({ [`skill.${name}.description`]: skillDescription }));
    }
    const bundledRoot = path.join(bundledToonflowPluginsDirectory, "workflows", primary);
    await mkdir(path.join(bundledRoot, ".ohmygame-plugin"), { recursive: true });
    await mkdir(path.join(bundledRoot, "skills", primary), { recursive: true });
    await writeFile(path.join(bundledRoot, ".ohmygame-plugin", "plugin.json"), JSON.stringify({
      id: ids[0], version: "1.0.0", engines: { "ohmygame-api": "^2.0.0" },
      displayName: "Bundled batch generation", description: "Bundled instructions.", appliesTo: ["film"],
      activation: "project", contributes: { skills: "./skills/" },
    }));
    await writeFile(path.join(bundledRoot, "skills", primary, "SKILL.md"), `---\nname: ${primary}\ndescription: Bundled instructions.\n---\nOpen the queue.\n`);
    const app = createApp({ dataDirectory: path.join(directory, "data"), bundledToonflowPluginsDirectory, localToonflowPluginsDirectory });
    apps.push(app);
    const store = await app.inject({ method: "GET", url: "/plugin-store/plugins?locale=zh-CN" });
    expect(store.json<Array<{ id: string }>>().filter(({ id }) => ids.includes(id))).toEqual([
      expect.objectContaining({ id: ids[0], description: "Run a generation queue.", skills: [expect.objectContaining({ description: skillDescription })] }),
    ]);
    const contentUrl = `/plugins/${encodeURIComponent(ids[1]!)}/skill-content?id=skills/${legacy}/SKILL.md`;
    const content = await app.inject({ method: "GET", url: contentUrl + "&locale=zh-CN" });
    expect(content.statusCode, content.body).toBe(200);
    expect(content.json().content).toContain("打开生成队列");
    expect((await app.inject({ method: "GET", url: contentUrl })).json().content).toContain("Select configured nodes");

    const project = await app.inject({ method: "POST", url: "/projects", payload: { type: "film" } });
    expect(project.statusCode, project.body).toBe(201);
    const projectUrl = `/projects/${project.json().id}`;
    const activate = async (id: string) => {
      const result = await app.inject({ method: "PUT", url: `${projectUrl}/plugins/${id}`, payload: { on: true } });
      expect(result.statusCode, result.body).toBe(204);
    };
    await activate(ids[1]!);
    const conversation = await app.inject({ method: "POST", url: `${projectUrl}/conversations`, payload: {} });
    expect(conversation.statusCode, conversation.body).toBe(201);
    const capabilities = async () => (await app.inject({
      method: "GET", url: `${projectUrl}/conversations/${conversation.json().id}/capabilities?locale=zh-CN`,
    })).json<ConversationCapabilities>();
    const original = await capabilities();
    expect(original.plugins.filter(({ id }) => ids.includes(id))).toEqual([expect.objectContaining({ id: ids[1] })]);
    expect(original.skills.filter(({ marketplaceDisplayName }) => marketplaceDisplayName === "toonflow-local")).toEqual([
      expect.objectContaining({ name: legacy, description: skillDescription }),
    ]);
    await activate(ids[0]!);
    const current = await capabilities();
    expect(current.plugins.filter(({ id }) => ids.includes(id))).toEqual([expect.objectContaining({ id: ids[0] })]);
    expect(current.skills.filter(({ marketplaceDisplayName }) => marketplaceDisplayName === "toonflow-local")).toEqual([
      expect.objectContaining({ name: primary, description: skillDescription }),
    ]);
  });

  it("lists local Toonflow Skills without loading runtime contributions or giving grants", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "ohmygame-toonflow-library-"));
    const localToonflowPluginsDirectory = path.join(directory, "toonflow");
    for (const group of ["skills", "workflows"]) {
      const root = path.join(localToonflowPluginsDirectory, group, group);
      const manifest = path.join(root, ".ohmygame-plugin");
      const skill = path.join(root, "skills", "shot-notes");
      await mkdir(manifest, { recursive: true });
      await mkdir(skill, { recursive: true });
      await writeFile(path.join(skill, "SKILL.md"), "---\nname: shot-notes\ndescription: Review shot notes.\n---\nTrack lighting direction.\n");
      if (group === "workflows") await writeFile(path.join(root, "native.mjs"), "throw new Error('Unexpected native load');");
      await writeFile(path.join(manifest, "plugin.json"), JSON.stringify({
        id: `toonflow-local/${group}`, version: "1.0.0", engines: { "ohmygame-api": "^2.0.0" },
        displayName: group, description: "Local Toonflow adaptation", appliesTo: ["film"],
        contributes: { skills: "./skills/" },
        ...(group === "workflows" ? { entrypoints: { native: "./native.mjs" } } : {}),
      }));
    }
    const app = createApp({ dataDirectory: path.join(directory, "data"), localToonflowPluginsDirectory });
    apps.push(app);
    const response = await app.inject({ method: "GET", url: "/plugin-store/plugins" });
    expect(response.statusCode, response.body).toBe(200);
    const plugins = response.json<Array<{ id: string }>>();
    expect(plugins.filter((plugin) => plugin.id.startsWith("toonflow-local/"))).toEqual([
      expect.objectContaining({ id: "toonflow-local/skills", bundled: true, capabilities: [], grants: null, adds: expect.objectContaining({ skills: 1 }) }),
    ]);
  });

  it("reviews a portable Skill ZIP through the local file route before installing it", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "ohmygame-skill-import-"));
    const root = path.join(directory, "skill");
    await mkdir(root);
    await writeFile(path.join(root, "SKILL.md"), "---\nname: shot-notes\ndescription: Review shot notes.\n---\nTrack the lighting direction.\n");
    const payload = await createPluginArchive(root);
    const app = createApp({ dataDirectory: path.join(directory, "data") });
    apps.push(app);
    const headers = { "content-type": "application/zip" };
    const reviewed = await app.inject({ method: "POST", url: "/plugin-sources/file/inspect", headers, payload });
    expect(reviewed.statusCode, reviewed.body).toBe(200);
    expect(reviewed.json()).toMatchObject({ id: "imported-skills/shot-notes", convertedSkillArchive: true, asks: [], adds: { skills: 1 } });
    const added = await app.inject({ method: "POST", url: `/plugin-sources/file/install?digest=${reviewed.json().digest}`, headers, payload });
    expect(added.statusCode, added.body).toBe(201);
    expect(added.json()).toEqual({ id: "imported-skills/shot-notes", version: "0.0.0" });
  });

  it("reviews and adds a package over its routes, then lists where it came from", async () => {
    const dataDirectory = await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-add-api-"));
    const source = await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-add-source-"));
    await mkdir(path.join(source, ".ohmygame-plugin"), { recursive: true });
    await writeFile(path.join(source, ".ohmygame-plugin", "plugin.json"), JSON.stringify({
      id: "acme/maker", version: "1.0.0", engines: { "ohmygame-api": "^2.0.0" }, displayName: "Maker", description: "Makes things",
      capabilities: { network: ["api.example.com"] }, contributes: { mcpServers: [{ id: "api", title: "API", url: "https://api.example.com/mcp", tools: ["search"] }] },
    }));
    const app = createApp({ dataDirectory });
    apps.push(app);
    await app.ready();
    const directory = { type: "directory", path: source };

    const inspected = await app.inject({ method: "POST", url: "/plugin-sources/inspect", payload: { source: directory } });
    expect(inspected.statusCode).toBe(200);
    expect(inspected.json()).toMatchObject({ id: "acme/maker", asks: ["network:api.example.com"], installedVersions: [] });
    const listed = async () => (await app.inject({ method: "GET", url: "/plugin-store/plugins" })).json<Array<{ id: string; grants: unknown; origin?: unknown }>>().find((plugin) => plugin.id === "acme/maker");
    expect(await listed()).toBeUndefined();

    const stale = await app.inject({ method: "POST", url: "/plugin-sources/install", payload: { source: directory, digest: "f".repeat(64) } });
    expect(stale.statusCode).toBe(400);
    expect(stale.json().error).toContain("changed after you reviewed it");
    const added = await app.inject({ method: "POST", url: "/plugin-sources/install", payload: { source: directory, digest: inspected.json().digest } });
    expect(added.statusCode).toBe(201);
    expect(added.json()).toEqual({ id: "acme/maker", version: "1.0.0" });
    // Adding it, after the review listed what it asks for, allows that and turns it on.
    const plugin = await listed();
    expect(plugin?.grants).toEqual({ enabled: true, allowed: ["network:api.example.com"], everyProject: true });
    expect(plugin?.origin).toBeUndefined();

    for (const payload of [{ source: { type: "npm", name: "@acme/maker", registry: "npmjs" } }, { source: { type: "market", id: "acme/maker" } }, { source: { type: "github", url: "https://github.com/acme/maker", commit: "main" } }, { source: { type: "git", url: "https://example.com/x.git" } }, {}])
      expect((await app.inject({ method: "POST", url: "/plugin-sources/inspect", payload })).statusCode, JSON.stringify(payload)).toBe(400);
    const notGzip = await app.inject({ method: "POST", url: "/plugin-sources/file/inspect", headers: { "content-type": "application/gzip" }, payload: Buffer.from("nope") });
    expect(notGzip.statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: `/plugin-sources/file/install?digest=short`, headers: { "content-type": "application/gzip" }, payload: Buffer.from("nope") })).statusCode).toBe(400);
  });

  it("returns localized plugin image models from the catalog", async () => {
    const dataDirectory = await mkdtemp(path.join(tmpdir(), "ohmygame-image-models-"));
    const source = path.join(dataDirectory, "source");
    await mkdir(path.join(source, ".ohmygame-plugin"), { recursive: true });
    await mkdir(path.join(source, "locales"));
    await writeFile(path.join(source, "locales/en.json"), JSON.stringify({ name: "Sprite", angle: "Angle", side: "Side", subject: "Subject" }));
    await writeFile(path.join(source, "locales/zh-CN.json"), JSON.stringify({ name: "精灵", angle: "视角", side: "侧面", subject: "主体" }));
    await writeFile(path.join(source, "adapter.js"), "export default {};");
    await writeFile(path.join(source, ".ohmygame-plugin/plugin.json"), JSON.stringify({
      id: "acme/art", version: "1.0.0", engines: { "ohmygame-api": "^2.38.0" }, displayName: "Art", description: "Makes sprites",
      capabilities: { network: ["api.example.com"] },
      configuration: { key: { type: "secret", title: "Key" } },
      contributes: { providers: [{ id: "art", title: "Art", apiKey: "key", media: { adapter: "./adapter.js", image: { models: [{
        id: "sprite", title: "%name%", resolutions: ["1K"], aspectRatios: ["1:1"], maxReferenceImages: 1,
        referenceImageLabels: ["%subject%"], params: { angle: { type: "select", title: "%angle%", options: [{ value: "side", title: "%side%" }] } },
      }] } } }] },
    }));
    const app = createApp({ dataDirectory });
    apps.push(app);
    await addPlugin(app, source);
    const key = await app.inject({ method: "PUT", url: "/plugin-store/acme/art/configuration", payload: { key: "test-key" } });
    expect(key.statusCode, key.body).toBe(200);
    const expected = expect.objectContaining({
      id: "sprite", name: "精灵", referenceImageLabels: ["主体"],
      params: [{ key: "angle", type: "select", title: "视角", options: [{ value: "side", title: "侧面" }] }],
    });
    const catalog = await app.inject({ method: "GET", url: "/image-models/catalog?locale=zh-CN" });
    expect(catalog.json().models).toContainEqual(expected);
  });

  it("gives the market's listing over its route, off when no index is set", async () => {
    const off = createApp({ dataDirectory: await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-market-api-")) });
    apps.push(off);
    await off.ready();
    expect((await off.inject({ method: "GET", url: "/plugin-market?locale=en" })).json()).toEqual({ status: "off", plugins: [], blocked: [] });
    const fromCard = await off.inject({ method: "POST", url: "/plugin-sources/inspect", payload: { source: { type: "market", id: "acme/maker", version: "1.0.0" } } });
    expect(fromCard.statusCode, fromCard.body).toBe(400);
    expect(fromCard.json().error).toContain("isn't on the plugin market any more");

    // A release the market signed, its copy on the mirror and on GitHub.
    const folder = await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-market-release-"));
    await mkdir(path.join(folder, ".ohmygame-plugin"), { recursive: true });
    await writeFile(path.join(folder, ".ohmygame-plugin", "plugin.json"), JSON.stringify({ id: "acme/maker", version: "1.0.0", engines: { "ohmygame-api": "^2.0.0" }, displayName: "Maker", description: "Makes things" }));
    const zip = await createPluginArchive(folder);
    const sha256 = createHash("sha256").update(zip).digest("hex");
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const record = { id: "acme/maker", version: "1.0.0", url: `https://plugins.example.com/packages/acme/maker/1.0.0-${sha256}.zip`, size: zip.length, sha256, key: "test" };
    const github = "https://github.com/acme/maker/releases/download/v1.0.0/plugin.zip";
    const body = JSON.stringify({ schemaVersion: 2, versions: [{
      repository: "acme/maker", tag: "v1.0.0", commit: "c".repeat(40), version: "1.0.0", github,
      release: { ...record, signature: sign(null, releaseMessage(record), privateKey).toString("base64") },
      plugin: { id: "acme/maker", displayName: { en: "Maker", "zh-CN": "制造者" }, description: { en: "Makes" }, grants: [], adds: {}, icon: "assets/icon.png", screenshots: [{ path: "assets/a1.png" }] },
    }], repositories: { "acme/maker": { stars: 3, avatar: "https://avatars.githubusercontent.com/u/42?v=4" } }, featured: [] });
    const digest = createHash("sha256").update(body).digest("hex");
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    const fetched: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      fetched.push(url);
      return url.endsWith("/index.json")
        ? Response.json({ schemaVersion: 2, latest: `index.${digest}.json`, sha256: digest })
        : url.endsWith(".png") || url.startsWith("https://avatars.githubusercontent.com/u/42?") ? new Response(png) : new Response(body);
    }) as unknown as typeof fetch;
    // The mirror is down at first.
    const files: Record<string, Buffer> = { [github]: zip, [`https://ghproxy.example.com/${github}`]: zip };
    const downloaded: string[] = [];
    const app = createApp({
      dataDirectory: await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-market-api-")), pluginIndexUrl: "https://plugins.example.com/index.json",
      pluginMarketKeys: { test: { publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), publishers: "*" } },
      pluginSourceNetwork: { fetch: fetchMock, download: async (url, file) => {
        downloaded.push(url);
        if (!files[url]) throw new Error(`Nothing at ${url}`);
        await writeFile(file, files[url]);
      } },
    });
    apps.push(app);
    await app.ready();
    expect((await app.inject({ method: "GET", url: "/plugin-market?locale=zh-CN" })).json()).toMatchObject({ status: "ready", plugins: [{ id: "acme/maker", displayName: "制造者", icon: "assets/icon.png", screenshots: [{ path: "assets/a1.png" }], avatar: "42", repository: "https://github.com/acme/maker", stars: 3, size: zip.length }] });
    // Its screenshots come through the app from beside the index, and only those the index lists.
    const file = (path: string, role = "screenshot") => app.inject({ method: "GET", url: `/plugin-market/images?${new URLSearchParams({ path, role })}` });
    const shot = await file("assets/a1.png");
    expect(shot.statusCode).toBe(200);
    expect(shot.headers).toMatchObject({ "content-type": "image/png", "x-content-type-options": "nosniff" });
    expect(shot.rawPayload).toEqual(png);
    expect(fetched).toContain("https://plugins.example.com/assets/a1.png");
    expect((await file("assets/b2.png")).statusCode).toBe(404);
    expect((await file("../secret.png")).statusCode).toBe(404);
    expect((await file("assets/a1.png", "icon")).statusCode).toBe(404);
    // So does its publisher's avatar, only by the id the index gives.
    const avatar = await app.inject({ method: "GET", url: "/plugin-market/avatars/42" });
    expect(avatar.statusCode).toBe(200);
    expect(avatar.headers).toMatchObject({ "content-type": "image/png", "x-content-type-options": "nosniff" });
    expect((await app.inject({ method: "GET", url: "/plugin-market/avatars/43" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/plugin-market/avatars/..%2F42" })).statusCode).toBe(400);

    // Adding it from its card: in Chinese the mirror first, then GitHub when the mirror fails.
    const source = { type: "market", id: "acme/maker", version: "1.0.0" };
    const inspect = () => app.inject({ method: "POST", url: "/plugin-sources/inspect?locale=zh-CN", payload: { source } });
    const reviewed = await inspect();
    expect(reviewed.statusCode, reviewed.body).toBe(200);
    expect(reviewed.json().origin).toEqual({ type: "github", repository: "acme/maker", commit: "c".repeat(40), release: "v1.0.0" });
    expect(downloaded).toEqual([record.url, github]);

    // Where it reads from and downloads through is the person's to set, and applies at once.
    expect((await app.inject({ method: "GET", url: "/settings/plugin-market" })).json()).toEqual({ index: "https://plugins.example.com/index.json", defaultIndex: "https://plugins.example.com/index.json", extra: [], download: "auto", proxy: "" });
    const put = (payload: object) => app.inject({ method: "PUT", url: "/settings/plugin-market", payload: { index: "", extra: [], download: "auto", proxy: "", ...payload } });
    expect((await put({ extra: ["http://lists.example.org/index.json"] })).statusCode).toBe(400);
    expect((await put({ download: "npm" })).statusCode).toBe(400);
    expect((await put({ download: "proxy" })).statusCode).toBe(400);
    expect((await put({ download: "proxy", proxy: "http://ghproxy.example.com/" })).statusCode).toBe(400);
    const saved = await put({ extra: ["https://lists.example.org/index.json"], download: "proxy", proxy: "https://ghproxy.example.com/" });
    expect(saved.json()).toMatchObject({ extra: ["https://lists.example.org/index.json"], download: "proxy", proxy: "https://ghproxy.example.com/" });
    expect((await app.inject({ method: "GET", url: "/plugin-market?locale=en" })).json().sources).toEqual([
      { url: "https://plugins.example.com/index.json", status: "ready" },
      { url: "https://lists.example.org/index.json", status: "ready" },
    ]);
    // Through the proxy alone, which downloads GitHub's copy.
    downloaded.length = 0;
    const proxied = await inspect();
    expect(downloaded).toEqual([`https://ghproxy.example.com/${github}`]);
    const added = await app.inject({ method: "POST", url: "/plugin-sources/install?locale=zh-CN", payload: { source, digest: proxied.json().digest } });
    expect(added.statusCode, added.body).toBe(201);

    // A package that isn't the one the market signed is refused, whichever place it came from.
    await put({ download: "github" });
    files[github] = Buffer.concat([zip, Buffer.from("x")]);
    const tampered = await inspect();
    expect(tampered.statusCode).toBe(400);
    expect(tampered.json().error).toContain("bytes, not the");
  });

  it("serves an added plugin's screenshots by their place in its manifest", async () => {
    const source = await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-screenshots-"));
    await mkdir(path.join(source, ".ohmygame-plugin"), { recursive: true });
    await mkdir(path.join(source, "shots"));
    await writeFile(path.join(source, ".ohmygame-plugin", "plugin.json"), JSON.stringify({
      id: "acme/shots", version: "1.0.0", engines: { "ohmygame-api": "^2.4.0" }, displayName: "Shots", description: "Shots",
      categories: ["art"], screenshots: [{ path: "./shots/one.png", caption: "The first" }, { path: "./shots/two.png" }],
    }));
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    await writeFile(path.join(source, "shots", "one.png"), png);
    // Named like a picture, but isn't one.
    await writeFile(path.join(source, "shots", "two.png"), "<html></html>");
    const app = createApp({ dataDirectory: await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-screenshots-data-")) });
    apps.push(app);
    await app.ready();
    await addPlugin(app, source);
    const plugin = (await app.inject({ method: "GET", url: "/plugin-store/plugins?locale=en" })).json().find((item: { id: string }) => item.id === "acme/shots");
    expect(plugin).toMatchObject({ categories: ["art"], screenshots: [{ caption: "The first" }, {}] });
    const id = encodeURIComponent("acme/shots");
    const first = await app.inject({ method: "GET", url: `/plugins/${id}/screenshots/0` });
    expect(first.statusCode).toBe(200);
    expect(first.headers["content-type"]).toBe("image/png");
    expect(first.rawPayload).toEqual(png);
    expect((await app.inject({ method: "GET", url: `/plugins/${id}/screenshots/0`, headers: { "if-none-match": first.headers.etag as string } })).statusCode).toBe(304);
    for (const index of ["1", "2", "-1", "x", "100"])
      expect((await app.inject({ method: "GET", url: `/plugins/${id}/screenshots/${index}` })).statusCode).toBe(404);
  });

  it("lists a plugin project type's cover and serves it, and leaves it out for a type without one", async () => {
    const source = await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-type-cover-"));
    await mkdir(path.join(source, ".ohmygame-plugin"), { recursive: true });
    await mkdir(path.join(source, "art"));
    await mkdir(path.join(source, "template"));
    await writeFile(path.join(source, "template", "index.html"), "<!doctype html>");
    await writeFile(path.join(source, ".ohmygame-plugin", "plugin.json"), JSON.stringify({
      id: "acme/covers", version: "1.0.0", engines: { "ohmygame-api": "^2.38.0" }, displayName: "Covers", description: "Covers",
      contributes: { projectTypes: [
        { id: "drawn", title: "Drawn", template: "./template", preview: "web", cover: "./art/cover.png" },
        { id: "plain", title: "Plain", template: "./template", preview: "web" },
      ] },
    }));
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    await writeFile(path.join(source, "art", "cover.png"), png);
    const app = createApp({ dataDirectory: await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-type-cover-data-")) });
    apps.push(app);
    await app.ready();
    await addPlugin(app, source);
    const types = (await app.inject({ method: "GET", url: "/project-types?locale=en" })).json() as { id: string; cover?: boolean; plugin?: { revision?: string } }[];
    expect(types.find((type) => type.id === "acme/covers:drawn")).toMatchObject({ cover: true, plugin: { id: "acme/covers", revision: expect.any(String) } });
    expect(types.find((type) => type.id === "acme/covers:plain")?.cover).toBeUndefined();
    const id = encodeURIComponent("acme/covers");
    const cover = await app.inject({ method: "GET", url: `/plugins/${id}/project-types/drawn/cover` });
    expect(cover.statusCode).toBe(200);
    expect(cover.headers["content-type"]).toBe("image/png");
    expect(cover.rawPayload).toEqual(png);
    for (const type of ["plain", "missing"])
      expect((await app.inject({ method: "GET", url: `/plugins/${id}/project-types/${type}/cover` })).statusCode).toBe(404);
  });

  it("finishes indexing the bundled plugins before it closes the plugin store", async () => {
    let indexed = false;
    let finishIndexing!: () => void;
    vi.spyOn(PluginServices.prototype, "addBundled").mockReturnValue(new Promise((resolve) => {
      finishIndexing = () => { indexed = true; resolve([]); };
    }));
    const closePluginServices = PluginServices.prototype.close;
    let indexedWhenClosed: boolean | undefined;
    vi.spyOn(PluginServices.prototype, "close").mockImplementation(function (this: PluginServices) {
      indexedWhenClosed = indexed;
      return closePluginServices.call(this);
    });
    const app = createApp({ dataDirectory: await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-close-")), bundledPluginsDirectory: path.resolve(".runtime/preinstalled-plugin-sources") });
    apps.push(app);
    // Indexing finishes only once shutdown has started.
    app.addHook("preClose", async () => { setTimeout(finishIndexing, 200); });
    try {
      await app.ready();
      await app.close();
      expect(indexedWhenClosed).toBe(true);
    } finally {
      finishIndexing();
    }
  });

  it("lists and toggles a film project's plugin", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "studio-plugin-fixture-"));
    const folder = path.join(root, "shot-notes");
    await mkdir(path.join(folder, ".ohmygame-plugin"), { recursive: true });
    await mkdir(path.join(folder, "skills", "shot-notes"), { recursive: true });
    await writeFile(path.join(folder, "skills", "shot-notes", "SKILL.md"), "---\nname: shot-notes\ndescription: Notes for a film shot.\n---\n\nAdd shot notes.\n");
    await writeFile(path.join(folder, ".ohmygame-plugin", "plugin.json"), JSON.stringify({
      id: "acme/shot-notes", version: "1.0.0", engines: { "ohmygame-api": "^2.0.0" },
      displayName: "Shot Notes", description: "Notes for film shots.", appliesTo: ["film"],
      contributes: { skills: "./skills/" },
    }));
    const app = createApp({ dataDirectory: await mkdtemp(path.join(tmpdir(), "studio-plugin-catalog-")), bundledPluginsDirectory: root });
    apps.push(app);
    await app.ready();
    const project = (await app.inject({ method: "POST", url: "/projects", payload: { type: "film" } })).json();
    const base = "/projects/" + project.id + "/plugins";
    const read = async () => (await app.inject({ url: base })).json().plugins;
    expect(await read()).toContainEqual(expect.objectContaining({ id: "acme/shot-notes", used: "1.0.0", everyProject: true }));
    expect((await app.inject({ method: "PUT", url: base + "/acme/shot-notes", payload: { on: false } })).statusCode).toBe(204);
    expect(await read()).toContainEqual(expect.objectContaining({ id: "acme/shot-notes", everyProject: true }));
    expect((await read()).find((item: { id: string }) => item.id === "acme/shot-notes")?.used).toBeUndefined();
    expect((await app.inject({ method: "PUT", url: base + "/acme/shot-notes", payload: { on: true } })).statusCode).toBe(204);
    expect(await read()).toContainEqual(expect.objectContaining({ id: "acme/shot-notes", used: "1.0.0" }));
  });

  it("offers the current plugin only when it suits the project", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-versions-"));
    const version = async (number: string, appliesTo: string[]) => {
      const folder = path.join(root, number);
      await mkdir(path.join(folder, ".ohmygame-plugin"), { recursive: true });
      await mkdir(path.join(folder, "skills", "tools"), { recursive: true });
      await writeFile(path.join(folder, "skills", "tools", "SKILL.md"), "---\nname: tools\ndescription: Tools.\n---\n");
      await writeFile(path.join(folder, ".ohmygame-plugin", "plugin.json"), JSON.stringify({
        id: "acme/tools", version: number, engines: { "ohmygame-api": "^2.0.0" },
        displayName: "Tools", description: "Tools.", appliesTo, capabilities: { processes: ["node"] }, contributes: { skills: "./skills/" },
      }));
      return folder;
    };
    const older = await version("1.0.0", ["general"]);
    const newer = await version("2.0.0", ["film"]);
    const addBundled = PluginServices.prototype.addBundled;
    vi.spyOn(PluginServices.prototype, "addBundled").mockImplementation(async function (this: PluginServices, directory) {
      const results = await addBundled.call(this, directory);
      await this.index.add(older);
      await this.index.add(newer);
      await this.grants.consent("acme/tools", ["process:node"]);
      return results;
    });
    const app = createApp({ dataDirectory: await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-versions-api-")), bundledPluginsDirectory: path.resolve(".runtime/preinstalled-plugin-sources") });
    apps.push(app);
    await app.ready();
    const project = (await app.inject({ method: "POST", url: "/projects", payload: { type: "general" } })).json();
    const view = (await app.inject({ method: "GET", url: `/projects/${project.id}/plugins` })).json();
    expect(view.plugins.find((plugin: { id: string }) => plugin.id === "acme/tools")).toBeUndefined();
    expect((await app.inject({ method: "PUT", url: `/projects/${project.id}/plugins/acme/tools`, payload: { on: true } })).statusCode).toBe(409);
    const web = (await app.inject({ method: "POST", url: "/projects", payload: { type: "film" } })).json();
    expect((await app.inject({ method: "PUT", url: `/projects/${web.id}/plugins/acme/tools`, payload: { on: true } })).statusCode).toBe(204);
  });

  it.each(["ohmygame/game-studio", "xiaoyu-hub/dora"])("hides previously indexed game plugin %s while keeping its files", async (id) => {
    const root = await mkdtemp(path.join(tmpdir(), "legacy-studio-plugin-"));
    const old = path.join(root, "old");
    await mkdir(path.join(old, ".ohmygame-plugin"), { recursive: true });
    await mkdir(path.join(old, "skills", "old-studio"), { recursive: true });
    await writeFile(path.join(old, "skills", "old-studio", "SKILL.md"), "---\nname: old-studio\ndescription: A retired skill.\n---\n");
    await writeFile(path.join(old, ".ohmygame-plugin", "plugin.json"), JSON.stringify({
      id, version: "1.0.0", engines: { "ohmygame-api": "^2.0.0" },
      displayName: "Old Studio", description: "Legacy game tools.", contributes: { skills: "./skills/" },
    }));
    const index = new PluginServices({ directory: path.join(root, "plugin-store") });
    expect((await index.index.add(old)).ok).toBe(true);
    await index.close();
    const app = createApp({ dataDirectory: root });
    apps.push(app);
    const store = (await app.inject({ url: "/plugin-store/plugins" })).json();
    expect(store).not.toContainEqual(expect.objectContaining({ id }));
    const composer = (await app.inject({ url: "/composer/capabilities" })).json();
    expect(composer.plugins).not.toContainEqual(expect.objectContaining({ id }));
    expect(composer.skills).not.toContainEqual(expect.objectContaining({ name: "old-studio" }));
    expect(await readFile(path.join(old, "skills", "old-studio", "SKILL.md"), "utf8")).toContain("name: old-studio");
  });

  it("offers a project only the plugin mentions its prompts accept", async () => {
    const dataDirectory = await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-mention-types-"));
    const source = await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-mention-source-"));
    await mkdir(path.join(source, ".ohmygame-plugin"), { recursive: true });
    await mkdir(path.join(source, "skills", "film-only"), { recursive: true });
    await writeFile(path.join(source, "skills", "film-only", "SKILL.md"), "---\nname: film-only\ndescription: Film only.\n---\n");
    await writeFile(path.join(source, ".ohmygame-plugin", "plugin.json"), JSON.stringify({
      id: "acme/film-only", version: "1.0.0", engines: { "ohmygame-api": "^2.0.0" }, displayName: "Film only", description: "Film only",
      appliesTo: ["film"], icon: "./icon.svg", contributes: { skills: "./skills/" },
    }));
    await writeFile(path.join(source, "icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="green"/></svg>');
    const app = createApp({
      dataDirectory,
      createSession: async () => ({ messages: [], prompt: async () => {}, abort: async () => {}, dispose: () => {}, subscribe: () => () => {}, getSkills: () => [] }),
    });
    apps.push(app);
    await app.ready();
    await addPlugin(app, source);
    const mentionIds = async (type: string) => {
      const project = (await app.inject({ method: "POST", url: "/projects", payload: { type } })).json();
      const conversation = (await app.inject({ method: "POST", url: `/projects/${project.id}/conversations` })).json();
      const capabilities = await app.inject({ method: "GET", url: `/projects/${project.id}/conversations/${conversation.id}/capabilities` });
      if (type === "film") expect(capabilities.json().plugins).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "acme/film-only", icon: { type: "asset", path: "./icon.svg" }, iconRevision: expect.any(String) }),
      ]));
      return capabilities.json().plugins.map((plugin: { id: string }) => plugin.id);
    };

    expect(await mentionIds("film")).toContain("acme/film-only");
    expect(await mentionIds("general")).not.toContain("acme/film-only");
    const home = (await app.inject({ url: "/composer/capabilities" })).json();
    expect(home.plugins).toContainEqual(expect.objectContaining({ id: "acme/film-only", projectTypes: ["film"] }));
  });

  it("reads only a registered Skill file from an installed plugin", async () => {
    const dataDirectory = await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-skill-api-"));
    const source = await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-skill-source-"));
    await mkdir(path.join(source, ".ohmygame-plugin"), { recursive: true });
    await mkdir(path.join(source, "skills", "test-skill"), { recursive: true });
    await writeFile(path.join(source, ".ohmygame-plugin", "plugin.json"), JSON.stringify({
      id: "acme/test-plugin", version: "1.0.0", engines: { "ohmygame-api": "^2.0.0" }, displayName: "Test Plugin", description: "Test plugin",
      contributes: { skills: "./skills/" },
    }));
    const skillContent = "---\nname: test-skill\ndescription: Test workflows.\n---\n\n# Test Skill\n\nDo the thing.\n";
    await writeFile(path.join(source, "skills", "test-skill", "SKILL.md"), skillContent);
    const app = createApp({ dataDirectory });
    apps.push(app);
    await app.ready();
    await addPlugin(app, source);

    const skill = await app.inject({
      method: "GET",
      url: "/plugins/acme%2Ftest-plugin/skill-content?id=skills%2Ftest-skill%2FSKILL.md",
    });
    const skillFile = await app.inject({
      method: "GET",
      url: "/plugins/acme%2Ftest-plugin/skill-file?id=skills%2Ftest-skill%2FSKILL.md",
    });
    const capabilities = await app.inject({ method: "GET", url: "/composer/capabilities" });
    const unknown = await app.inject({
      method: "GET",
      url: "/plugins/acme%2Ftest-plugin/skill-content?id=.ohmygame-plugin%2Fplugin.json",
    });
    const unknownFile = await app.inject({
      method: "GET",
      url: "/plugins/acme%2Ftest-plugin/skill-file?id=.ohmygame-plugin%2Fplugin.json",
    });

    expect(skill.statusCode).toBe(200);
    expect(skill.json()).toEqual({ id: "skills/test-skill/SKILL.md", content: skillContent });
    expect(skillFile.statusCode).toBe(200);
    expect(skillFile.json().path).toMatch(/skills[/\\]test-skill[/\\]SKILL\.md$/);
    expect(capabilities.statusCode).toBe(200);
    expect(capabilities.json().plugins).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "acme/test-plugin", marketplaceId: "acme" }),
    ]));
    expect(capabilities.json().skills).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: "test-skill",
        pluginDisplayName: "Test Plugin",
        marketplaceDisplayName: "acme",
      }),
    ]));
    expect(unknown.statusCode).toBe(404);
    expect(unknownFile.statusCode).toBe(404);
  });

  it("offers the themes of the plugins the person has on", async () => {
    const dataDirectory = await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-themes-"));
    const app = createApp({ dataDirectory });
    apps.push(app);
    await app.ready();
    const source = await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-themes-source-"));
    await mkdir(path.join(source, ".ohmygame-plugin"), { recursive: true });
    await mkdir(path.join(source, "locales"), { recursive: true });
    await writeFile(path.join(source, "locales", "en.json"), JSON.stringify({ deep: "Deep sea" }));
    await writeFile(path.join(source, "locales", "zh-CN.json"), JSON.stringify({ deep: "深海" }));
    await writeFile(path.join(source, ".ohmygame-plugin", "plugin.json"), JSON.stringify({
      id: "acme/ocean", version: "1.0.0", engines: { "ohmygame-api": "^2.3.0" }, displayName: "Ocean", description: "Blue themes",
      contributes: { themes: [{ id: "deep", title: "%deep%", dark: { "--color-accent": "#00aaff" } }] },
    }));
    await addPlugin(app, source);
    const themes = async (locale = "en") => (await app.inject({ method: "GET", url: `/plugin-themes?locale=${locale}` })).json();
    expect(await themes()).toEqual([{ id: "acme/ocean:deep", plugin: "acme/ocean", title: "Deep sea", dark: { "--color-accent": "#00aaff" } }]);
    expect((await themes("zh-CN"))[0].title).toBe("深海");
    expect((await app.inject({ method: "PUT", url: "/plugin-store/acme/ocean/every-project", payload: { on: false } })).statusCode).toBeLessThan(300);
    expect(await themes()).toEqual([]);
  });


});

it("protects remembered access routes and persists revocation without allowing API grants", async () => {
  const dataDirectory = await mkdtemp(path.join(tmpdir(), "plugin-access-api-"));
  const file = path.join(dataDirectory, "plugin-tool-approvals.json");
  const grant = { plugin: "acme/desktop", digest: "digest", key: "app:editor", label: "Editor" };
  await writeFile(file, JSON.stringify({ version: 1, grants: [grant] }));
  const app = createApp({ dataDirectory, accessToken: "test-access" });
  apps.push(app);
  const url = "/plugin-store/acme/desktop/tool-access";
  const headers = { authorization: "Bearer test-access" };
  expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
  expect((await app.inject({ method: "DELETE", url, payload: { key: grant.key } })).statusCode).toBe(401);
  expect((await app.inject({ method: "GET", url, headers })).json()).toEqual([grant]);
  expect((await app.inject({ method: "POST", url, headers, payload: grant })).statusCode).toBe(404);
  expect((await app.inject({ method: "DELETE", url, headers, payload: {} })).statusCode).toBe(400);
  expect((await app.inject({ method: "DELETE", url, headers, payload: { key: grant.key } })).json()).toEqual([]);
  expect(JSON.parse(await readFile(file, "utf8")).grants).toEqual([]);
});
