/**
 * Structured logging for the auto-compaction pipeline.
 *
 * Compaction used to fail invisibly: early returns and a `null` summarizer
 * context limit left no console output at all, and the resulting
 * AutoCompactionBlockedError is thrown from `runTurn` BEFORE its try/catch, so
 * it only surfaced as a socket error. Every exit path now leaves one
 * grep-able stderr line (`[auto-compaction] <event> k=v ...`).
 *
 * No imports on purpose: safe to use from features/chat and features/sessions.
 */

const PREFIX = "[auto-compaction]";

function formatValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "null";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Log one compaction event with `k=v` detail fields (undefined fields dropped). */
export function compactionLog(event: string, detail: Record<string, unknown> = {}): void {
  const fields = Object.entries(detail)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${formatValue(v)}`);
  console.error(fields.length > 0 ? `${PREFIX} ${event} ${fields.join(" ")}` : `${PREFIX} ${event}`);
}
