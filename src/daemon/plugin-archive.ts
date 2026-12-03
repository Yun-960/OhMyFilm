import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { ZipFile } from "yazl";

export async function createPluginArchive(source: string, maxBytes = 25 * 1024 * 1024, preserveExecutable = false): Promise<Buffer> {
  const files = await pluginFiles(source);
  const zip = new ZipFile();
  for (const file of files) {
    const filename = path.join(source, ...file.split("/"));
    const executable = preserveExecutable && ((await stat(filename)).mode & 0o111) !== 0;
    zip.addFile(filename, file, {
      mtime: new Date(1980, 0, 2),
      forceDosTimestamp: true,
      mode: executable ? 0o100755 : 0o100644,
      // Stored entries keep the same checksum across zlib builds.
      compress: false,
    });
  }
  const output = zip.outputStream as Readable;
  const result = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    output.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        output.destroy(new Error(`Plugin archive exceeds ${maxBytes / (1024 * 1024)} MB`));
        return;
      }
      chunks.push(chunk);
    });
    output.once("error", reject);
    zip.on("error", reject);
    output.once("end", () => resolve(Buffer.concat(chunks)));
  });
  zip.end();
  return result;
}

async function pluginFiles(root: string, relative = ""): Promise<string[]> {
  const files: string[] = [];
  const entries = await readdir(path.join(root, relative), { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const rootManifest = !relative && entry.name === ".ohmygame-plugin";
    if (entry.name === "node_modules" || (entry.name.startsWith(".") && !rootManifest) || entry.isSymbolicLink()) continue;
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await pluginFiles(root, child));
    else if (entry.isFile()) files.push(child);
  }
  return files;
}
