import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_DICTATION } from "../../../_shared/types/dictation";
import { initConfigWatcher } from "./load";

describe("initConfigWatcher safety (2026-12-08 incident)", () => {
  test("invalid config aborts startup and leaves the original bytes untouched", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vsh-config-invalid-boot-"));
    const raw = '{"providers": [';
    await writeFile(join(dir, "config.json"), raw);

    await expect(initConfigWatcher(dir, () => {})).rejects.toThrow(/invalid config/i);

    expect(readFileSync(join(dir, "config.json"), "utf8")).toBe(raw);
    expect((await readdir(dir)).some((f) => f.startsWith("config.json.corrupt-"))).toBe(true);
  });

  test("does not rewrite a config with unknown keys (would delete them)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vsh-config-unknown-"));
    const raw = JSON.stringify(
      {
        providers: [],
        dictation: DEFAULT_DICTATION,
        myCustomNote: "keep me",
      },
      null,
      2,
    ) + "\n";
    await writeFile(join(dir, "config.json"), raw);

    const watcher = await initConfigWatcher(dir, () => {});
    watcher.unsubscribe();

    expect(readFileSync(join(dir, "config.json"), "utf8")).toBe(raw);
  });

  test("does not rewrite an already-migrated config on the next boot", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vsh-config-boot-"));
    await writeFile(
      join(dir, "config.json"),
      JSON.stringify({
        providers: [
          {
            displayName: "Keep Me",
            baseUrl: "http://localhost:1/test",
            models: [{ displayName: "m", modelName: "m" }],
          },
        ],
        dictation: DEFAULT_DICTATION,
      }),
    );

    const first = await initConfigWatcher(dir, () => {});
    first.unsubscribe();

    const configPath = join(dir, "config.json");
    const settled = await readFile(configPath, "utf8");
    expect(JSON.parse(settled).providers[0].displayName).toBe("Keep Me");
    const mtimeBefore = statSync(configPath).mtimeMs;
    await Bun.sleep(30);

    const second = await initConfigWatcher(dir, () => {});
    second.unsubscribe();

    expect(readFileSync(configPath, "utf8")).toBe(settled);
    expect(statSync(configPath).mtimeMs).toBe(mtimeBefore);
  });
});
