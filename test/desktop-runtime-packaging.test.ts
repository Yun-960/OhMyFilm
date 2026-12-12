import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createPackage, extractFile } from "@electron/asar";
import type { Configuration } from "app-builder-lib";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { indexPluginPackage } from "../src/daemon/plugin-index.js";
import { FILM_BUNDLED_PLUGIN_IDS, LOCAL_TOONFLOW_PUBLISHER } from "../src/shared/film.js";

const { isolateDesktopArchive } = await import(
  pathToFileURL(path.resolve("scripts/isolated-desktop-archive.mjs")).href
);

const require = createRequire(import.meta.url);
const {
  copyFiles,
  getFileMatchers,
} = require("app-builder-lib/out/fileMatcher.js");

describe("desktop runtime packaging", () => {
  it("does not resolve missing packaged dependencies from the build checkout", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "ohmygame-isolated-archive-"));
    try {
      const checkout = path.join(directory, "checkout");
      const dependency = path.join(checkout, "node_modules", "missing-packaged-dependency");
      await mkdir(dependency, { recursive: true });
      await writeFile(path.join(dependency, "package.json"), JSON.stringify({ name: "missing-packaged-dependency", main: "index.js" }));
      await writeFile(path.join(dependency, "index.js"), "module.exports = 1;");
      const app = path.join(checkout, "release", "resources");
      await mkdir(app, { recursive: true });
      const source = path.join(directory, "archive-source");
      await mkdir(source);
      await writeFile(path.join(source, "package.json"), '{"name":"packaged-fixture"}');
      const archive = path.join(app, "app.asar");
      await createPackage(source, archive);
      await vi.waitFor(() => expect(extractFile(archive, "package.json").toString()).toContain("packaged-fixture"));
      const entry = path.join("dist", "daemon", "server.js");
      const resolved = createRequire(path.join(archive, entry)).resolve("missing-packaged-dependency");
      expect(await realpath(resolved)).toBe(await realpath(path.join(dependency, "index.js")));

      const isolated = await isolateDesktopArchive(archive, path.join(directory, "isolated"));
      expect(extractFile(isolated, "package.json").toString()).toContain("packaged-fixture");
      expect(() => createRequire(path.join(isolated, entry)).resolve("missing-packaged-dependency")).toThrow(/Cannot find module/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps unpacked runtime files beside the isolated archive", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "ohmygame-unpacked-archive-"));
    try {
      const archive = path.join(directory, "app.asar");
      await writeFile(archive, "archive fixture");
      const relative = path.join("node_modules", "fixture", "native.node");
      const native = path.join(`${archive}.unpacked`, relative);
      await mkdir(path.dirname(native), { recursive: true });
      await writeFile(native, "native fixture");

      const isolated = await isolateDesktopArchive(archive, path.join(directory, "isolated"));
      expect(await readFile(isolated, "utf8")).toBe("archive fixture");
      expect(await readFile(path.join(`${isolated}.unpacked`, relative), "utf8")).toBe("native fixture");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("ships the reviewed film Skill packages with their licenses and no runtime capabilities", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "ohmyfilm-bundled-skills-"));
    try {
      const config = parse(await readFile("electron-builder.yml", "utf8")) as Configuration;
      const source = path.resolve("integrations", "film-plugins");
      const matchers = getFileMatchers(config, "extraResources", directory, {
        defaultSrc: process.cwd(),
        macroExpander: (value: string) => value,
        customBuildOptions: {},
        globalOutDir: path.join(directory, "release"),
      }).filter((matcher: { from: string }) => matcher.from === source);
      expect(matchers).toHaveLength(1);
      await copyFiles(matchers);
      const bundled = path.join(directory, "integrations", "film-plugins");
      expect((await readdir(bundled)).sort()).toEqual(FILM_BUNDLED_PLUGIN_IDS.map((id) => id.split("/")[1]).sort());
      const expectedSkills: Record<string, string[]> = {
        "film-3d-director": ["film-3d-director"],
        "film-asset-management": ["film-asset-management"],
        "film-audio-generation": ["film-audio-generation"],
        "film-comic-production": ["film-comic-production"],
        "film-ffmpeg-media": ["film-ffmpeg-media"],
        "film-frame-analysis": ["film-frame-analysis"],
        "film-image-generation": ["film-image-generation"],
        "film-screenwriting": ["film-episodic-production", "film-screenwriting", "film-story-adaptation"],
        "film-storyboard": ["film-storyboard"],
        "film-video-direction": ["film-rough-cut", "film-video-direction"],
        "film-video-generation": ["film-video-generation"],
        "film-workspace-tools": ["film-canvas", "film-workspace-tools"],
      };
      for (const id of FILM_BUNDLED_PLUGIN_IDS) {
        const name = id.split("/")[1]!;
        const root = path.join(bundled, name);
        const checked = await indexPluginPackage(root);
        expect(checked).toMatchObject({ ok: true, entry: { id, manifest: { appliesTo: ["film"], contributes: { skills: "./skills/" } } } });
        if (!checked.ok) throw new Error(`Invalid bundled film Skill plugin ${id}`);
        expect(checked.entry.manifest.capabilities).toBeUndefined();
        expect(checked.entry.manifest.entrypoints).toBeUndefined();
        expect(checked.entry.skills.map((skill) => skill.name).sort()).toEqual(expectedSkills[name]);
        const sourceRoot = path.join(source, name);
        for (const entry of await readdir(sourceRoot, { recursive: true, withFileTypes: true })) {
          if (!entry.isFile()) continue;
          const original = path.join(entry.parentPath, entry.name);
          expect(await readFile(path.join(root, path.relative(sourceRoot, original)), "utf8")).toBe(await readFile(original, "utf8"));
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("ships all 62 tracked Toonflow adapters with only their static package files", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "ohmyfilm-toonflow-packaging-"));
    try {
      const config = parse(await readFile("electron-builder.yml", "utf8")) as Configuration;
      const source = path.resolve("integrations", "toonflow-plugins");
      const matchers = getFileMatchers(config, "extraResources", directory, {
        defaultSrc: process.cwd(),
        macroExpander: (value: string) => value,
        customBuildOptions: {},
        globalOutDir: path.join(directory, "release"),
      }).filter((matcher: { from: string }) => matcher.from === source);
      expect(matchers).toHaveLength(1);
      await copyFiles(matchers);
      const bundled = path.join(directory, "integrations", "toonflow-plugins");
      const files = async (root: string) => (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
        .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name))).sort();
      const original = await files(source);
      expect(original).toContain("NOTICE.md");
      expect(await files(bundled)).toEqual(original);
      for (const file of original) expect(await readFile(path.join(bundled, file))).toEqual(await readFile(path.join(source, file)));
      for (const [group, count] of [["skills", 26], ["workflows", 36]] as const) {
        const roots = await readdir(path.join(bundled, group));
        expect(roots).toHaveLength(count);
        for (const slug of roots) {
          const checked = await indexPluginPackage(path.join(bundled, group, slug));
          expect(checked).toMatchObject({ ok: true, entry: {
            id: `${LOCAL_TOONFLOW_PUBLISHER}/${slug}`,
            manifest: { appliesTo: ["film"], contributes: { skills: "./skills/" } },
            skills: [{ name: slug }],
          } });
          if (!checked.ok) throw new Error(`Invalid packaged Toonflow adapter ${slug}`);
          expect(checked.entry.manifest.entrypoints).toBeUndefined();
          expect(checked.entry.manifest.capabilities).toBeUndefined();
          expect(checked.entry.strings["zh-CN"]?.[`skill.${slug}.description`]).toMatch(/\p{Script=Han}/u);
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("ships the film daemon without obsolete renderer entries or multiplayer assets", async () => {
    const film = "dist/daemon/film-routes.js";
    const gameFiles = ["dist/multiplayer-sdk/resources.json", "web-game-host.html"];
    const directory = await mkdtemp(path.join(tmpdir(), "ohmygame-runtime-packaging-"));
    try {
      const config = parse(await readFile("electron-builder.yml", "utf8")) as Configuration;
      expect(config.appId).toBe("ai.ohmyfilm.desktop");
      expect(config.productName).toBe("OhMyFilm");
      expect(config.publish).toBeNull();
      for (const file of [film, ...gameFiles]) {
        await mkdir(path.dirname(path.join(directory, file)), { recursive: true });
        await writeFile(path.join(directory, file), file);
      }
      const destination = path.join(directory, "app");
      const matchers = getFileMatchers(config, "files", destination, {
        defaultSrc: directory,
        macroExpander: (value: string) => value,
        customBuildOptions: {},
        globalOutDir: path.join(directory, "release"),
      });
      await copyFiles(matchers.filter((matcher: { from: string }) => matcher.from === directory));
      expect(await readFile(path.join(destination, film), "utf8")).toBe(film);
      for (const file of gameFiles) {
        await expect(readFile(path.join(destination, file), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      }
      const archive = path.join(directory, "app.asar");
      await createPackage(destination, archive);
      // ASAR's promise can resolve before its output stream has finished writing.
      await vi.waitFor(() => {
        // ASAR looks files up by the system's path separators.
        expect(extractFile(archive, path.join(...film.split("/"))).toString()).toBe(film);
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    [
      "win",
      [
        "node.exe",
        "npm.cmd",
        "node_modules/npm/bin/npm-cli.js",
        "node_modules/npm/bin/npm-prefix.js",
        "node_modules/npm/node_modules/semver/package.json",
        "node_modules/corepack/dist/corepack.js",
      ],
    ],
    [
      "mac",
      [
        "bin/node",
        "bin/npm",
        "lib/node_modules/npm/bin/npm-cli.js",
        "lib/node_modules/npm/node_modules/semver/package.json",
        "lib/node_modules/corepack/dist/corepack.js",
      ],
    ],
  ] as const)(
    "preserves the %s runtime without copying other build files",
    async (platform, files) => {
      const directory = await mkdtemp(
        path.join(tmpdir(), "ohmygame-packaging-"),
      );
      try {
        const config = parse(
          await readFile("electron-builder.yml", "utf8"),
        ) as Configuration;
        const runtimeFiles = [...files, ".ohmygame-node-version"];
        const sharedFiles = {
          "integrations/skills/ohmyfilm-production/SKILL.md":
            "integrations/skills/ohmyfilm-production/SKILL.md",
          "integrations/toonflow-plugins/NOTICE.md":
            "integrations/toonflow-plugins/NOTICE.md",
          "integrations/toonflow-plugins/skills/fixture/skills/fixture/references/template.json":
            "integrations/toonflow-plugins/skills/fixture/skills/fixture/references/template.json",
          ".runtime/film-plugins/skill.txt":
            "preinstalled-plugins/skill.txt",
          ".runtime/desktop-config.json": "desktop-config.json",
          "build/startup.html": "brand/startup.html",
          "build/startup.webp": "brand/startup.webp",
          "build/logo.svg": "brand/logo.svg",
          "packages/plugin-ui/index.js": "plugin-ui/index.js",
        };
        const sourceFiles = [
          ...runtimeFiles.map((file) => `.runtime/node/${file}`),
          ...Object.keys(sharedFiles),
          ".runtime/node-archive.zip",
          ".runtime/toonflow-market-downloads/verified/original.zip",
          ".runtime/toonflow-plugins/skills/fixture/skills/fixture/SKILL.md",
          "integrations/toonflow-plugins/skills/fixture/skills/fixture/source.tool.js",
          "integrations/toonflow-plugins/skills/fixture/skills/fixture/package.json",
          "integrations/toonflow-plugins/skills/fixture/skills/fixture/scripts/deployment.json",
          "integrations/skills/ohmygame-studio/SKILL.md",
          "packages/plugin-ui/gallery/index.html",
          ".runtime/examples/pond/files/index.html",
          "resources/examples/catalog.json",
          "resources/examples/pond/cover.webp",
          "resources/examples/pond/files/index.html",
          "resources/examples/pond/play/index.html",
          "plugins/obsolete.txt",
          ".runtime/preinstalled-plugins/godot.zip",
          ".runtime/preinstalled-plugin-sources/godot/native/godot.mjs",
          ".runtime/typebox/index.mjs",
        ];
        for (const file of sourceFiles) {
          const target = path.join(directory, file);
          await mkdir(path.dirname(target), { recursive: true });
          await writeFile(target, file);
        }
        const resources = path.join(directory, "assembled", "resources");
        await copyFiles(
          getFileMatchers(config, "extraResources", resources, {
            defaultSrc: directory,
            macroExpander: (value: string) => value,
            customBuildOptions: config[platform] ?? {},
            globalOutDir: path.join(directory, "release"),
          }),
        );
        for (const file of runtimeFiles) {
          expect(
            await readFile(path.join(resources, "runtime/node", file), "utf8"),
          ).toBe(`.runtime/node/${file}`);
        }
        for (const [source, destination] of Object.entries(sharedFiles)) {
          expect(
            await readFile(path.join(resources, destination), "utf8"),
          ).toBe(source);
        }
        expect(await readdir(resources)).not.toContain("plugins");
        expect(await readdir(path.join(resources, "integrations", "skills"))).toEqual(["ohmyfilm-production"]);
        const toonflow = path.join(resources, "integrations", "toonflow-plugins");
        expect(await readdir(path.join(toonflow, "skills", "fixture", "skills", "fixture"))).toEqual(["references"]);
        expect(await readdir(resources)).not.toContain("toonflow-market-downloads");
        expect(await readdir(path.join(resources, "plugin-ui"))).not.toContain("gallery");
        expect(await readdir(resources)).not.toContain("preinstalled-plugin-sources");
        expect(await readdir(resources)).not.toContain("examples");
        expect(await readdir(path.join(resources, "preinstalled-plugins"))).toEqual(["skill.txt"]);
        expect(await readdir(path.join(resources, "runtime"))).toEqual([
          "node",
        ]);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
});
