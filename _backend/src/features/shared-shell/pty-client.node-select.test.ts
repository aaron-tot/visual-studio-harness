import { describe, expect, test, afterAll } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selectNodeBin } from "./pty-client";

/**
 * Regression tests for PTY host node selection.
 *
 * A Node upgrade changes NODE_MODULE_VERSION, so a node whose ABI does not match
 * the compiled node-pty addon must never be selected: the host would die on
 * `require("node-pty")` and every shell call would silently hang until timeout.
 */

const roots: string[] = [];

function fakeNode(name: string, body: string): string {
  const dir = mkdtempSync(join(tmpdir(), `vsh-nodesel-${name}-`));
  roots.push(dir);
  const bin = join(dir, "node");
  writeFileSync(bin, `#!/bin/sh\n${body}\n`);
  chmodSync(bin, 0o755);
  return bin;
}

afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

describe("selectNodeBin", () => {
  test("skips a real node whose ABI cannot load node-pty", () => {
    const newest = fakeNode(
      "v26",
      'if [ "$1" = "--version" ]; then echo "v26.0.0"; exit 0; fi\nexit 1',
    );
    const compatible = fakeNode(
      "v24",
      'if [ "$1" = "--version" ]; then echo "v24.0.0"; exit 0; fi\n' +
        'if [ "$1" = "-e" ]; then exit 0; fi\nexit 1',
    );

    expect(selectNodeBin("/tmp", [newest, compatible])).toBe(compatible);
  });

  test("returns the first candidate when it is compatible", () => {
    const compatible = fakeNode(
      "ok",
      'if [ "$1" = "--version" ]; then echo "v24.0.0"; exit 0; fi\n' +
        'if [ "$1" = "-e" ]; then exit 0; fi\nexit 1',
    );
    const older = fakeNode(
      "old",
      'if [ "$1" = "--version" ]; then echo "v20.0.0"; exit 0; fi\n' +
        'if [ "$1" = "-e" ]; then exit 0; fi\nexit 1',
    );

    expect(selectNodeBin("/tmp", [compatible, older])).toBe(compatible);
  });

  test("rejects Bun's node shim (version without leading v)", () => {
    const shim = fakeNode(
      "shim",
      'if [ "$1" = "--version" ]; then echo "26.0.0"; exit 0; fi\nexit 0',
    );
    const compatible = fakeNode(
      "real",
      'if [ "$1" = "--version" ]; then echo "v24.0.0"; exit 0; fi\n' +
        'if [ "$1" = "-e" ]; then exit 0; fi\nexit 1',
    );

    expect(selectNodeBin("/tmp", [shim, compatible])).toBe(compatible);
  });

  test("returns null when no candidate can load node-pty", () => {
    const mismatch = fakeNode(
      "mismatch",
      'if [ "$1" = "--version" ]; then echo "v26.0.0"; exit 0; fi\nexit 1',
    );

    expect(selectNodeBin("/tmp", [mismatch])).toBeNull();
  });
});
