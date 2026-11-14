/** Shared-shell lifecycle: idle auto-close sweeper for unified shells.
 *  Private (bash-tool) and shared (GUI) shells are closed once idle past the
 *  TTL. Activity is tracked on write/resize and host output.
 */
import { closeShell, getShellsIdleInfo } from "./manager";

/** Documented default: 5 minutes of inactivity closes a shell. */
export const DEFAULT_IDLE_TTL_MS = 5 * 60 * 1000;

let idleTtlMs: number = DEFAULT_IDLE_TTL_MS;
let sweepHandle: ReturnType<typeof setInterval> | null = null;

/** Override the idle TTL. Fails loudly on a non-positive / invalid value. */
export function setShellIdleTtl(ms: number): void {
  if (!Number.isInteger(ms) || ms <= 0) {
    throw new Error(`invalid shell idle TTL: ${ms} (must be a positive integer ms)`);
  }
  idleTtlMs = ms;
}

/** @deprecated use setShellIdleTtl — kept for symmetric read access in tests/settings. */
export function getShellIdleTtl(): number {
  return idleTtlMs;
}

/** Close shells that have been idle for longer than the current TTL. */
export function sweepIdleShells(now: number = Date.now()): number {
  let closed = 0;
  for (const { id, lastActivity } of getShellsIdleInfo()) {
    if (now - lastActivity > idleTtlMs) {
      closeShell(id);
      closed += 1;
    }
  }
  return closed;
}

/** Start the periodic idle sweep. Idempotent; returns a stop() function. */
export function startShellIdleSweep(intervalMs?: number): () => void {
  if (sweepHandle) return () => stopShellIdleSweep();
  const interval = intervalMs ?? Math.max(5_000, Math.floor(idleTtlMs / 2));
  sweepHandle = setInterval(() => sweepIdleShells(), interval);
  if (typeof sweepHandle.unref === "function") sweepHandle.unref();
  return () => stopShellIdleSweep();
}

/** Stop the periodic idle sweep (if running). */
export function stopShellIdleSweep(): void {
  if (sweepHandle) {
    clearInterval(sweepHandle);
    sweepHandle = null;
  }
}
