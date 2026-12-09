import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { migrateConfig } from "./migrate";
import type { ConfigFile } from "../../../_shared/types";
import { DEFAULT_DICTATION } from "../../../_shared/types/dictation";

describe("migrateConfig", () => {
  test("converts legacy agents to AgentSettings format", () => {
    const legacy: ConfigFile = {
      providers: [],
      agents: {
        testAgent: {
          providerName: "Local",
          modelName: "Big",
          maxSteps: 30,
        },
      },
    } as any;

    const result = migrateConfig(legacy);

    expect(result.agents?.testAgent.providerName).toBe("Local");
    expect(result.agents?.testAgent.modelName).toBe("Big");
    expect(result.agents?.testAgent.maxSteps).toBe(30);
  });

  test("defaults skillMds to empty array", () => {
    const legacy: ConfigFile = {
      providers: [],
      agents: {
        testAgent: { providerName: "Local" },
      },
    } as any;

    const result = migrateConfig(legacy);

    expect(result.agents?.testAgent.skillMds).toEqual([]);
  });

  test("preserves agentMd if present", () => {
    const legacy: ConfigFile = {
      providers: [],
      agents: {
        testAgent: {
          providerName: "Local",
          agentMd: { mode: "existing" as const, path: "/path/to/md" },
        },
      },
    } as any;

    const result = migrateConfig(legacy);

    expect(result.agents?.testAgent.agentMd).toEqual({ mode: "existing", path: "/path/to/md" });
  });

  test("backfills dictation for a config that predates the vox feature", () => {
    const legacy = JSON.parse(
      readFileSync(new URL("./__fixtures__/legacy-config-no-dictation.json", import.meta.url), "utf8"),
    ) as ConfigFile;
    const result = migrateConfig(legacy);
    expect(result.dictation).toEqual(DEFAULT_DICTATION);
  });

  test("preserves agent fields outside the legacy whitelist", () => {
    const legacy = JSON.parse(
      readFileSync(new URL("./__fixtures__/legacy-config-no-dictation.json", import.meta.url), "utf8"),
    ) as ConfigFile;
    const result = migrateConfig(legacy);
    const agent = result.agents?.Legacy;
    expect(agent?.color).toBe("#ff00ff");
    expect(agent?.additionalSystemInfo?.sections).toEqual(["todoList"]);
    expect(agent?.systemPromptSections?.todoList).toBe(true);
    expect(agent?.workspaceManifest?.maxDepth).toBe(5);
  });

  test("returns empty agents when agents is missing", () => {
    const legacy: ConfigFile = {
      providers: [],
    };

    const result = migrateConfig(legacy);

    expect(result.agents).toEqual({});
  });
});
