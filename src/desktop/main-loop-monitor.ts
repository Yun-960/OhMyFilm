import { monitorEventLoopDelay, type IntervalHistogram } from "node:perf_hooks";
import type { DesktopHeartbeatState } from "../shared/desktop-heartbeat.js";

const DEFAULT_INTERVAL_MS = 500;
const DEFAULT_STALL_THRESHOLD_MS = 500;
const DEFAULT_SLOW_IPC_SYNC_MS = 250;
const DEFAULT_SLOW_IPC_ASYNC_MS = 3_000;
const MAX_ACTIVE_IPC_CHANNELS = 6;

export interface MainLoopMonitorOptions {
  /** Logs stalls and slow IPC handlers to main.log. */
  report: (line: string) => void;
  /** Optional hook to forward a compact marker to the daemon watchdog. */
  trace?: (line: string) => void;
  intervalMs?: number;
  stallThresholdMs?: number;
  slowIpcSyncMs?: number;
  slowIpcAsyncMs?: number;
  now?: () => number;
}

/**
 * Watches the Electron main-process event loop and IPC handlers so stalls during
 * startup, window transitions, or background agent work leave concrete timing
 * breadcrumbs without logging arguments, paths, or user content.
 */
export class MainLoopMonitor {
  readonly #options: MainLoopMonitorOptions;
  readonly #intervalMs: number;
  readonly #stallThresholdMs: number;
  readonly #slowIpcSyncMs: number;
  readonly #slowIpcAsyncMs: number;
  readonly #now: () => number;
  readonly #histogram?: IntervalHistogram;
  readonly #activeIpc = new Map<string, number>();
  #timer?: ReturnType<typeof setInterval>;
  #lastTick: number;
  #phase = "startup";
  #lastIpc?: string;
  #heartbeatMaxLagMs = 0;

  constructor(options: MainLoopMonitorOptions) {
    this.#options = options;
    this.#intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.#stallThresholdMs = options.stallThresholdMs ?? DEFAULT_STALL_THRESHOLD_MS;
    this.#slowIpcSyncMs = options.slowIpcSyncMs ?? DEFAULT_SLOW_IPC_SYNC_MS;
    this.#slowIpcAsyncMs = options.slowIpcAsyncMs ?? DEFAULT_SLOW_IPC_ASYNC_MS;
    this.#now = options.now ?? (() => performance.now());
    this.#lastTick = this.#now();
    try {
      this.#histogram = monitorEventLoopDelay({ resolution: 20 });
      this.#histogram.enable();
    } catch {
      // Fall back to the timer-based lag check if perf_hooks histogram is unavailable.
    }
    this.#timer = setInterval(() => this.#check(), this.#intervalMs);
    this.#timer.unref();
  }

  setPhase(phase: string): void {
    this.#phase = phase;
  }

  /** Wraps an Electron `ipcMain.handle` listener to record active channels and slow runs. */
  trackIpc<Args extends unknown[], Result>(
    channel: string,
    listener: (...args: Args) => Result,
  ): (...args: Args) => Result {
    return (...args: Args): Result => {
      const started = this.#now();
      this.#activeIpc.set(channel, (this.#activeIpc.get(channel) ?? 0) + 1);
      this.#lastIpc = channel;
      const finish = (syncMs: number, failed: boolean) => {
        const remaining = (this.#activeIpc.get(channel) ?? 1) - 1;
        if (remaining <= 0) this.#activeIpc.delete(channel);
        else this.#activeIpc.set(channel, remaining);
        const totalMs = Math.max(0, Math.round(this.#now() - started));
        if (syncMs >= this.#slowIpcSyncMs || totalMs >= this.#slowIpcAsyncMs) {
          const line = `[ipc] slow channel=${channel} phase=${this.#phase} syncMs=${syncMs} totalMs=${totalMs}${failed ? " status=error" : ""}`;
          this.#options.report(line);
          this.#options.trace?.(line);
        }
      };
      try {
        const result = listener(...args);
        const syncMs = Math.max(0, Math.round(this.#now() - started));
        if (isPromiseLike(result)) {
          return Promise.resolve(result).then(
            (value) => {
              finish(syncMs, false);
              return value;
            },
            (cause: unknown) => {
              finish(syncMs, true);
              throw cause;
            },
          ) as Result;
        }
        finish(syncMs, false);
        return result;
      } catch (cause) {
        const syncMs = Math.max(0, Math.round(this.#now() - started));
        finish(syncMs, true);
        throw cause;
      }
    };
  }

  /** Bounded main-loop snapshot attached to each heartbeat sent to the daemon watchdog. */
  snapshot(): DesktopHeartbeatState {
    const activeIpc = [...this.#activeIpc.keys()].slice(0, MAX_ACTIVE_IPC_CHANNELS);
    const maxLagMs = Math.max(this.#heartbeatMaxLagMs, this.#histogramMaxMs());
    this.#heartbeatMaxLagMs = 0;
    this.#histogram?.reset();
    return {
      phase: this.#phase,
      ...(activeIpc.length ? { activeIpc } : {}),
      ...(this.#lastIpc ? { lastIpc: this.#lastIpc } : {}),
      ...(maxLagMs > 0 ? { maxLagMs } : {}),
    };
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#histogram?.disable();
  }

  #check(): void {
    const now = this.#now();
    const elapsed = now - this.#lastTick;
    this.#lastTick = now;
    const lagMs = Math.max(0, Math.round(elapsed - this.#intervalMs));
    const histMaxMs = this.#histogramMaxMs();
    const peakMs = Math.max(lagMs, histMaxMs);
    if (peakMs > this.#heartbeatMaxLagMs) this.#heartbeatMaxLagMs = peakMs;
    if (peakMs < this.#stallThresholdMs) return;
    const active = [...this.#activeIpc.keys()].slice(0, MAX_ACTIVE_IPC_CHANNELS);
    const line =
      `[loop] stall lagMs=${lagMs} maxMs=${peakMs} phase=${this.#phase}` +
      (active.length ? ` activeIpc=${active.join(",")}` : "") +
      (this.#lastIpc ? ` lastIpc=${this.#lastIpc}` : "");
    this.#options.report(line);
    this.#options.trace?.(line);
    this.#histogram?.reset();
  }

  #histogramMaxMs(): number {
    const maxNs = this.#histogram?.max ?? 0;
    return Number.isFinite(maxNs) && maxNs > 0 ? Math.round(maxNs / 1_000_000) : 0;
  }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}
