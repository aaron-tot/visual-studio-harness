import { watch, existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import type { ConfigFile } from "../../../_shared/types";
import { PRECONFIGURED_PROVIDERS } from "../../../_shared/provider-registry";
import { loadConfig, saveConfig } from "../storage/config";
import { migrateConfig } from "./migrate";
import { listAgents, writeAgent } from "../rest/agents";
import { loadSeedJoinersDefaults } from "../features/mds/paths";
import { getSearchProviderRegistry } from "../features/tools/host/search-provider-registry";
import { buildDefaultSearchProviders } from "./migrate";
import { DEFAULT_ADDITIONAL_SYSTEM_INFO, DEFAULT_PHONE_UI } from "../../../_shared/types/config";
import { DEFAULT_DICTATION } from "../../../_shared/types/dictation";

/**
 * Configuration loader with live fs.watch reload.
 *
 * 🚫  FOR AI AGENTS: NEVER call initConfigWatcher with a production data directory
 *     (/home/aaron/.config/visual-studio-harness/). This function writes to config.json.
 *     Only the running application binary should invoke this at startup.
 *     Tests must use a temporary directory.
 */
export interface ConfigWatcher {
  config: ConfigFile;
  unsubscribe: () => void;
}

export async function initConfigWatcher(
  dataDir: string,
  onChange: (config: ConfigFile) => void,
  mode = "dev"
): Promise<ConfigWatcher> {
  const configPath = join(dataDir, "config.json");

  // Empty placeholder only — session data lives in visual-studio-harness.db, not under here.
  await mkdir(join(dataDir, "sessions"), { recursive: true });

  // Create default config file only when it truly does not exist. A file that
  // exists but is invalid must never be replaced with defaults.
  let config: ConfigFile;
  if (!existsSync(configPath)) {
    const defaultConfig: ConfigFile = {
      dictation: DEFAULT_DICTATION,
      providers: PRECONFIGURED_PROVIDERS.map((d) => ({
        displayName: d.name,
        baseUrl: d.baseUrl,
        models: d.defaultModels ?? [{ displayName: "Default Model", modelName: "default" }],
        ...(d.id === "test" ? { test: true } : {}),
      })),
      searchProviders: buildDefaultSearchProviders(),
      defaultProvider: "OpenCode Zen",
      defaultModel: "Default Model",
      agents: {},
      subagent: {
        maxConcurrent: 1,
        slotBusyPolicy: "ask",
        slotPollIntervalSec: 5,
        slotWaitTimeoutSec: 300,
      },
      headless: false,
      workspaceManifest: {},
      additionalSystemInfo: DEFAULT_ADDITIONAL_SYSTEM_INFO,
      phoneUi: DEFAULT_PHONE_UI,
      testModels: {
        model1000: { tokensPerSecond: 250 },
        "model-mixed": { tokensPerSecond: 250 },
        "model-alltools": { tokensPerSecond: 250 },
        toolsV2: { tokensPerSecond: 250 },
        "model-slow": { tokensPerSecond: 50 },
      },
      systemPromptJoiners: (await loadSeedJoinersDefaults(mode)) ?? {
        start: "",
        preGlobal: "<global>",
        postGlobal: "</global>",
        preAgent: "<agent>",
        postAgent: "</agent>",
        preSkills: "<skills>",
        postSkills: "</skills>",
        preProject: "<project>",
        postProject: "</project>",
        preRuntime: "<runtime>",
        postRuntime: "</runtime>",
        preTodoList: "<todoList>",
        postTodoList: "</todoList>",
        preWorkspaceManifest: "<workspaceManifest>",
        postWorkspaceManifest: "</workspaceManifest>",
        preExtras: "<extras>",
        postExtras: "</extras>",
        end: "",
      },
    };
    await saveConfig(dataDir, defaultConfig);
    config = migrateConfig(defaultConfig);
  } else {
    // loadConfig preserves invalid files and throws. Do not catch that here:
    // starting with defaults is how the production config was destroyed.
    const raw = await readFile(configPath, "utf-8");
    config = migrateConfig(await loadConfig(dataDir));

    // Persist only when migration actually changed the document. The old code
    // saved on every boot, which made a transient bad parse destructive.
    let onDisk: unknown;
    try {
      onDisk = JSON.parse(raw);
    } catch {
      onDisk = undefined;
    }
    const unknownKeys =
      onDisk && typeof onDisk === "object" && !Array.isArray(onDisk)
        ? Object.keys(onDisk).filter((k) => !(k in config))
        : [];
    if (unknownKeys.length > 0) {
      // Zod strips unknown keys on parse. Rewriting would delete a hand-added
      // or newer-build field permanently, so keep the raw file untouched.
      console.warn(
        `[config] Preserving unknown key(s) and not rewriting config.json: ${unknownKeys.join(", ")}`,
      );
    } else if (onDisk === undefined || !isDeepStrictEqual(onDisk, config)) {
      await saveConfig(dataDir, config);
    }
  }

  // Initialize search provider registry
  if (config.searchProviders) {
    const registry = getSearchProviderRegistry();
    registry.setAll(config.searchProviders);
  }

  if (config.agents) {
    const existingFiles = await listAgents(dataDir);
    const fileKeys = new Set(existingFiles.map((a) => a.key));
    for (const [key, settings] of Object.entries(config.agents)) {
      if (!fileKeys.has(key)) {
        await writeAgent(dataDir, key, settings);
      }
    }
  }

  let watcher: ReturnType<typeof watch> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let lastRaw = "";

  try {
    lastRaw = await Bun.file(configPath).text();
  } catch {
    lastRaw = "";
  }

  const reloadIfChanged = async () => {
    try {
      const raw = await Bun.file(configPath).text();
      if (raw === lastRaw) return;
      lastRaw = raw;
      config = migrateConfig(await loadConfig(dataDir));
      // Update search provider registry on config change
      if (config.searchProviders) {
        const registry = getSearchProviderRegistry();
        registry.setAll(config.searchProviders);
      }
      onChange(config);
    } catch (err) {
      // Keep the last valid config in memory. loadConfig has already preserved
      // the invalid file; never write over it.
      console.error("[config] Reload rejected invalid config; keeping last good config:", err);
    }
  };

  try {
    watcher = watch(configPath, () => {
      void reloadIfChanged();
    });
  } catch (err) {
    console.error("Config file watch unavailable, falling back to poll:", err);
  }

  // Poll as backup when watch is missing or flaky (e.g. EMFILE)
  pollTimer = setInterval(() => {
    void reloadIfChanged();
  }, 2000);

  return {
    config,
    unsubscribe: () => {
      watcher?.close();
      if (pollTimer) clearInterval(pollTimer);
    },
  };
}
