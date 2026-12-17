import { execFile } from "node:child_process";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";

const CAPTURE_TIMEOUT_MS = 15_000;
const MAX_HANG_DUMPS = 3;

export interface WindowsHangCaptureOptions {
  parentPid: number;
  logDirectory: string;
  /** Skips native minidump generation when false; thread/process diagnostics still run. */
  captureDump?: boolean;
  now?: () => Date;
}

export interface WindowsHangCaptureResult {
  parentPid: number;
  responding?: boolean;
  handleCount?: number;
  workingSetMB?: number;
  cpuSeconds?: number;
  threadCount?: number;
  waitReasons?: Record<string, number>;
  threads?: Array<{ id: number; state: string; waitReason: string; cpuMs: number }>;
  dumpFile?: string;
  dumpError?: string;
  error?: string;
}

/**
 * Captures Windows process/thread wait diagnostics and a lightweight MiniDumpNormal
 * (thread call stacks and module list only, no full heap) for a hung Electron main
 * process from the separate daemon process.
 */
export async function captureWindowsHangDiagnostics(
  options: WindowsHangCaptureOptions,
): Promise<WindowsHangCaptureResult> {
  if (process.platform !== "win32") {
    return { parentPid: options.parentPid, error: "unsupported platform" };
  }
  if (!Number.isSafeInteger(options.parentPid) || options.parentPid <= 0) {
    return { parentPid: options.parentPid, error: "invalid parent pid" };
  }
  const shouldDump =
    options.captureDump ?? process.env.OHMYGAME_DISABLE_HANG_DUMP !== "1";
  let dumpPath = "";
  let dumpRelative: string | undefined;
  if (shouldDump) {
    const dumpDirectory = path.join(options.logDirectory, "hang-dumps");
    try {
      await mkdir(dumpDirectory, { recursive: true, mode: 0o700 });
      await pruneOldDumps(dumpDirectory, MAX_HANG_DUMPS - 1);
      const stamp = (options.now?.() ?? new Date())
        .toISOString()
        .replace(/[-:]/g, "")
        .replace(/\.\d+Z$/, "Z");
      const fileName = `ohmyfilm-hang-${stamp}-pid${options.parentPid}.dmp`;
      dumpPath = path.join(dumpDirectory, fileName);
      dumpRelative = `hang-dumps/${fileName}`;
    } catch {
      dumpPath = "";
      dumpRelative = undefined;
    }
  }

  const script = buildHangCaptureScript(options.parentPid, dumpPath);
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const output = await runPowerShell(encoded);
  if (output.error) {
    if (dumpPath) await rm(dumpPath, { force: true }).catch(() => {});
    return { parentPid: options.parentPid, error: output.error };
  }
  try {
    const parsed = JSON.parse(output.stdout.trim()) as {
      responding?: boolean;
      handleCount?: number;
      workingSetMB?: number;
      cpuSeconds?: number;
      threadCount?: number;
      waitReasons?: Record<string, number>;
      threads?: Array<{ id: number; state: string; waitReason: string; cpuMs: number }>;
      dumpWritten?: boolean;
      dumpError?: string;
    };
    if (!parsed.dumpWritten && dumpPath) {
      await rm(dumpPath, { force: true }).catch(() => {});
    }
    return {
      parentPid: options.parentPid,
      ...(typeof parsed.responding === "boolean" ? { responding: parsed.responding } : {}),
      ...(typeof parsed.handleCount === "number" ? { handleCount: parsed.handleCount } : {}),
      ...(typeof parsed.workingSetMB === "number" ? { workingSetMB: parsed.workingSetMB } : {}),
      ...(typeof parsed.cpuSeconds === "number" ? { cpuSeconds: parsed.cpuSeconds } : {}),
      ...(typeof parsed.threadCount === "number" ? { threadCount: parsed.threadCount } : {}),
      ...(parsed.waitReasons ? { waitReasons: parsed.waitReasons } : {}),
      ...(Array.isArray(parsed.threads) ? { threads: parsed.threads } : {}),
      ...(parsed.dumpWritten && dumpRelative ? { dumpFile: dumpRelative } : {}),
      ...(parsed.dumpError ? { dumpError: parsed.dumpError } : {}),
    };
  } catch (cause) {
    if (dumpPath) await rm(dumpPath, { force: true }).catch(() => {});
    return {
      parentPid: options.parentPid,
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
}

/** Keeps only the newest `keep` `.dmp` files so repeated hangs never fill the disk. */
export async function pruneOldDumps(directory: string, keep: number): Promise<void> {
  const entries = await readdir(directory).catch(() => [] as string[]);
  const dumps = entries.filter((name) => name.endsWith(".dmp"));
  if (dumps.length <= keep) return;
  const timed = await Promise.all(
    dumps.map(async (name) => {
      const full = path.join(directory, name);
      const info = await stat(full).catch(() => undefined);
      return { full, mtimeMs: info?.mtimeMs ?? 0 };
    }),
  );
  timed.sort((left, right) => right.mtimeMs - left.mtimeMs);
  await Promise.all(
    timed.slice(Math.max(0, keep)).map((entry) => rm(entry.full, { force: true }).catch(() => {})),
  );
}

function buildHangCaptureScript(pid: number, dumpPath: string): string {
  // Single-quoted PowerShell literal; double any embedded single quotes.
  const quotedDump = dumpPath.replaceAll("'", "''");
  return `
$ErrorActionPreference = 'Stop'
$proc = Get-Process -Id ${pid} -ErrorAction Stop
$threads = @()
$reasons = @{}
foreach ($t in $proc.Threads) {
  $state = [string]$t.ThreadState
  $reason = if ($state -eq 'Wait') { [string]$t.WaitReason } else { 'None' }
  if (-not $reasons.ContainsKey($reason)) { $reasons[$reason] = 0 }
  $reasons[$reason] = [int]$reasons[$reason] + 1
  $cpuMs = 0
  try { $cpuMs = [math]::Round($t.TotalProcessorTime.TotalMilliseconds) } catch {}
  $threads += [pscustomobject]@{ id = [int]$t.Id; state = $state; waitReason = $reason; cpuMs = [int]$cpuMs }
}
$topThreads = @($threads | Sort-Object -Property cpuMs -Descending | Select-Object -First 8)
$dumpWritten = $false
$dumpError = $null
$dumpPath = '${quotedDump}'
if ($dumpPath -ne '') {
  try {
    Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
public static class OhMyFilmMiniDump {
  [DllImport("dbghelp.dll", SetLastError = true)]
  private static extern bool MiniDumpWriteDump(
    IntPtr hProcess,
    uint processId,
    SafeHandle hFile,
    uint dumpType,
    IntPtr exceptionParam,
    IntPtr userStreamParam,
    IntPtr callbackParam
  );
  public static bool Write(IntPtr handle, int pid, string path) {
    using (var fs = new FileStream(path, FileMode.Create, FileAccess.ReadWrite, FileShare.None)) {
      return MiniDumpWriteDump(handle, (uint)pid, fs.SafeFileHandle, 0u, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    }
  }
}
"@
    $dumpWritten = [OhMyFilmMiniDump]::Write($proc.Handle, ${pid}, $dumpPath)
    if (-not $dumpWritten) { $dumpError = 'MiniDumpWriteDump returned false' }
  } catch {
    $dumpError = $_.Exception.Message
  }
}
$result = [ordered]@{
  responding = [bool]$proc.Responding
  handleCount = [int]$proc.HandleCount
  workingSetMB = [math]::Round($proc.WorkingSet64 / 1MB, 1)
  cpuSeconds = [math]::Round($proc.TotalProcessorTime.TotalSeconds, 2)
  threadCount = [int]$threads.Count
  waitReasons = $reasons
  threads = $topThreads
  dumpWritten = [bool]$dumpWritten
}
if ($dumpError) { $result['dumpError'] = [string]$dumpError }
$result | ConvertTo-Json -Compress -Depth 4
`;
}

function runPowerShell(encodedCommand: string): Promise<{ stdout: string; error?: string }> {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodedCommand],
      { timeout: CAPTURE_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (error) {
          resolve({
            stdout: stdout ?? "",
            error: (stderr?.trim() || error.message).slice(0, 400),
          });
          return;
        }
        resolve({ stdout: stdout ?? "" });
      },
    );
  });
}
