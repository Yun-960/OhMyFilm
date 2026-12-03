import { createHash } from "node:crypto";
import fs from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import yauzl, { type Entry } from "yauzl";
import { createPluginArchive } from "../src/daemon/plugin-archive.js";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("plugin archives", () => {
  it("creates identical ZIPs in different time zones", async () => {
    const source = await mkdtemp(path.join(tmpdir(), "ohmygame-archive-"));
    await writeFile(path.join(source, "example.txt"), "same content");
    const originalTimeZone = process.env.TZ;

    try {
      process.env.TZ = "UTC";
      const utc = await createPluginArchive(source);
      process.env.TZ = "Asia/Shanghai";
      const shanghai = await createPluginArchive(source);
      expect(shanghai).toEqual(utc);
    } finally {
      if (originalTimeZone === undefined) delete process.env.TZ;
      else process.env.TZ = originalTimeZone;
    }
  });

  it("creates identical Plugin ZIPs from different file modes", async () => {
    const source = await mkdtemp(path.join(tmpdir(), "ohmygame-archive-mode-"));
    await writeFile(path.join(source, "example.txt"), "same content");

    expect(await archiveWithMode(source, 0o100666)).toEqual(
      await archiveWithMode(source, 0o100644),
    );
  });

  it("stores Plugin ZIP entries so the bytes do not depend on zlib", async () => {
    const source = await mkdtemp(path.join(tmpdir(), "ohmygame-archive-stored-"));
    await mkdir(path.join(source, "skills"));
    await writeFile(path.join(source, "example.txt"), "same content ".repeat(4096));
    await writeFile(path.join(source, "skills", "SKILL.md"), "# Skill\n".repeat(4096));

    const archive = await createPluginArchive(source);
    const entries = await zipEntries(archive);

    expect(entries.map((entry) => entry.fileName)).toEqual(["example.txt", "skills/SKILL.md"]);
    for (const entry of entries) {
      expect(entry.compressionMethod).toBe(0);
      expect(entry.compressedSize).toBe(entry.uncompressedSize);
    }
    expect(createHash("sha256").update(archive).digest("hex"))
      .toBe("6ec94c765105d7eea3633546bc65955e30c9eaab10579ab12ba8a3b7d00952ff");
  });

  it("rejects when files are removed after they are listed", async () => {
    const source = await mkdtemp(path.join(tmpdir(), "ohmygame-archive-removed-"));
    await writeFile(path.join(source, "first.txt"), "first");
    await writeFile(path.join(source, "second.txt"), "second");
    const mocked = vi.spyOn(fs, "stat").mockImplementation(((...args: unknown[]) => {
      const callback = args.at(-1) as (error: NodeJS.ErrnoException) => void;
      queueMicrotask(() => callback(Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" })));
    }) as typeof fs.stat);

    try {
      await expect(createPluginArchive(source)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      mocked.mockRestore();
    }
  });
});

async function archiveWithMode(source: string, mode: number): Promise<Buffer> {
  const stat = fs.stat.bind(fs);
  const mocked = vi.spyOn(fs, "stat").mockImplementation(((
    ...args: unknown[]
  ) => {
    const target = args[0] as fs.PathLike;
    const callback = args.at(-1) as (
      error: NodeJS.ErrnoException | null,
      stats?: fs.Stats,
    ) => void;
    stat(target, (error, stats) => {
      if (error) callback(error);
      else callback(null, Object.assign(stats, { mode }));
    });
  }) as typeof fs.stat);
  try {
    return await createPluginArchive(source);
  } finally {
    mocked.mockRestore();
  }
}

function zipEntries(archive: Buffer): Promise<Entry[]> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(archive, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) {
        reject(error ?? new Error("ZIP could not be opened."));
        return;
      }
      const entries: Entry[] = [];
      zip.once("error", reject);
      zip.once("end", () => resolve(entries));
      zip.on("entry", (entry: Entry) => {
        entries.push(entry);
        zip.readEntry();
      });
      zip.readEntry();
    });
  });
}
