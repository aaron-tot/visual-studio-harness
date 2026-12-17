import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  COUNTER_FILENAME,
  allocateInstallerVersion,
  encodeBuildSuffix,
  formatBuildVersion,
  parseBaseVersion,
} from "./build-version";

const BASE = "0.0.44-alpha";

describe("encodeBuildSuffix", () => {
  test("counts 1..9 in the first position", () => {
    expect([1, 2, 8, 9].map(encodeBuildSuffix)).toEqual(["1", "2", "8", "9"]);
  });

  test("appends a position after the first saturates", () => {
    expect(encodeBuildSuffix(10)).toBe("91");
    expect(encodeBuildSuffix(18)).toBe("99");
    expect(encodeBuildSuffix(19)).toBe("991");
    expect(encodeBuildSuffix(27)).toBe("999");
    expect(encodeBuildSuffix(28)).toBe("9991");
  });

  test("never emits a zero digit", () => {
    for (let n = 1; n <= 200; n++) expect(encodeBuildSuffix(n)).not.toContain("0");
  });

  test("rejects non-positive and fractional numbers", () => {
    for (const bad of [0, -1, 1.5, Number.NaN]) expect(() => encodeBuildSuffix(bad)).toThrow();
  });
});

describe("parseBaseVersion", () => {
  test("splits core and label", () => {
    expect(parseBaseVersion(BASE)).toEqual({ core: "0.0.44", label: "-alpha" });
    expect(parseBaseVersion("1.2.3")).toEqual({ core: "1.2.3", label: "" });
  });

  test("rejects malformed and already-suffixed versions", () => {
    for (const bad of ["", "0.0", "0.0.44.1-alpha", "not-a-version"]) {
      expect(() => parseBaseVersion(bad)).toThrow();
    }
  });
});

describe("formatBuildVersion", () => {
  test("preserves the pre-release label after the build suffix", () => {
    expect(formatBuildVersion(BASE, 1)).toBe("0.0.44.1-alpha");
    // Build 19 is the first allocation that encodes as three digits ("991").
    expect(formatBuildVersion(BASE, 19)).toBe("0.0.44.991-alpha");
    expect(formatBuildVersion("1.0.0", 3)).toBe("1.0.0.3");
  });
});

describe("allocateInstallerVersion", () => {
  async function withTempPkgDir<T>(fn: (pkgDir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), "vsh-build-version-"));
    try {
      return await fn(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  test("first allocation is build 1", async () => {
    await withTempPkgDir(async (pkgDir) => {
      const alloc = await allocateInstallerVersion({ pkgDir, base: BASE });
      expect(alloc).toMatchObject({ build: 1, suffix: "1", version: "0.0.44.1-alpha", reset: false });
    });
  });

  test("successive allocations increment and persist", async () => {
    await withTempPkgDir(async (pkgDir) => {
      const versions: string[] = [];
      for (let i = 0; i < 10; i++) {
        versions.push((await allocateInstallerVersion({ pkgDir, base: BASE })).version);
      }
      expect(versions[0]).toBe("0.0.44.1-alpha");
      expect(versions[9]).toBe("0.0.44.91-alpha");

      const stored = JSON.parse(await readFile(join(pkgDir, COUNTER_FILENAME), "utf-8"));
      expect(stored).toEqual({ base: BASE, build: 10 });
    });
  });

  test("resets when the base version advanced", async () => {
    await withTempPkgDir(async (pkgDir) => {
      await allocateInstallerVersion({ pkgDir, base: BASE });
      await allocateInstallerVersion({ pkgDir, base: BASE });
      const alloc = await allocateInstallerVersion({ pkgDir, base: "0.0.45-alpha" });
      expect(alloc).toMatchObject({ build: 1, version: "0.0.45.1-alpha", reset: true });
    });
  });

  test("fails loudly on corrupt counters", async () => {
    await withTempPkgDir(async (pkgDir) => {
      const counterPath = join(pkgDir, COUNTER_FILENAME);

      await writeFile(counterPath, "{not json", "utf-8");
      await expect(allocateInstallerVersion({ pkgDir, base: BASE })).rejects.toThrow(/invalid JSON/);

      await writeFile(counterPath, JSON.stringify({ base: BASE, build: "3" }), "utf-8");
      await expect(allocateInstallerVersion({ pkgDir, base: BASE })).rejects.toThrow(/non-negative integer/);

      await writeFile(counterPath, JSON.stringify([1, 2]), "utf-8");
      await expect(allocateInstallerVersion({ pkgDir, base: BASE })).rejects.toThrow(/expected a JSON object/);
    });
  });
});
