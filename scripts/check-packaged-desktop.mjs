import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, copyFile, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractFile, listPackage } from "@electron/asar";
import { startDaemon } from "../dist/desktop/daemon-process.js";
import { preferredStudioSkillPluginIds } from "../dist/daemon/film-plugin-policy.js";
import { EXTERNAL_MCP_SERVER_NAME } from "../dist/shared/external-mcp.js";
import { emptyFilm, FILM_BUNDLED_PLUGIN_IDS, FILM_PREINSTALLED_PLUGIN_IDS, LOCAL_TOONFLOW_PUBLISHER } from "../dist/shared/film.js";
import { isPreparedPluginIndex } from "../dist/shared/preinstalled-plugins.js";
import { isolateDesktopArchive } from "./isolated-desktop-archive.mjs";

// Run against the assembled app, before creating installers or publishing it.
export default async function checkPackagedDesktop(context) {
  const { packager, appOutDir, electronPlatformName } = context;
  const resources = packager.getResourcesDir(appOutDir);
  const archive = path.join(resources, "app.asar");
  const appDirectory = packager.info.appDir;
  const metadata = JSON.parse(await readFile(path.join(appDirectory, "package.json"), "utf8"));
  const piVersion = metadata.dependencies["@earendil-works/pi-ai"];
  const patch = await readFile(path.join(appDirectory, metadata.patchedDependencies[`@earendil-works/pi-ai@${piVersion}`]), "utf8");
  const patchedFiles = [...patch.matchAll(/^diff --git .* b\/(\S+\.js)$/gm)].map(match => match[1]);
  assert(patchedFiles.includes("dist/utils/provider-failure.js"), "Pi patch must include the provider failure helper");
  for (const file of patchedFiles) {
    const entry = path.join("node_modules", "@earendil-works", "pi-ai", file);
    const expected = await readFile(path.join(appDirectory, entry));
    assert(extractFile(archive, entry).equals(expected), `Packaged Pi patch differs from the installed dependency: ${file}`);
  }
  const entries = listPackage(archive, {}).map((entry) => entry.replaceAll("\\", "/").replace(/^\/+/, ""));
  const gameEntry = entries.find((entry) =>
    /(?:^|\/)node_modules\/(?:@colyseus|@ohmygame\/(?:game-sdk|games|server))(?:\/|$)/.test(entry) ||
    /(?:^|\/)(?:local-multiplayer\.js|web-game-host\.html|game-recorder\.html)$/.test(entry) ||
    /^dist\/shared\/(?:examples|game-recording|game-tuning|web-game-player)\.js$/.test(entry));
  assert(!gameEntry, `The film package includes a game component: ${gameEntry}`);
  const stageLibrary = path.join(appDirectory, "src", "renderer", "assets", "previs-library");
  const stageFiles = (await readdir(stageLibrary)).filter((name) => /\.(?:glb|webp)$/.test(name));
  assert(stageFiles.some((name) => name.endsWith(".glb")), "The film package needs a 3D model library");
  for (const name of [...stageFiles, "LICENSE.toonflow.txt", "NOTICE.toonflow.md", "source-map.json"]) {
    const { name: stem, ext } = path.parse(name);
    const original = await readFile(path.join(stageLibrary, name));
    const bundled = entries.filter((entry) => entry.startsWith(`dist/renderer/assets/${stem}-`) && entry.endsWith(ext));
    assert(bundled.some((entry) => extractFile(archive, entry).equals(original)), `Missing or changed packaged 3D library file: ${name}`);
  }
  await assert.rejects(access(path.join(resources, "examples")), { code: "ENOENT" }, "The film package includes game examples");
  await assert.rejects(access(path.join(resources, "plugin-ui", "gallery")), { code: "ENOENT" }, "The film package includes plugin gallery examples");
  const preinstalledPluginsDirectory = path.join(resources, "preinstalled-plugins");
  const preinstalled = JSON.parse(await readFile(path.join(preinstalledPluginsDirectory, "index.json"), "utf8"));
  assert(isPreparedPluginIndex(preinstalled), "Packaged film plugin index is invalid");
  assert.deepEqual(preinstalled.plugins.map((plugin) => plugin.pluginId).sort(),
    [...FILM_PREINSTALLED_PLUGIN_IDS].sort(), "Unexpected preinstalled film plugins");
  assert.deepEqual((await readdir(preinstalledPluginsDirectory)).sort(),
    ["index.json", ...preinstalled.plugins.map((plugin) => plugin.artifactFile)].sort(),
    "The film package includes other preinstalled plugin files");
  const skillsDirectory = path.join(resources, "integrations", "skills");
  assert.deepEqual(await readdir(skillsDirectory), ["ohmyfilm-production"], "Unexpected bundled skills");
  const studioSkillDirectory = path.join(skillsDirectory, "ohmyfilm-production");
  const bundledPluginsDirectory = path.join(resources, "integrations", "film-plugins");
  const filmSkillPlugins = FILM_BUNDLED_PLUGIN_IDS.map((id) => id.split("/")[1]);
  assert.deepEqual((await readdir(bundledPluginsDirectory)).sort(), [...filmSkillPlugins].sort(), "Unexpected bundled Skill plugins");
  for (const bundled of [studioSkillDirectory, ...filmSkillPlugins.map((name) => path.join(bundledPluginsDirectory, name))]) {
    const source = path.join(appDirectory, path.relative(resources, bundled));
    for (const entry of await readdir(source, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const original = path.join(entry.parentPath, entry.name);
      const file = path.relative(source, original);
      assert((await readFile(path.join(bundled, file))).equals(await readFile(original)), `Bundled Skill file changed: ${path.basename(bundled)}/${file}`);
    }
  }
  const bundledToonflowPluginsDirectory = path.join(resources, "integrations", "toonflow-plugins");
  const toonflow = await checkToonflowFiles(appDirectory, bundledToonflowPluginsDirectory);
  await assert.rejects(access(path.join(resources, "toonflow-market-downloads")), { code: "ENOENT" }, "The film package includes original Toonflow downloads");
  assert(!entries.some((entry) => /(?:^|\/)toonflow-market-downloads(?:\/|$)/.test(entry)), "The app archive includes original Toonflow downloads");
  for (const file of ["icon.ico", "icon.png", "logo.svg", "startup.html", "startup.css", "startup.js", "startup.webp"]) {
    await access(path.join(resources, "brand", file));
  }

  if (electronPlatformName !== process.platform) {
    console.log("Packaged film files verified; daemon startup requires the target platform.");
    return;
  }
  const ffmpegDirectory = path.join(resources, "app.asar.unpacked", "node_modules", "ffmpeg-static");
  const ffmpegName = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  assert((await stat(path.join(ffmpegDirectory, ffmpegName))).isFile(), "Packaged FFmpeg executable is missing");
  // FFmpeg is distributed under its own license, which must ship beside it.
  // ffmpeg-static names it after the executable, so it is ffmpeg.exe.LICENSE on Windows.
  assert((await stat(path.join(ffmpegDirectory, `${ffmpegName}.LICENSE`))).isFile(), "Packaged FFmpeg license is missing");
  const name = packager.appInfo.productFilename;
  const executable = electronPlatformName === "darwin"
    ? path.join(resources, "..", "MacOS", name)
    : path.join(appOutDir, electronPlatformName === "win32" ? `${name}.exe` : packager.executableName);
  // The next packaging step edits the actual executable. Give Windows a
  // separate image to map, beside the same runtime DLLs and resources.
  const checkExecutable = electronPlatformName === "win32"
    ? path.join(appOutDir, `.ohmyfilm-check-${process.pid}.exe`)
    : executable;
  const directory = await mkdtemp(path.join(tmpdir(), "ohmyfilm-packaged-runtime-"));
  // Keep developer credentials and local app data out of the package check.
  const environment = Object.fromEntries(
    ["PATH", "HOME", "USERPROFILE", "SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR"]
      .filter(key => process.env[key] !== undefined)
      .map(key => [key, process.env[key]]),
  );
  let daemon;
  try {
    if (checkExecutable !== executable) await copyFile(executable, checkExecutable);
    // Starting under release/ can silently load a missing production dependency
    // from the checkout's node_modules. Resolve all app modules from a copy
    // outside the checkout, including native files kept beside the archive.
    const isolatedArchive = await isolateDesktopArchive(archive, directory);
    daemon = await startDaemon({
      executable: checkExecutable,
      daemonEntry: path.join(isolatedArchive, "dist", "daemon", "server.js"),
      dataDirectory: path.join(directory, "data"),
      piAgentDirectory: path.join(directory, "pi-agent"),
      token: "packaged-runtime-check",
      allowedOrigins: [],
      environment,
      runtimeBin: path.join(resources, "runtime", "node", ...(electronPlatformName === "win32" ? [] : ["bin"])),
      bundledPluginsDirectory,
      bundledToonflowPluginsDirectory,
      preinstalledPluginsDirectory,
      externalSkillDirectory: studioSkillDirectory,
      healthTimeoutMs: 30_000,
    });
    const unauthorized = await fetch(`${daemon.runtime.url}/projects`, { signal: AbortSignal.timeout(5_000) });
    assert.equal(unauthorized.status, 401, "Packaged daemon must require authentication");
    const request = (route, options = {}) => fetch(`${daemon.runtime.url}${route}`, {
      ...options,
      headers: { authorization: `Bearer ${daemon.runtime.token}`, ...options.headers },
      signal: AbortSignal.timeout(5_000),
    });
    const response = await request("/projects");
    assert.equal(response.status, 200, "Packaged daemon must serve the projects API");
    assert.deepEqual(await response.json(), [], "Package check must use an empty isolated workspace");
    const created = await request("/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Package check", type: "film" }),
    });
    assert.equal(created.status, 201, `Packaged daemon could not create a film: ${created.status}`);
    const project = await created.json();
    assert.equal(project.type, "film");
    const film = await request(`/projects/${project.id}/film`);
    assert.equal(film.status, 200, "Packaged daemon must serve the film API");
    assert.deepEqual(await film.json(), emptyFilm(), "A new packaged film project should start with an empty film");
    const installed = await request("/plugin-store/plugins?locale=zh-CN");
    assert.equal(installed.status, 200, "Packaged daemon must list installed plugins");
    const skillPlugins = (await installed.json()).filter((plugin) => plugin.bundled);
    const availableIds = preferredStudioSkillPluginIds([...FILM_BUNDLED_PLUGIN_IDS, ...toonflow.keys()]);
    assert.deepEqual(skillPlugins.map(({ id }) => id).sort(), [...availableIds].sort(), "Packaged catalog must list the native and Toonflow Skill plugins after deduplication");
    for (const plugin of skillPlugins) {
      assert.deepEqual(plugin.capabilities, [], "Built-in Skill plugins must not request permissions");
      assert.deepEqual(plugin.appliesTo, ["film"], "Built-in Skill plugins must target film projects");
    }
    for (const slug of ["script-writing-studio", "workflow-batch-generate-node", "workflow-shanmao-batch-generate"]) {
      const id = `${LOCAL_TOONFLOW_PUBLISHER}/${slug}`;
      const skill = await request(`/plugins/${encodeURIComponent(id)}/skill-content?${new URLSearchParams({ id: toonflow.get(id).skill, locale: "zh-CN" })}`);
      assert.equal(skill.status, 200, `Packaged Toonflow Skill ${id} must be readable by ID`);
      assert.match((await skill.json()).content, /\p{Script=Han}/u, `Packaged Toonflow Skill ${id} must serve its Chinese guide`);
    }
    const projectPlugins = await request(`/projects/${project.id}/plugins`);
    assert.equal(projectPlugins.status, 200, "Packaged daemon must resolve the film project's plugins");
    const activeIds = (await projectPlugins.json()).plugins.filter(({ status }) => status === "active").map(({ id }) => id);
    for (const id of FILM_BUNDLED_PLUGIN_IDS.filter((id) => availableIds.has(id))) {
      assert(activeIds.includes(id), `${id} must be ready in a new film project`);
    }
    const composer = await request("/composer/capabilities");
    assert.equal(composer.status, 200, "Packaged daemon must load the composer Skill catalog");
    const skills = (await composer.json()).skills.map(({ name }) => name);
    const nativeSkills = FILM_BUNDLED_PLUGIN_IDS.filter((id) => availableIds.has(id)).map((id) => id.split("/")[1]);
    for (const name of [...nativeSkills, "film-rough-cut", "film-canvas", "film-story-adaptation", "film-episodic-production"]) {
      assert(skills.includes(name), `${name} must be available to the composer`);
    }
    const retiredRoute = await request("/examples");
    assert.equal(retiredRoute.status, 404, "The film package must exclude the game examples API");
    const handshake = await externalMcpHandshake(checkExecutable, path.join(isolatedArchive, "dist", "desktop", "external-mcp-main.js"), path.join(directory, "data"), environment);
    assert.equal(handshake.result?.serverInfo?.name, EXTERNAL_MCP_SERVER_NAME, "Packaged MCP launcher must answer from the app archive");
    console.log("Packaged film files, 62 Toonflow adapters, daemon startup, film API, film Skills and MCP launcher passed.");
  } finally {
    await daemon?.stop();
    if (checkExecutable !== executable) await removeProbeExecutable(checkExecutable);
    await rm(directory, { recursive: true, force: true });
  }
}

async function checkToonflowFiles(appDirectory, bundled) {
  const source = path.join(appDirectory, "integrations", "toonflow-plugins");
  const originals = await regularFiles(source);
  assert(originals.includes("NOTICE.md"), "Bundled Toonflow adapters need their attribution notice");
  const copied = await regularFiles(bundled);
  assert.deepEqual(copied, originals, "The installer must copy exactly the tracked Toonflow adapter files");
  for (const file of originals) {
    assert(file === "NOTICE.md" || /^(?:skills|workflows)\/[^/]+\/(?:\.ohmygame-plugin\/plugin\.json|locales\/(?:en|zh-CN)\.json|(?:README|NOTICE)\.md|LICENSE(?:\.md|\.txt|-Toonflow)?|skills\/.*(?:\.(?:md|txt|json)|\/LICENSE(?:-Toonflow)?))$/.test(file),
      `Unexpected Toonflow adapter resource: ${file}`);
    assert(!/(?:^|\/)(?:node_modules|dist|runtime|scripts)(?:\/|$)|\/skills\/.*\/(?:package|plugin|team)\.json$/.test(file), `Toonflow adapter contains a runtime file: ${file}`);
    assert((await readFile(path.join(bundled, file))).equals(await readFile(path.join(source, file))), `Bundled Toonflow file changed: ${file}`);
  }
  const adapters = new Map();
  for (const [group, count] of [["skills", 26], ["workflows", 36]]) {
    const folders = await readdir(path.join(bundled, group));
    assert.equal(folders.length, count, `Unexpected number of packaged Toonflow ${group}`);
    for (const slug of folders) {
      const root = path.join(bundled, group, slug);
      const manifest = JSON.parse(await readFile(path.join(root, ".ohmygame-plugin", "plugin.json"), "utf8"));
      assert.equal(manifest.id, `${LOCAL_TOONFLOW_PUBLISHER}/${slug}`, "Bundled Toonflow adapter must keep its existing plugin ID");
      assert(!adapters.has(manifest.id), `Duplicate bundled Toonflow adapter: ${manifest.id}`);
      assert.deepEqual(manifest.appliesTo, ["film"], `${manifest.id} must target film projects`);
      assert.deepEqual(manifest.contributes, { skills: "./skills/" }, `${manifest.id} may contribute Skills only`);
      for (const field of ["entrypoints", "capabilities", "ui", "projectFiles"]) {
        assert.equal(manifest[field], undefined, `${manifest.id} cannot contain ${field}`);
      }
      const skill = `skills/${slug}/SKILL.md`;
      for (const file of [skill, `skills/${slug}/SKILL.zh-CN.md`, "locales/en.json", "locales/zh-CN.json"]) await access(path.join(root, file));
      adapters.set(manifest.id, { skill });
    }
  }
  return adapters;
}

async function regularFiles(root) {
  const files = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    assert(entry.isFile(), `Unexpected linked or special file under ${root}: ${entry.name}`);
    files.push(path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
  }
  return files.sort();
}

async function removeProbeExecutable(file) {
  for (let attempt = 0; ; attempt++) {
    try { await rm(file, { force: true }); return; }
    catch (error) {
      if (attempt === 10 || !["EBUSY", "EPERM"].includes(error?.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

/** Runs the launcher the way Claude Code and Codex do and reads its answer to `initialize`. */
function externalMcpHandshake(executable, entry, dataDirectory, environment) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [entry, "--data-dir", dataDirectory], {
      env: { ...environment, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const timer = setTimeout(() => { child.kill(); reject(new Error("The MCP launcher did not answer and exit")); }, 15_000);
    let output = "";
    let response;
    child.stdout.on("data", (chunk) => {
      if (response) return;
      output += chunk;
      const line = output.split("\n").find((item) => item.trim());
      if (!line || !output.includes("\n")) return;
      child.stdin.end();
      try { response = JSON.parse(line); } catch (error) { clearTimeout(timer); child.kill(); reject(error); }
    });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && response) resolve(response);
      else reject(new Error(`The MCP launcher exited before completing its handshake (${code})`));
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } })}\n`);
  });
}
