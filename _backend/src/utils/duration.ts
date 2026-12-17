/**
 * Duration + age formatting for startup/migration logging.
 *
 * Log lines must be scannable at a glance, so durations switch units instead of
 * printing one number for every scale: `820ms`, `1.8s`, `2m 04s`, `1h 03m`.
 * Ages use the largest whole unit: `12s`, `3h`, `2d`, `5w`.
 */

/** Format a millisecond measurement. Throws on NaN/negative input by design. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    throw new RangeError(`formatDuration: invalid duration ${ms}`);
  }
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const restSeconds = Math.round(seconds - minutes * 60);
  if (minutes < 60) return `${minutes}m ${String(restSeconds).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes - hours * 60).padStart(2, "0")}m`;
}

/** Format the age of an ISO timestamp as a coarse, human-scale duration. */
export function formatAge(fromIso: string, nowMs: number = Date.now()): string {
  const from = Date.parse(fromIso);
  if (Number.isNaN(from)) {
    throw new RangeError(`formatAge: unparseable timestamp ${fromIso}`);
  }
  const ms = Math.max(0, nowMs - from);
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return `${Math.floor(ms / 1000)}s`;
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return `${Math.floor(days / 7)}w`;
}
