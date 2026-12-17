/**
 * Byte-size formatting for startup/migration logging.
 *
 * Decimal units (1 KB = 1000 B) to match the existing `MB` figures in the
 * archive logs, with the unit chosen so the number stays readable (17.1 GB
 * rather than 17140.0 MB).
 */

const UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** Format a byte count. Throws on NaN/negative input by design. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    throw new RangeError(`formatBytes: invalid byte count ${bytes}`);
  }
  if (bytes < 1000) return `${Math.round(bytes)} B`;
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value.toFixed(1)} ${UNITS[unit]}`;
}
