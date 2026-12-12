import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { indexPluginPackage } from "../src/daemon/plugin-index.js";
import { prepareToonflowSkill } from "../src/daemon/toonflow-skill-import.js";

interface VerifiedSkillRow {
  Page: number;
  Position: number;
  Name: string;
  Id: string;
  Type: "技能";
  Version: string;
  File: string;
  Sha256: string;
  Verified: true;
}

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const downloads = path.join(repository, ".runtime", "toonflow-market-downloads");
const output = path.join(repository, ".runtime", "toonflow-plugins");

function isVerifiedSkill(value: unknown): value is VerifiedSkillRow {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Partial<VerifiedSkillRow>;
  return row.Verified === true && row.Type === "技能" && typeof row.File === "string" && row.File.endsWith(".zip")
    && typeof row.Name === "string" && typeof row.Id === "string" && typeof row.Version === "string"
    && typeof row.Sha256 === "string" && /^[a-f0-9]{64}$/.test(row.Sha256)
    && Number.isSafeInteger(row.Page) && Number.isSafeInteger(row.Position);
}

async function verifiedPath(root: string, file: string): Promise<string> {
  const candidate = await realpath(path.resolve(downloads, file));
  const relative = path.relative(root, candidate);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Skill ZIP is outside the verified downloads folder");
  return candidate;
}

async function publish(staged: string, destination: string, id: string, digest: string, staging: string, owned: boolean) {
  const existing = await lstat(destination).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code !== "ENOENT") throw cause;
    return undefined;
  });
  if (!existing) {
    await rename(staged, destination);
    return;
  }
  if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error("The local skill destination is occupied");
  const current = await indexPluginPackage(destination);
  if (!current.ok || current.entry.id !== id) throw new Error("The local skill destination contains a different package");
  if (current.entry.digest === digest) return;
  if (!owned) throw new Error("A separately prepared package already uses the local skill ID");
  const previous = path.join(staging, "previous");
  await rename(destination, previous);
  try {
    await rename(staged, destination);
  } catch (cause) {
    await rename(previous, destination);
    throw cause;
  }
}

const manifest = JSON.parse(await readFile(path.join(downloads, "verified", "verification.json"), "utf8")) as { Rows?: unknown };
if (!Array.isArray(manifest.Rows)) throw new Error("Verified Toonflow download manifest is invalid");
const rows = manifest.Rows.filter(isVerifiedSkill).sort((a, b) => a.Page - b.Page || a.Position - b.Position);
const verifiedRoot = await realpath(path.join(downloads, "verified"));
const local = path.join(output, "skills");
await mkdir(local, { recursive: true });
const receipts = path.join(output, "skills-receipts.json");
const previous = await readFile(receipts, "utf8").then((contents) => JSON.parse(contents) as {
  skills?: Array<{ id: string; listingId: string; file: string }>;
}, (cause: NodeJS.ErrnoException) => {
  if (cause.code !== "ENOENT") throw cause;
  return undefined;
});
const skills = [];
const failed: { name: string; reason: string }[] = [];
const seen = new Set<string>();
for (const row of rows) {
  const staging = await mkdtemp(path.join(output, ".prepare-skill-"));
  try {
    const archive = await verifiedPath(verifiedRoot, row.File);
    const prepared = await prepareToonflowSkill(archive, staging, { title: row.Name, id: row.Id, marketVersion: row.Version, sha256: row.Sha256 });
    const { id, version, digest } = prepared.entry;
    if (seen.has(id)) throw new Error(`Another verified Toonflow market listing already mapped to ${id}`);
    const slug = id.slice("toonflow-local/".length);
    const destination = path.join(local, slug);
    const owned = previous?.skills?.some((receipt) => receipt.id === id && receipt.listingId === row.Id && receipt.file === row.File) ?? false;
    await publish(prepared.root, destination, id, digest, staging, owned);
    seen.add(id);
    skills.push({
      id, version, digest, title: prepared.source.title, marketPage: row.Page, marketPosition: row.Position, listingId: row.Id,
      marketVersion: prepared.source.marketVersion, embeddedVersion: prepared.source.embeddedVersion, file: row.File,
      package: `skills/${slug}`, sourceSha256: prepared.source.sha256, sourceBytes: prepared.source.bytes, omittedFiles: prepared.omitted,
    });
  } catch (cause) {
    failed.push({ name: row.Name, reason: cause instanceof Error ? cause.message : String(cause) });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
const readyReceipts = await mkdtemp(path.join(output, ".skill-receipts-"));
try {
  const pending = path.join(readyReceipts, "skills-receipts.json");
  await writeFile(pending, `${JSON.stringify({ version: 1, skills, failed }, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  await rename(pending, receipts);
} finally {
  await rm(readyReceipts, { recursive: true, force: true });
}
for (const failure of failed) console.error(`${failure.name} — ${failure.reason}`);
console.log(`Prepared ${skills.length} of ${rows.length} verified Toonflow Skill archives.`);
if (failed.length) process.exitCode = 1;
