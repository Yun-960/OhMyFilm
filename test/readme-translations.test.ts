import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const LANGUAGE_LINKS = new Set([
  "README.md",
  "README.zh-CN.md",
  "README.ja.md",
]);

async function readme(name: string): Promise<string> {
  return readFile(new URL(`../${name}`, import.meta.url), "utf8");
}

function sharedContent(markdown: string): string {
  return markdown.replace(/<!--[\s\S]*?-->/g, "");
}

function headingLevels(markdown: string): string[] {
  return (
    sharedContent(markdown)
      .replace(/```[\s\S]*?```/g, "")
      .match(/^#{2,6} /gm) ?? []
  );
}

function links(markdown: string): string[] {
  const text = sharedContent(markdown);
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)]
    .map((match) => match[1]!)
    .filter((target) => !target.startsWith("#") && !LANGUAGE_LINKS.has(target));
}

/** GitHub's heading anchors: lowercase, punctuation removed, spaces become hyphens. */
function anchor(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");
}

function brokenAnchors(markdown: string): string[] {
  const anchors = new Set(
    (sharedContent(markdown).match(/^#{1,6} .+$/gm) ?? []).map((line) =>
      anchor(line.replace(/^#+ /, "")),
    ),
  );
  return [...markdown.matchAll(/(?:href="|\]\()#([^")]+)/g)]
    .map((match) => match[1]!)
    .filter((target) => !anchors.has(target));
}

describe("README translations", () => {
  it("keeps the Chinese and Japanese READMEs aligned with the English source", async () => {
    const [english, chinese, japanese] = await Promise.all([
      readme("README.md"),
      readme("README.zh-CN.md"),
      readme("README.ja.md"),
    ]);
    expect(headingLevels(chinese)).toEqual(headingLevels(english));
    expect(links(chinese)).toEqual(links(english));
    expect(headingLevels(japanese)).toEqual(headingLevels(english));
    expect(links(japanese)).toEqual(links(english));
  });

  it("links each README to the other languages", async () => {
    const [english, chinese, japanese] = await Promise.all([
      readme("README.md"),
      readme("README.zh-CN.md"),
      readme("README.ja.md"),
    ]);
    expect(english).toContain('[简体中文](README.zh-CN.md)');
    expect(english).toContain('[日本語](README.ja.md)');
    expect(chinese).toContain('[English](README.md)');
    expect(chinese).toContain('[日本語](README.ja.md)');
    expect(japanese).toContain('[English](README.md)');
    expect(japanese).toContain('[简体中文](README.zh-CN.md)');
  });

  it("points in-page links at existing headings", async () => {
    const [english, chinese, japanese] = await Promise.all([
      readme("README.md"),
      readme("README.zh-CN.md"),
      readme("README.ja.md"),
    ]);
    expect(brokenAnchors(english)).toEqual([]);
    expect(brokenAnchors(chinese)).toEqual([]);
    expect(brokenAnchors(japanese)).toEqual([]);
  });
});
