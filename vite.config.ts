/// <reference types="vitest/config" />
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import react from "@vitejs/plugin-react";
import { defaultClientConditions, defaultServerConditions, defineConfig, type Plugin } from "vite";
import { parseChangelog } from "./src/shared/changelog.js";
import { STAGE_LIBRARY_NOTICES } from "./src/shared/film-stage-library.js";
import { canvasValidatorPlugin } from "./scripts/canvas-validator-plugin.js";

const packageJson = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
};
// Release builds upload hidden source maps to Sentry and delete them, so packages never ship them.
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN?.trim();

function previsLibraryPlugin(): Plugin {
  return {
    name: "ohmyfilm-previs-library",
    apply: "build",
    buildStart() {
      const source = new URL("./src/renderer/assets/previs-library/", import.meta.url);
      const files = readdirSync(source, { withFileTypes: true }).filter((file) => file.isFile() &&
        (/\.(?:glb|webp)$/.test(file.name) || file.name === "catalog.json" || STAGE_LIBRARY_NOTICES.some((name) => name === file.name)));
      for (const { name } of files) {
        // The renderer and daemon load the same immutable bytes from the app archive.
        this.emitFile({ type: "asset", fileName: `previs-library/${name}`, source: readFileSync(new URL(name, source)) });
      }
    },
  };
}

export default defineConfig({
  base: "./",
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
    __APP_CHANGELOG__: JSON.stringify(parseChangelog(readFileSync(new URL("./CHANGELOG.md", import.meta.url), "utf8"))),
  },
  // Workspace packages resolve to their TypeScript sources in development and tests.
  resolve: { conditions: ["ohmygame-source", ...defaultClientConditions] },
  ssr: { resolve: { conditions: ["ohmygame-source", ...defaultServerConditions] } },
  plugins: [
    previsLibraryPlugin(),
    canvasValidatorPlugin(),
    react(),
    sentryAuthToken
      ? sentryVitePlugin({
          org: "whitetower-hk-limited",
          project: "ohmygame",
          authToken: sentryAuthToken,
          telemetry: false,
          // Matches the release @sentry/electron reports by default.
          release: { name: `${packageJson.name}@${packageJson.version}`, inject: false },
          sourcemaps: { filesToDeleteAfterUpload: ["dist/renderer/**/*.map"] },
        })
      : undefined,
  ],
  build: {
    outDir: "dist/renderer",
    emptyOutDir: true,
    sourcemap: sentryAuthToken ? "hidden" : false,
    rolldownOptions: {
      input: ["index.html", "film-stage-render.html"].map((file) => path.resolve(import.meta.dirname, file)),
    },
  },
  test: {
    include: ["test/**/*.test.{ts,tsx}"],
    setupFiles: ["test/provider-environment.ts", "test/dom-environment.ts"],
    // Real compiler builds and grammar initialization need bounded parallelism on Bun.
    maxWorkers: 4,
    // Playable build tests run real esbuild/vite builds and exceed the 5s default under parallel load.
    testTimeout: 30_000,
    // Polls that wait for spawned processes need more than the 1s default under parallel load.
    expect: { poll: { timeout: 10_000 } },
  },
  optimizeDeps: {
    // Only a lazy import reaches model-viewer, so the startup scan misses it and the mid-session re-optimize can leave the dev server answering 504.
    include: ["@google/model-viewer"],
  },
  server: {
    strictPort: true,
    watch: { ignored: ["**/.data/**", "**/dist/**"] },
    proxy: {
      "/api": {
        target: "http://127.0.0.1:43110",
        changeOrigin: false,
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
    },
  },
});
