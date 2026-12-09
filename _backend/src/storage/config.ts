import { existsSync } from "node:fs";
import { chmod, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ConfigFile, ProviderConfig, SearchProviderConfig, SearchProviderType } from "../../../_shared/types/config";
import { DEFAULT_DICTATION } from "../../../_shared/types/dictation";
import { ConfigFileSchema } from "../config/schema";

/** Known-good OpenAI-compatible base for OpenCode Zen template. */
export const OPENCODE_ZEN_BASE_URL = "https://opencode.ai/zen/v1";

/** Old prod defaults pointed at the web app, not the API. */
const LEGACY_ZEN_BASE_URLS = new Set([
  "https://app.opencode.ai/api/chat",
  "https://app.opencode.ai/api/chat/",
  "https://opencode.ai/api/chat",
  "https://opencode.ai/api/chat/",
]);

/** Thrown when config.json exists but cannot be read/parsed/validated. */
export class ConfigValidationError extends Error {
  constructor(
    message: string,
    readonly configPath: string,
    readonly corruptPath?: string,
  ) {
    super(message);
    this.name = "ConfigValidationError";
  }
}

function normalizeProviders(providers: ProviderConfig[]): { providers: ProviderConfig[]; changed: boolean } {
  let changed = false;
  const next = providers.map((p) => {
    if (p.displayName === "OpenCode Zen" && LEGACY_ZEN_BASE_URLS.has((p.baseUrl || "").trim())) {
      changed = true;
      return { ...p, baseUrl: OPENCODE_ZEN_BASE_URL };
    }
    return p;
  });
  return { providers: next, changed };
}

async function preserveCorruptConfig(filePath: string, raw: string): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let target = `${filePath}.corrupt-${stamp}`;
  let suffix = 0;
  while (existsSync(target)) target = `${filePath}.corrupt-${stamp}-${++suffix}`;
  await writeFile(target, raw, "utf-8");
  // config.json can contain provider API keys.
  await chmod(target, 0o600).catch(() => {});
  return target;
}

/** Atomic write: temp file + fsync + rename. */
async function atomicWrite(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const fh = await open(tmp, "w");
  try {
    await fh.writeFile(content, "utf-8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  // Retry a transient Windows/AV/editor lock. NEVER delete the live config:
  // if the retry fails, the original stays and the tmp file is cleaned up.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await rename(tmp, filePath);
      return;
    } catch (err) {
      if (attempt === 4) {
        await rm(tmp, { force: true });
        throw err;
      }
      await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
    }
  }
}

/**
 * Load config.json.
 *
 * A file that fails JSON or schema validation is preserved verbatim as
 * `config.json.corrupt-<timestamp>` and this function throws. It MUST NOT
 * return a fallback: doing so previously caused the fallback to be persisted
 * over the real production config (2026-12-08 incident).
 */
export async function loadConfig(dataDir: string): Promise<ConfigFile> {
  const filePath = join(dataDir, "config.json");
  let raw: string;
  try {
    raw = await readFile(filePath, "utf-8");
  } catch (err) {
    throw new ConfigValidationError(
      `Cannot read config at ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
      filePath,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const corruptPath = await preserveCorruptConfig(filePath, raw);
    console.error(`[config] Invalid JSON preserved at ${corruptPath}: ${err instanceof Error ? err.message : String(err)}`);
    throw new ConfigValidationError(`Invalid config JSON at ${filePath}`, filePath, corruptPath);
  }

  let config: ConfigFile;
  try {
    config = ConfigFileSchema.parse(parsed) as ConfigFile;
  } catch (err) {
    const corruptPath = await preserveCorruptConfig(filePath, raw);
    console.error(`[config] Invalid config preserved at ${corruptPath}: ${err instanceof Error ? err.message : String(err)}`);
    throw new ConfigValidationError(`Invalid config at ${filePath}`, filePath, corruptPath);
  }

  // Fail loudly when zod strips unknown keys — a key missing from the schema
  // is dead config (silently has no effect). Keeps strip semantics (loading
  // never bricks), but surfaces drift in logs.
  const dropped = Object.keys(parsed as Record<string, unknown>).filter((k) => !(k in config));
  if (dropped.length > 0) {
    console.warn(`[config] Dropped unknown key(s) on load: ${dropped.join(", ")}`);
  }

  const { providers } = normalizeProviders(config.providers);
  // Do not write here. initConfigWatcher compares the migrated result with
  // disk and saves only when a migration actually changed something.
  return { ...config, providers };
}

export async function saveConfig(dataDir: string, config: ConfigFile): Promise<void> {
  const filePath = join(dataDir, "config.json");
  const valid = ConfigFileSchema.parse(config);
  const { providers } = normalizeProviders(valid.providers);
  const out = { ...valid, providers };
  const content = JSON.stringify(out, null, 2) + "\n";

  // Keep the last valid config before replacing it.
  try {
    const prev = await readFile(filePath, "utf-8");
    await atomicWrite(`${filePath}.prev`, prev);
  } catch {
    /* no previous file */
  }

  await atomicWrite(filePath, content);
  await chmod(filePath, 0o600).catch(() => {});
}
