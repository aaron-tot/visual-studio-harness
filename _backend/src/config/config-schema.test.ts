import { describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConfigFile } from "../../../_shared/types";
import { getAgentSettings } from "../features/agents/runtime-settings";
import { loadConfig, saveConfig } from "../storage/config";
import { ConfigFileSchema } from "./schema";
import { migrateConfig } from "./migrate";
import { DEFAULT_DICTATION } from "../../../_shared/types/dictation";

const LEGACY_FIXTURE = readFileSync(
  new URL("./__fixtures__/legacy-config-no-dictation.json", import.meta.url),
  "utf8",
);

describe("legacy config compatibility (2026-12-08 incident)", () => {
  test("a config without dictation loads with DEFAULT_DICTATION", () => {
    const parsed = ConfigFileSchema.parse(JSON.parse(LEGACY_FIXTURE));
    expect(parsed.dictation).toEqual(DEFAULT_DICTATION);
  });

  test("a config without autoContinueHideFromChat loads with it disabled", () => {
    const raw = JSON.parse(LEGACY_FIXTURE);
    expect(raw.autoContinueHideFromChat).toBeUndefined();
    const parsed = ConfigFileSchema.parse(raw);
    expect(parsed.autoContinueHideFromChat).toBe(false);
  });

  test("autoContinueHideFromChat round-trips when explicitly enabled", () => {
    const parsed = ConfigFileSchema.parse({ providers: [], autoContinueHideFromChat: true });
    expect(parsed.autoContinueHideFromChat).toBe(true);
  });

  test("a null dictation block is treated as unset, not a fatal error", () => {
    const parsed = ConfigFileSchema.parse({ providers: [], dictation: null });
    expect(parsed.dictation).toEqual(DEFAULT_DICTATION);
  });

  test("a partial dictation block keeps supplied fields and fills the rest", () => {
    const parsed = ConfigFileSchema.parse({
      providers: [],
      dictation: { enabled: true, enginePath: "/x" },
    });
    expect(parsed.dictation.enabled).toBe(true);
    expect(parsed.dictation.enginePath).toBe("/x");
    expect(parsed.dictation.port).toBe(DEFAULT_DICTATION.port);
  });

  test("loadConfig preserves providers instead of returning the fallback stub", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vsh-legacy-config-"));
    await writeFile(join(dir, "config.json"), LEGACY_FIXTURE);
    const cfg = await loadConfig(dir);
    expect(cfg.providers.map((p) => p.displayName)).toEqual(["Test"]);
    expect(cfg.dictation).toEqual(DEFAULT_DICTATION);
  });

  test("legacy config survives load → migrate → save → load", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vsh-legacy-roundtrip-"));
    await writeFile(join(dir, "config.json"), LEGACY_FIXTURE);
    const first = migrateConfig(await loadConfig(dir));
    await saveConfig(dir, first);
    const second = await loadConfig(dir);
    expect(second.providers.map((p) => p.displayName)).toEqual(["Test"]);
    expect(second.dictation).toEqual(DEFAULT_DICTATION);
    expect(second.agents?.Legacy?.color).toBe("#ff00ff");
  });
});

describe("ConfigFileSchema round-trip (spec §6)", () => {
  test("preserves toolExecutionMode, permissionRequestTimeout*, systemPromptBase", () => {
    const out = ConfigFileSchema.parse({
      providers: [],
      dictation: DEFAULT_DICTATION,
      toolExecutionMode: "concurrent",
      permissionRequestTimeoutEnabled: true,
      permissionRequestTimeoutMs: 5000,
      systemPromptBase: { mode: "existing", path: "/x/prompt.md" },
    });
    expect(out.toolExecutionMode).toBe("concurrent");
    expect(out.permissionRequestTimeoutEnabled).toBe(true);
    expect(out.permissionRequestTimeoutMs).toBe(5000);
    expect(out.systemPromptBase?.path).toBe("/x/prompt.md");
  });

  test("applies defaults when keys absent", () => {
    const out = ConfigFileSchema.parse({ providers: [], dictation: DEFAULT_DICTATION });
    expect(out.toolExecutionMode).toBe("sequential");
    expect(out.permissionRequestTimeoutEnabled).toBe(false);
    expect(out.permissionRequestTimeoutMs).toBe(120000);
    expect(out.systemPromptBase).toBeUndefined();
  });
});

describe("loadConfig drift guard (spec §5)", () => {
  test("drops unknown keys with a warning, preserves known keys", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vsh-config-drift-"));
    await writeFile(
      join(dir, "config.json"),
      JSON.stringify({ providers: [], dictation: DEFAULT_DICTATION, toolExecutionMode: "sequential", madeUpKey: "should-warn" }),
    );
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const cfg = await loadConfig(dir);
      expect(cfg.toolExecutionMode).toBe("sequential");
      expect("madeUpKey" in cfg).toBe(false);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("getAgentSettings systemPromptBase fallback (spec §3)", () => {
  const globalCfg = {
    providers: [],
    dictation: DEFAULT_DICTATION,
    systemPromptBase: { mode: "inline" as const, content: "global" },
  } as ConfigFile;

  test("per-agent override wins over config default", () => {
    const merged = getAgentSettings(
      { providerName: "x", modelName: "m", systemPromptBase: { mode: "inline", content: "agent" } },
      globalCfg,
    );
    expect(merged.systemPromptBase?.content).toBe("agent");
  });

  test("config-level systemPromptBase is the fallback", () => {
    const merged = getAgentSettings({ providerName: "x", modelName: "m" }, globalCfg);
    expect(merged.systemPromptBase?.content).toBe("global");
  });
});
