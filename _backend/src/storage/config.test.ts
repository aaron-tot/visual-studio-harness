import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_DICTATION } from "../../../_shared/types/dictation";
import { ConfigFileSchema } from "../config/schema";
import { loadConfig, saveConfig } from "./config";

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "vsh-config-safety-"));
}

function validConfig(provider = "A") {
  return ConfigFileSchema.parse({
    providers: [
      {
        displayName: provider,
        baseUrl: "http://localhost:1/test",
        models: [{ displayName: "m", modelName: "m" }],
      },
    ],
    dictation: DEFAULT_DICTATION,
  });
}

describe("loadConfig safety (2026-12-08 incident)", () => {
  test("preserves invalid JSON verbatim and throws instead of returning a stub", async () => {
    const dir = await tempDir();
    const raw = '{"providers": [';
    await writeFile(join(dir, "config.json"), raw);

    await expect(loadConfig(dir)).rejects.toThrow(/invalid config/i);

    const files = await readdir(dir);
    const corrupt = files.find((f) => f.startsWith("config.json.corrupt-"));
    expect(corrupt).toBeTruthy();
    expect(await readFile(join(dir, corrupt!), "utf8")).toBe(raw);
  });

  test("preserves a schema-invalid config and throws", async () => {
    const dir = await tempDir();
    const raw = JSON.stringify({ providers: "not-an-array", dictation: DEFAULT_DICTATION });
    await writeFile(join(dir, "config.json"), raw);

    await expect(loadConfig(dir)).rejects.toThrow(/invalid config/i);

    const files = await readdir(dir);
    const corrupt = files.find((f) => f.startsWith("config.json.corrupt-"));
    expect(corrupt).toBeTruthy();
    expect(await readFile(join(dir, corrupt!), "utf8")).toBe(raw);
  });
});

describe("saveConfig atomicity", () => {
  test("writes config.json and keeps the previous valid file as .prev", async () => {
    const dir = await tempDir();

    const cfg1 = validConfig("A");
    await saveConfig(dir, cfg1);
    const written1 = await readFile(join(dir, "config.json"), "utf8");

    const cfg2 = validConfig("B");
    await saveConfig(dir, cfg2);
    const written2 = await readFile(join(dir, "config.json"), "utf8");

    expect(written2).not.toBe(written1);
    expect(await readFile(join(dir, "config.json.prev"), "utf8")).toBe(written1);
    expect((await readdir(dir)).some((f) => f.includes(".tmp-"))).toBe(false);
  });
});
