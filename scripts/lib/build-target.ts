/**
 * Shared helpers for resolving build-target artifacts (executable suffix and the
 * sqlite-vec native extension). Used by scripts/build-prod.ts and
 * scripts/build-installer.ts so the cross-compile rules live in one place.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Bun appends the executable extension automatically when compiling for a
 * foreign target (e.g. `.exe` for `bun-windows-*`), so the portable binary the
 * installer wraps is named `VSH_v{ver}-windows-x64-modern-.exe`, not the
 * extensionless name previously assumed (which made Windows installer builds
 * fail with "Portable binary not found").
 */
export function exeSuffixForTarget(t: string): string {
  return t.startsWith("bun-windows") ? ".exe" : "";
}

/**
 * Map a bun target triple to the sqlite-vec platform package that provides the
 * native vector-search extension, plus the name of the shared lib inside it.
 * Platform packages are installed as siblings of the resolved `sqlite-vec`
 * package:
 *   sqlite-vec-linux-x64/vec0.so
 *   sqlite-vec-windows-x64/vec0.dll
 *   sqlite-vec-darwin-arm64/vec0.dylib
 *
 * Returns null when the platform package for this target isn't installed.
 *
 * @param root repo root, used to locate the vendored cross-compile fallback.
 */
export function vec0LibForTarget(
  root: string,
  vecRoot: string,
  t: string,
): { filename: string; path: string; platform: string } | null {
  const arch = t.includes("arm64") ? "arm64" : "x64";
  let platform: string;
  let filename: string;
  if (t.startsWith("bun-windows")) {
    platform = `windows-${arch}`;
    filename = "vec0.dll";
  } else if (t.startsWith("bun-darwin")) {
    platform = `darwin-${arch}`;
    filename = "vec0.dylib";
  } else {
    platform = `linux-${arch}`;
    filename = "vec0.so";
  }
  const libPath = join(vecRoot, `sqlite-vec-${platform}`, filename);
  if (existsSync(libPath)) return { filename, path: libPath, platform };

  // Fall back to a vendored copy so cross-compiles (notably Linux→Windows) work
  // even when the foreign-platform package isn't materialized by `bun install`
  // (e.g. vendor/sqlite-vec-windows-x64/vec0.dll for bun-windows-x64 targets).
  const vendored = join(root, "vendor", `sqlite-vec-${platform}`, filename);
  if (existsSync(vendored)) return { filename, path: vendored, platform };

  return null;
}
