import {
  DESKTOP_HEARTBEAT_INTERVAL_MS,
  DESKTOP_WINDOW_TRACE_MAX_LENGTH,
} from "../shared/desktop-heartbeat.js";

const HEARTBEAT_TIMEOUT_MS = 15_000;
const MAX_CHECK_GAP_MS = DESKTOP_HEARTBEAT_INTERVAL_MS * 3;

/** This observer runs inside the daemon, separately from the Electron main loop. */
export function watchDesktopMain(parentPid: number, report: (line: string) => void) {
  const daemonPid = process.pid;
  let lastCheck = performance.now();
  let deadline = lastCheck + HEARTBEAT_TIMEOUT_MS;
  let lastHeartbeatAt: string | null = null;
  let lastWindowTrace: string | undefined;
  let missing = false;
  let stopped = false;

  const timer = setInterval(() => {
    const now = performance.now();
    // If the observer also missed several scheduled checks (for instance during
    // sleep), allow a fresh timeout after it can observe incoming IPC again.
    if (now - lastCheck > MAX_CHECK_GAP_MS) deadline = now + HEARTBEAT_TIMEOUT_MS;
    lastCheck = now;
    if (missing || now < deadline) return;
    missing = true;
    report(`Desktop main heartbeat missing ${JSON.stringify({ parentPid, daemonPid, lastHeartbeatAt, lastWindowTrace })}`);
  }, DESKTOP_HEARTBEAT_INTERVAL_MS).unref();

  return {
    heartbeat(): void {
      if (stopped) return;
      deadline = performance.now() + HEARTBEAT_TIMEOUT_MS;
      const resumedAt = new Date().toISOString();
      if (missing) {
        missing = false;
        report(`Desktop main heartbeat restored ${JSON.stringify({ parentPid, daemonPid, lastHeartbeatAt, resumedAt })}`);
      }
      lastHeartbeatAt = resumedAt;
    },
    windowTrace(line: unknown): void {
      if (!stopped && typeof line === "string" && line.length <= DESKTOP_WINDOW_TRACE_MAX_LENGTH) lastWindowTrace = line;
    },
    stop(): void {
      stopped = true;
      clearInterval(timer);
    },
  };
}
