import i18next from "i18next";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AssetsView,
  workspaceFileTree,
  workspacePathAfterChange,
} from "../src/renderer/coding-workspace.js";
import { workspaceLanguage } from "../src/renderer/highlighted-code.js";
import { filterAssets } from "../src/renderer/asset-browser.js";
import { WorkspaceEpisodePreview } from "../src/renderer/workspace-episode-preview.js";
import { previewHtml } from "../src/renderer/workspace-html-preview.js";

describe("coding workspace", () => {
  const previousLanguage = i18next.language;
  beforeAll(async () => { await i18next.changeLanguage("en"); });
  afterAll(async () => { await i18next.changeLanguage(previousLanguage); });

  it("offers episode navigation on complete numbered screenplays and preserves the original preview", () => {
    const script = { path: "show.fountain", content: "EPISODE 1\nEXT. FIELD – DAY\n\n第2集：结尾\nINT. HOME – NIGHT", size: 86, binary: false };
    const preview = (file: typeof script & { truncated?: boolean }) => renderToStaticMarkup(createElement(WorkspaceEpisodePreview, { file, children: "Original preview" }));
    expect(preview(script)).toContain('aria-label="Script episodes"');
    expect(preview(script)).toContain("Full script");
    expect(preview(script)).toContain("Original preview");
    expect(preview({ ...script, truncated: true })).toBe("Original preview");
    expect(preview({ ...script, path: "notes.log" })).toBe("Original preview");
  });

  it("previews project HTML with local styles and raster assets under a restrictive document policy", async () => {
    const resources: string[] = [];
    const html = await previewHtml("reports/index.htm", `<html><head>
      <base href="https://example.com/"><meta http-equiv="refresh" content="1;url=https://example.com/">
      <link rel="stylesheet" href="review.css"><script>fetch('https://example.com')</script></head><body>
      <h1>Daily review</h1><img onerror="danger()" src="../stills/shot%201.png" srcset="https://example.com/test.png">
      <img src="../../private.png"><img src="https://example.com/remote.jpg"><a href="https://example.com/">outside</a>
      <form action="/submit"><input></form><iframe srcdoc="blocked"></iframe></body></html>`, async (file, type) => {
      resources.push(file);
      return type === "style" ? "h1 { color: navy; }" : "data:image/png;base64,b3A=";
    });
    expect(resources.sort()).toEqual(["reports/review.css", "stills/shot 1.png"]);
    expect(html).toContain("<h1>Daily review</h1>");
    expect(html).toContain("<style>h1 { color: navy; }</style>");
    expect(html).toContain('src="data:image/png;base64,b3A="');
    expect(html).toContain("default-src 'none'; script-src 'none'");
    expect(html).not.toMatch(/example\.com|srcset|<script|onerror|<form|<iframe|<base/);
  });

  it("browses project assets as Library tiles with the source and use filters, without file mutation menus", () => {
    const html = renderToStaticMarkup(createElement(AssetsView, {
      projectId: "project", files: [
        { path: "hero.png", size: 3, mediaType: "image", origin: "generated", purpose: "asset", prompt: "A long generation prompt" },
        { path: "theme.mp3", size: 4, mediaType: "audio", origin: "uploaded", purpose: "reference" },
      ],
      loading: false, revision: 0, onShowInCode: () => undefined,
    }));
    expect(html).toContain('aria-label="Source"');
    expect(html).toContain('aria-label="Use"');
    expect(html).toContain('<span class="ui-media-name-text">hero.png</span>');
    // Mixed kinds and sources: each tile names its own.
    expect(html).toContain("Image · Generated");
    expect(html).toContain("Audio · Reference");
    expect(html).not.toContain("Asset actions");
    expect(html).not.toContain("Save to Library");
    expect(html).not.toContain("Rename");
    expect(html).not.toContain("Delete");
  });

  it("leaves out kind tabs, filters and tile details that every asset shares", () => {
    const html = renderToStaticMarkup(createElement(AssetsView, {
      projectId: "project", files: [
        { path: "hero.png", size: 3, mediaType: "image" },
        { path: "map.png", size: 4, mediaType: "image" },
      ],
      loading: false, revision: 0, onShowInCode: () => undefined,
    }));
    expect(html).not.toContain('aria-label="Media types"');
    expect(html).not.toContain('aria-label="Source"');
    expect(html).not.toContain('aria-label="Use"');
    expect(html).toContain('aria-label="Date modified"');
    expect(html).not.toContain("Image ·");
    expect(html).not.toContain("Project file");
  });

  it("combines project source, use, media and search filters and includes references by default", () => {
    const files = [
      { path: "hero.png", size: 3, mediaType: "image" as const, origin: "generated" as const, purpose: "asset" as const },
      { path: "reference.png", size: 4, mediaType: "image" as const, origin: "uploaded" as const, purpose: "reference" as const },
      { path: "music.mp3", size: 5, mediaType: "audio" as const },
    ];
    expect(filterAssets(files, "all", "")).toEqual(files);
    expect(filterAssets(files, "image", "REF", { origin: "uploaded", purpose: "reference" })).toEqual([files[1]]);
    expect(filterAssets(files, "all", "", { origin: "workspace", purpose: "asset" })).toEqual([files[2]]);
    expect(filterAssets(files, "audio", "", { origin: "generated" })).toEqual([]);
  });

  it("filters project assets by when they last changed", () => {
    const now = Date.parse("2026-11-09T12:00:00Z");
    const recent = { path: "recent.png", size: 1, mediaType: "image" as const, modifiedAt: "2026-11-08T12:00:00Z" };
    const old = { path: "old.png", size: 1, mediaType: "image" as const, modifiedAt: "2026-09-01T12:00:00Z" };
    expect(filterAssets([recent, old], "all", "", { period: "week" }, now)).toEqual([recent]);
    expect(filterAssets([recent, old], "all", "", { period: "all" }, now)).toEqual([recent, old]);
  });

  it("keeps selection attached to renamed files/folders and clears deleted paths", () => {
    expect(workspacePathAfterChange("art/hero.png", { from: "art", to: "media" })).toBe("media/hero.png");
    expect(workspacePathAfterChange("art/hero.png", { from: "art" })).toBeUndefined();
    expect(workspacePathAfterChange("artwork/hero.png", { from: "art" })).toBe("artwork/hero.png");
    expect(workspacePathAfterChange(undefined, { to: "src/new.ts" })).toBe("src/new.ts");
    expect(workspacePathAfterChange("src/main.ts", {})).toBe("src/main.ts");
  });

});

describe("workspace file tree", () => {
  it("groups flat workspace paths into sorted folders", () => {
    expect(
      workspaceFileTree([
        { path: "src/styles.css", size: 1 },
        { path: "package.json", size: 1 },
        { path: "src/components/app.tsx", size: 1 },
        { path: "src/main.ts", size: 1 },
      ]),
    ).toEqual([
      {
        id: "src",
        name: "src",
        children: [
          {
            id: "src/components",
            name: "components",
            children: [
              {
                id: "src/components/app.tsx",
                name: "app.tsx",
                path: "src/components/app.tsx",
              },
            ],
          },
          { id: "src/main.ts", name: "main.ts", path: "src/main.ts" },
          { id: "src/styles.css", name: "styles.css", path: "src/styles.css" },
        ],
      },
      { id: "package.json", name: "package.json", path: "package.json" },
    ]);
  });

  it("returns an empty tree for an empty workspace", () => {
    expect(workspaceFileTree([])).toEqual([]);
  });

  it("keeps explicit empty directories in the workspace tree", () => {
    expect(workspaceFileTree([{ path: "assets/empty", size: 0, directory: true }])).toEqual([{
      id: "assets",
      name: "assets",
      children: [{ id: "assets/empty", name: "empty", directory: true, children: [] }],
    }]);
  });
});

describe("workspace language", () => {
  it("maps common code extensions and leaves unknown files as plain text", () => {
    expect(workspaceLanguage("src/app.tsx")).toBe("tsx");
    expect(workspaceLanguage("styles.css")).toBe("css");
    expect(workspaceLanguage("README.md")).toBe("markdown");
    expect(workspaceLanguage("data.bin")).toBeUndefined();
  });
});
