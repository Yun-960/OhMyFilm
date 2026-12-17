export const DESKTOP_HEARTBEAT_CHANNEL = "ohmygame:desktop-heartbeat";
export const DESKTOP_WINDOW_TRACE_CHANNEL = "ohmygame:desktop-window-trace";
export const DESKTOP_HEARTBEAT_INTERVAL_MS = 2_000;
export const DESKTOP_WINDOW_TRACE_MAX_LENGTH = 1_024;

/** Bounded, privacy-safe summary of what Electron's main loop was doing on the latest heartbeat. */
export interface DesktopHeartbeatState {
  phase: string;
  activeIpc?: string[];
  lastIpc?: string;
  maxLagMs?: number;
}
