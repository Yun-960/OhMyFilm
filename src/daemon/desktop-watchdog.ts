import {
  DESKTOP_HEARTBEAT_INTERVAL_MS,
  DESKTOP_WINDOW_TRACE_MAX_LENGTH,
  type DesktopHeartbeatState,
} from "../shared/desktop-heartbeat.js";

const HEARTBEAT_TIMEOUT_MS = 15_000;
const MAX_CHECK_GAP_MS = DESKTOP_HEARTBEAT_INTERVAL_MS * 3;
const MAX_STATE_LABEL_LENGTH = 80;
const MAX_ACTIVE_IPC = 6;

export interface DesktopWatchdogMissingEvent {
  parentPid: number;
  daemonPid: number;
  lastHeartbeatAt: string | null;
  lastWindowTrace?: string;
  lastState?: DesktopHeartbeatState;
}

export interface WatchDesktopMainOptions {
  /** Called once per heartbeat-loss episode from the daemon process to collect hang diagnostics. */
  onMissing?: (event: DesktopWatchdogMissingEvent) => void | Promise<void>;
}

function sanitizeHeartbeatState(value: unknown): DesktopHeartbeatState | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.phase !== "string" || !candidate.phase || candidate.phase.length > MAX_STATE_LABEL_LENGTH) {
    return undefined;
  }
  const activeIpc = Array.isArray(candidate.activeIpc)
    ? candidate.activeIpc
        .filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= MAX_STATE_LABEL_LENGTH)
        .slice(0, MAX_ACTIVE_IPC)
    : undefined;
  const lastIpc =
    typeof candidate.lastIpc === "string" && candidate.lastIpc.length > 0 && candidate.lastIpc.length <= MAX_STATE_LABEL_LENGTH
      ? candidate.lastIpc
      : undefined;
  const maxLagMs =
    typeof candidate.maxLagMs === "number" && Number.isFinite(candidate.maxLagMs) && candidate.maxLagMs >= 0
      ? Math.round(candidate.maxLagMs)
      : undefined;
  return {
    phase: candidate.phase,
    ...(activeIpc?.length ? { activeIpc } : {}),
    ...(lastIpc ? { lastIpc } : {}),
    ...(maxLagMs !== undefined ? { maxLagMs } : {}),
  };
}

/** This observer runs inside the daemon, separately from the Electron main loop. */
export function watchDesktopMain(
  parentPid: number,
  report: (line: string) => void,
  options: WatchDesktopMainOptions = {},
) {
  const daemonPid = process.pid;
  let lastCheck = performance.now();
  let deadline = lastCheck + HEARTBEAT_TIMEOUT_MS;
  let lastHeartbeatAt: string | null = null;
  let lastWindowTrace: string | undefined;
  let lastState: DesktopHeartbeatState | undefined;
  let missing = false;
  let capturing = false;
  let stopped = false;

  const timer = setInterval(() => {
    const now = performance.now();
    // If the observer also missed several scheduled checks (for instance during
    // sleep), allow a fresh timeout after it can observe incoming IPC again.
    if (now - lastCheck > MAX_CHECK_GAP_MS) deadline = now + HEARTBEAT_TIMEOUT_MS;
    lastCheck = now;
    if (missing || now < deadline) return;
    missing = true;
    const payload: DesktopWatchdogMissingEvent = {
      parentPid,
      daemonPid,
      lastHeartbeatAt,
      lastWindowTrace,
      ...(lastState ? { lastState } : {}),
    };
    report(`Desktop main heartbeat missing ${JSON.stringify(payload)}`);
    if (options.onMissing && !capturing) {
      capturing = true;
      void Promise.resolve(options.onMissing(payload))
        .catch(() => {})
        .finally(() => { capturing = false; });
    }
  }, DESKTOP_HEARTBEAT_INTERVAL_MS).unref();

  return {
    heartbeat(state?: unknown): void {
      if (stopped) return;
      const sanitized = sanitizeHeartbeatState(state);
      if (sanitized) lastState = sanitized;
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
