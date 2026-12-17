import { describe, expect, test } from "bun:test";
import { buildSpawnEnv, mergePathValues } from "./spawn-env";

describe("mergePathValues", () => {
  test("drops empties, dedupes, preserves first-seen order", () => {
    expect(mergePathValues(["/a:/b", undefined, "/b:/c", "", "/a:/d"])).toBe(
      "/a:/b:/c:/d"
    );
  });

  test("returns empty string when nothing provided", () => {
    expect(mergePathValues([undefined, "", undefined])).toBe("");
  });
});

describe("buildSpawnEnv", () => {
  test("prepends login PATH ahead of the process PATH (deduped)", () => {
    const env = buildSpawnEnv({
      baseEnv: { PATH: "/usr/bin:/usr/local/bin", HOME: "/home/u", DROP: undefined },
      resolveLoginPath: () => "/login/bin:/usr/bin",
    });
    expect(env.PATH).toBe("/login/bin:/usr/bin:/usr/local/bin");
    expect(env.HOME).toBe("/home/u");
    expect("DROP" in env).toBe(false);
  });

  test("config override PATH wins over the augmented PATH", () => {
    const env = buildSpawnEnv({
      baseEnv: { PATH: "/usr/bin" },
      overrides: { PATH: "/custom/bin", FOO: "bar" },
      resolveLoginPath: () => "/login/bin",
    });
    expect(env.PATH).toBe("/custom/bin");
    expect(env.FOO).toBe("bar");
  });

  test("falls back to process PATH when login resolution returns null", () => {
    const env = buildSpawnEnv({
      baseEnv: { PATH: "/usr/bin:/bin" },
      resolveLoginPath: () => null,
    });
    expect(env.PATH).toBe("/usr/bin:/bin");
  });
});
