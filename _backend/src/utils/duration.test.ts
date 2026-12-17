import { describe, expect, test } from "bun:test";
import { formatAge, formatDuration } from "./duration";
import { formatBytes } from "./bytes";

describe("formatDuration", () => {
  test("switches units so the number stays readable", () => {
    expect(formatDuration(0)).toBe("0ms");
    expect(formatDuration(820)).toBe("820ms");
    expect(formatDuration(1_800)).toBe("1.8s");
    expect(formatDuration(59_400)).toBe("59.4s");
    expect(formatDuration(124_000)).toBe("2m 04s");
    expect(formatDuration(3_780_000)).toBe("1h 03m");
  });

  test("rejects invalid input instead of printing garbage", () => {
    expect(() => formatDuration(Number.NaN)).toThrow(RangeError);
    expect(() => formatDuration(-1)).toThrow(RangeError);
  });
});

describe("formatAge", () => {
  const now = Date.parse("2026-12-12T12:00:00.000Z");

  test("uses the largest whole unit", () => {
    expect(formatAge("2026-12-12T11:59:45.000Z", now)).toBe("15s");
    expect(formatAge("2026-12-12T11:20:00.000Z", now)).toBe("40m");
    expect(formatAge("2026-12-12T09:00:00.000Z", now)).toBe("3h");
    expect(formatAge("2026-12-10T12:00:00.000Z", now)).toBe("2d");
    expect(formatAge("2026-11-28T12:00:00.000Z", now)).toBe("2w");
  });

  test("rejects unparseable timestamps", () => {
    expect(() => formatAge("not-a-date", now)).toThrow(RangeError);
  });
});

describe("formatBytes", () => {
  test("uses decimal units and picks the readable one", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(86_400_000)).toBe("86.4 MB");
    expect(formatBytes(17_140_000_000)).toBe("17.1 GB");
  });

  test("rejects invalid input", () => {
    expect(() => formatBytes(-5)).toThrow(RangeError);
  });
});
