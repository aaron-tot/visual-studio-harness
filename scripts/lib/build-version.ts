/**
 * Installer build versioning.
 *
 * The base version (package.json / _shared/version.ts) is bumped on `git push`
 * by .git/hooks/pre-push. Installer builds must not touch those files — they
 * stamp a *build suffix* on top of the base version so every installer artifact
 * is uniquely named and older installers survive in data/package/.
 *
 * Suffix encoding is digit-append (never contains a 0):
 *
 *   1,2,...,9   -> "1".."9"
 *   10..18      -> "91".."99"
 *   19..27      -> "991".."999"
 *
 * i.e. "9" * floor((n-1)/9) followed by digit n - 9*floor((n-1)/9).
 *
 * The counter lives in <PACKAGE_DIR>/.installer-build.json as
 * { "base": "<base version>", "build": <last allocated number> }. When the
 * stored base no longer matches the current base (a push bumped it), the
 * counter resets — so the fourth segment disappears and numbering restarts at 1.
 */

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export const COUNTER_FILENAME = ".installer-build.json";

/** Digits per position in the suffix encoding (1..9). */
const RADIX = 9;

const BASE_RE = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/;

export type BaseVersion = { core: string; label: string };

export type Allocation = {
  base: string;
  build: number;
  suffix: string;
  version: string;
  /** True when the stored counter belonged to a different base and was reset. */
  reset: boolean;
};

/**
 * Resolve the package output directory. `PACKAGE_DIR` (if set) is interpreted
 * relative to the repo root so the build does not depend on the caller's cwd.
 */
export function resolvePackageDir(root: string): string {
  const env = process.env.PACKAGE_DIR;
  if (!env) return join(root, "..", "data", "package");
  return resolve(root, env);
}

export function parseBaseVersion(base: string): BaseVersion {
  const match = base.match(BASE_RE);
  if (!match) {
    throw new Error(
      `Invalid base version "${base}" — expected <major>.<minor>.<patch>[-label]`,
    );
  }
  return { core: `${match[1]}.${match[2]}.${match[3]}`, label: match[4] ? `-${match[4]}` : "" };
}

export function encodeBuildSuffix(n: number): string {
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`Build number must be a positive integer, received ${String(n)}`);
  }
  const block = Math.floor((n - 1) / RADIX);
  const digit = n - block * RADIX;
  return "9".repeat(block) + String(digit);
}

export function formatBuildVersion(base: string, n: number): string {
  const { core, label } = parseBaseVersion(base);
  return `${core}.${encodeBuildSuffix(n)}${label}`;
}

async function readPreviousBuild(counterPath: string, base: string): Promise<{ build: number; reset: boolean }> {
  if (!existsSync(counterPath)) return { build: 0, reset: false };

  const raw = await readFile(counterPath, "utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Corrupt installer build counter at ${counterPath}: invalid JSON (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Corrupt installer build counter at ${counterPath}: expected a JSON object`);
  }

  const { base: storedBase, build: storedBuild } = parsed as { base?: unknown; build?: unknown };
  if (typeof storedBase !== "string") {
    throw new Error(`Corrupt installer build counter at ${counterPath}: "base" must be a string`);
  }
  if (storedBase !== base) return { build: 0, reset: true };
  if (typeof storedBuild !== "number" || !Number.isInteger(storedBuild) || storedBuild < 0) {
    throw new Error(
      `Corrupt installer build counter at ${counterPath}: "build" must be a non-negative integer`,
    );
  }
  return { build: storedBuild, reset: false };
}

/**
 * Allocate the next build number for `base` and persist it.
 *
 * The counter is written *before* compilation so a failed build still consumes
 * a number — monotonicity and collision-freedom beat compactness.
 */
export async function allocateInstallerVersion(opts: { pkgDir: string; base: string }): Promise<Allocation> {
  const { pkgDir, base } = opts;
  parseBaseVersion(base);

  const counterPath = join(pkgDir, COUNTER_FILENAME);
  const { build: previous, reset } = await readPreviousBuild(counterPath, base);
  const build = previous + 1;
  const suffix = encodeBuildSuffix(build);

  await mkdir(pkgDir, { recursive: true });
  await writeFile(counterPath, `${JSON.stringify({ base, build }, null, 2)}\n`, "utf-8");

  return { base, build, suffix, version: formatBuildVersion(base, build), reset };
}
