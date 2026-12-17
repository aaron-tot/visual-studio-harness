import Fastify from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import { join, resolve } from "node:path";
import { mkdir, appendFile, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { initConfigWatcher } from "./config/load";
import { registerConfigRoutes } from "./rest/config";
import { registerDictationRoutes } from "./rest/dictation";
import { DictationEngine } from "./features/dictation/engine";
import { DEFAULT_DICTATION } from "../../_shared/types/dictation";
import { registerOAuthRoutes } from "./rest/oauth";
import { registerSessionRoutes } from "./rest/sessions";
import { registerMessageRoutes } from "./rest/messages";
import { registerFsRoutes } from "./rest/fs";
import { registerPermsRoutes } from "./rest/perms";
import { registerWsHandler, closeAllConnections } from "./ws/handler";
import { broadcastConfig } from "./ws/configPush";
import { registerOpenUrlRoutes } from "./rest/open-url";
import { registerMdsRoutes } from "./rest/mds";
import { registerToolsRoutes } from "./rest/tools";
import { registerSkillsRoutes } from "./rest/skills";
import { registerAgentsRoutes } from "./rest/agents";
import { registerPlansRoutes } from "./rest/plans";
import { registerNotesRoutes } from "./rest/notes";
import { registerAuditsRoutes } from "./rest/audits";
import { registerResearchRoutes } from "./rest/research";
import { registerAuditPromptsRoutes } from "./rest/audit-prompts";
import { registerCustomToolsRoutes } from "./rest/custom-tools";
import { registerCustomChatElementsRoutes } from "./rest/custom-chat-elements";
import { registerMcpRoutes } from "./rest/mcp";
import { registerWorkspaceGraphRoutes } from "./rest/workspace-graph";
import { registerPricingRoutes } from "./rest/pricing";
import { registerSharedShellRoutes } from "./features/shared-shell/rest";
import { closeAllShells } from "./features/shared-shell/manager";
import { startShellIdleSweep, stopShellIdleSweep } from "./features/shared-shell/lifecycle";
import { registerUpdatesRoutes } from "./features/updates/rest";
import { checkForUpdates } from "./features/updates/check";
import { initPricingCache } from "./features/pricing/models-dev";
import { closeAllDbs } from "./db/client";
import { setWorkspaceGraphManager, getWorkspaceGraphManager } from "./core/workspaceGraph/service-singleton";
import { WorkspaceGraphManager } from "./core/workspaceGraph/graph-manager";
import { listSessions } from "./features/sessions/store";
import { getMcpManager } from "./features/mcp";
import { resolveDataDir, getMode, getPort } from "./paths";
import { hasEmbeddedFrontend, registerEmbeddedFrontend } from "./frontendServe";
import { createHooksSystem, setHooksSystem } from "./features/hooks";
import { ensureGlobal } from "./features/tools/perms/store";
import { setDefaultTools } from "./features/tools/perms/defaults";
import { loadLiveToolDefs } from "./features/tools";
import { seedBuiltinToolFolders } from "./features/tools/folder-seed";
import { migrateLegacyCustomTools } from "./features/custom-tools/store";
import { migrateToSqlite } from "./storage/migrate";
import { maybeBackupOnVersionChange } from "./storage/backup";
import { abortOrphanedStreamingTurns } from "./features/chat/db-trace";
import { migrateArchivedSessions } from "./features/sessions/archive";
import { startResourceLogger } from "./features/diagnostics/resource-logger";
import { releaseMemory } from "./utils/memory";
import { formatDuration } from "./utils/duration";
import { reindexWorkerPayload, runReindexWorker } from "./core/workspaceGraph/indexer/reindex-isolated";

import { ensureGlobalSystemPromptFile } from "./agent/system-prompt";
import { KnowledgeBaseService } from "./features/knowledge-base/knowledge-base-service";
import { registerKnowledgeRoutes } from "./features/knowledge-base/rest";
import { setKbService } from "./features/tools/builtins/knowledge_common";
import type { ConfigFile } from "../../_shared/types";

// Double-click / no TTY: re-launch inside a terminal so logs stay visible.
// Skip when already in a terminal, or when VISUAL_STUDIO_HARNESS_IN_TERMINAL=1 (nested / scripted).
function ensureTerminal(): void {
  if (process.stdin.isTTY) return;
  if (process.env.VISUAL_STUDIO_HARNESS_IN_TERMINAL === "1") return;
  if (process.env.VSH_HEADLESS === "1") return;
  const execName = process.execPath.split(/[/\\]/).pop() || "";
  if (!execName.startsWith("visual-studio-harness")) return;
  // Only attempt GUI terminal re-launch in a graphical session
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return;

  const self = process.execPath;
  const env = { ...process.env, VISUAL_STUDIO_HARNESS_IN_TERMINAL: "1" };
  const terminals: string[][] = [
    ["gnome-terminal", "--", self, ...process.argv.slice(1)],
    ["x-terminal-emulator", "-e", self, ...process.argv.slice(1)],
    ["konsole", "-e", self, ...process.argv.slice(1)],
    ["xterm", "-e", self, ...process.argv.slice(1)],
  ];
  for (const cmd of terminals) {
    try {
      const proc = Bun.spawn({
        cmd,
        env,
        stdout: "ignore",
        stderr: "ignore",
        stdin: "ignore",
      });
      proc.unref();
      process.exit(0);
    } catch {
      // try next terminal
    }
  }
  // Fall through and run without a terminal if none are available
}

ensureTerminal();

// Reindex-worker mode: this process was spawned by reindexWorkspaceIsolated to
// run one memory-heavy workspace parse and then exit (so the OS reclaims all of
// its memory). Do this before anything else starts, then exit. See
// core/workspaceGraph/indexer/reindex-isolated.ts.
{
  const workerPayload = reindexWorkerPayload();
  if (workerPayload) {
    await runReindexWorker(workerPayload);
  }
}

const STARTED_AT = Date.now();

const MODE = getMode();
const PORT = getPort();
const DATA_DIR = resolveDataDir();

async function initLogging() {
  const now = new Date();
  const ts = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}_${String(now.getHours()).padStart(2, "0")}-${String(now.getMinutes()).padStart(2, "0")}-${String(now.getSeconds()).padStart(2, "0")}`;
  const logDir = join(DATA_DIR, "logs");
  await mkdir(logDir, { recursive: true });
  const logFile = join(logDir, `${ts}.txt`);

  // Always log to file when running as a compiled binary
  const LOG_TO_FILE = MODE === "prod" || !!process.env.VSH_LOG_TO_FILE;

  if (LOG_TO_FILE) {
    const origLog = console.log;
    const origError = console.error;
    // Cap the mirrored file and rotate once to <file>.1 so a long-running session
    // (per-token / per-event logging, incl. the old broadcast payload dump) can't
    // grow the log without bound and fill the disk (F4). Writes are serialized so
    // the byte counter and rotation can't race concurrent appends.
    const MIRROR_MAX_BYTES = 20 * 1024 * 1024;
    let mirrorBytes = 0;
    let mirrorChain: Promise<void> = Promise.resolve();
    const rotateMirror = async () => {
      try {
        await unlink(logFile + ".1").catch(() => {});
        await rename(logFile, logFile + ".1");
      } catch {
        /* best-effort; keep appending to the current file if rotation fails */
      }
      mirrorBytes = 0;
    };
    const mirror = (line: string) => {
      mirrorChain = mirrorChain
        .then(async () => {
          if (mirrorBytes >= MIRROR_MAX_BYTES) await rotateMirror();
          await appendFile(logFile, line);
          mirrorBytes += Buffer.byteLength(line);
        })
        .catch(() => {});
    };
    console.log = (...args) => {
      origLog(...args);
      mirror(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ") + "\n");
    };
    console.error = (...args) => {
      origError(...args);
      mirror("[ERROR] " + args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ") + "\n");
    };
  }

  if (LOG_REQUESTS) {
    console.log(`Logging to ${logFile}`);
  }
}

const LOG_REQUESTS = false;

/**
 * Application entry point.
 *
 * 🚫  FOR AI AGENTS: NEVER run this directly with a production data directory.
 *     This initializes the database, loads production config, and starts the server.
 *     Tests must use a temporary DATA_DIR.
 */
async function main() {
  await initLogging().catch(() => {});

  // Safety: back up the data dir before the first mutation after a binary or
  // version change. This covers manual binary swaps and auto-updates that do
  // not run the installer. Failing to back up aborts startup (fail closed).
  try {
    const backup = await maybeBackupOnVersionChange({
      dataDir: DATA_DIR,
      appVersion: process.env.APP_VERSION,
      buildCommit: process.env.VSH_BUILD_COMMIT,
      buildTimestamp: process.env.BUILD_TIMESTAMP,
      backupDatabases: true,
    });
    if (backup.backedUp) {
      console.log(`[backup] First launch after version change — data backed up to ${backup.dir}`);
    }
  } catch (err) {
    console.error("[backup] Refusing to start without a pre-update backup:", err);
    throw err;
  }

  // Resource diagnostics (CPU/mem/heap/event-loop/disk/DB/GPU) → {DATA_DIR}/logs.
  // Both dev and prod; disable with VSH_DIAGNOSTICS=0. Guarded so it can never
  // affect startup.
  try {
    const diag = startResourceLogger(DATA_DIR, MODE);
    if (process.env.VSH_DIAGNOSTICS !== "0") {
      console.log(`[diag] resource logger -> ${diag.file}`);
    }
  } catch (err) {
    console.error("[diag] failed to start resource logger:", err);
  }

  // Unified tools: clone builtin tool folders from source defaults when missing.
  // Once present, the data copy is authoritative and never overwritten.
  try {
    const cloned = await seedBuiltinToolFolders(DATA_DIR, MODE);
    if (cloned > 0) {
      console.log(`[seed] Cloned ${cloned} builtin tool folder(s) into data/tools/builtin/`);
    }
  } catch (err) {
    console.error("Failed to seed builtin tool folders:", err);
  }

  // Unified tools: one-time migration of legacy flat custom tools
  // (`data/{mode}/custom-tools/*.json` with inline code) into the folder-per-tool
  // shape `data/tools/custom/<name>/` (ToolConfig + index.js + skill files).
  // Idempotent + non-destructive (copies, verifies, then removes the old files).
  try {
    const migrated = await migrateLegacyCustomTools(DATA_DIR);
    if (migrated > 0) {
      console.log(`[migrate] Migrated ${migrated} custom tool(s) to data/tools/custom/`);
    }
  } catch (err) {
    console.error("Failed to migrate legacy custom tools:", err);
  }

  // Initialize perms defaults from the live tool set. Uses the folder tools
  // (`data/tools/builtin/`) when present, falling back to the compiled builtins
  // (fresh installs before the first seed, or compiled binaries with no seeds).
  try {
    setDefaultTools(await loadLiveToolDefs(DATA_DIR));
  } catch (err) {
    console.error("Failed to load default tool set:", err);
  }

  // Spec: if global perms missing, create from template on first access.
  try {
    await ensureGlobal(DATA_DIR);
  } catch (err) {
    console.error("Failed to ensure globalPerms.json:", err);
    throw err;
  }

  // Spec: if global systemPromptBase.md missing, seed from defaults then always read disk.
  try {
    await ensureGlobalSystemPromptFile(DATA_DIR, MODE);
  } catch (err) {
    console.error("Failed to ensure systemPromptBase.md:", err);
  }

  // Phase A: hooks bus ready; emit sites land in Phase B
  setHooksSystem(createHooksSystem());

  const app = Fastify({
    logger: LOG_REQUESTS,
  });
  await app.register(cors, { origin: true });
  await app.register(websocket);

  let currentConfig: ConfigFile = { dictation: DEFAULT_DICTATION, providers: [] };

  // Speech-to-text child process; every setting it uses comes from config.
  const dictationEngine = new DictationEngine(() => currentConfig.dictation);

  const watcher = await initConfigWatcher(DATA_DIR, (config) => {
    currentConfig = config;
    broadcastConfig(config);
    void dictationEngine.reconcile();
    getMcpManager().reconfigure(config).catch((err) => {
      console.error("[mcp] Failed to reconfigure:", err);
    });
  }, MODE);
  currentConfig = watcher.config;

  // Initialize pricing cache (load from disk)
  await initPricingCache();

  if (!currentConfig.mcpServers || currentConfig.mcpServers.length === 0) {
    const seedPath = resolve(join(DATA_DIR, "..", "..", "seeds", "mcp", "default.json"));
    if (existsSync(seedPath)) {
      try {
        const raw = await readFile(seedPath, "utf-8");
        const seed = JSON.parse(raw);
        if (Array.isArray(seed) && seed.length > 0) {
          currentConfig.mcpServers = seed;
          console.log(`[seed] Seeded ${seed.length} MCP server(s) from ${seedPath}`);
        }
      } catch (err) {
        console.error(`[seed] Failed to load MCP seed from ${seedPath}:`, err);
      }
    }
  }

  await getMcpManager().init(currentConfig);

  // Initialize Knowledge Base (enabled/disabled by config.knowledge.enabled)
  const knowledgeService = new KnowledgeBaseService(DATA_DIR);
  await knowledgeService.init(currentConfig.knowledge, currentConfig.providers);
  setKbService(knowledgeService);

  registerConfigRoutes(app, DATA_DIR, () => currentConfig, (c) => {
    currentConfig = c;
    void dictationEngine.reconcile();
  });
  registerDictationRoutes(app, dictationEngine);
  registerOAuthRoutes(app, DATA_DIR);
  registerSessionRoutes(app, DATA_DIR);
  registerMessageRoutes(app, DATA_DIR, () => currentConfig);
  registerFsRoutes(app);
  registerPermsRoutes(app, DATA_DIR);
  registerOpenUrlRoutes(app);
  registerMdsRoutes(app, DATA_DIR);
  registerToolsRoutes(app, DATA_DIR);
  registerSkillsRoutes(app, DATA_DIR);
  registerAgentsRoutes(app, DATA_DIR);
  registerPlansRoutes(app, DATA_DIR);
  registerNotesRoutes(app, DATA_DIR);
  registerAuditsRoutes(app, DATA_DIR);
  registerAuditPromptsRoutes(app, DATA_DIR);
  registerResearchRoutes(app, DATA_DIR);
  registerCustomToolsRoutes(app, DATA_DIR);
  registerCustomChatElementsRoutes(app, DATA_DIR);
  registerMcpRoutes(app);

  // Workspace graph: create manager, register REST routes (per-workspace lookup via query param)
  registerWorkspaceGraphRoutes(app, () => getWorkspaceGraphManager());
  registerPricingRoutes(app, DATA_DIR, () => currentConfig);
  registerUpdatesRoutes(app, DATA_DIR, MODE, () => currentConfig);

  // Startup update check (prod-only; internal daily skip applies). Non-blocking.
  checkForUpdates({ dataDir: DATA_DIR, config: currentConfig, mode: MODE }).catch((err) => {
    console.error("[updates] startup check failed:", err);
  });

  registerKnowledgeRoutes(app, knowledgeService);
  registerSharedShellRoutes(app);
  // Auto-close idle unified shells (private + shared) with the documented 5-min TTL.
  startShellIdleSweep();

  // Initialize workspace graphs in background (non-blocking) — gated by workspaceGraph config
  let reconcileInterval: ReturnType<typeof setInterval> | null = null;
  if (currentConfig.workspaceGraph !== false) {
    const manager = new WorkspaceGraphManager();
    setWorkspaceGraphManager(manager);

    // Discover workspaces from non-archived sessions (non-blocking)
    (async () => {
      try {
        const sessions = await listSessions(DATA_DIR, { includeSubagents: false, includeArchived: false });
        const workspaceRoots = sessions
          .map((s) => s.workspaceRoot)
          .filter((r): r is string => !!r?.trim());

        if (workspaceRoots.length > 0) {
          const unique = [...new Set(workspaceRoots)];
          await manager.initializeFromSessions(unique, { enableWatcher: true });
          console.log(`[workspace-graph] initialized for ${unique.length} unique workspace(s) from ${workspaceRoots.length} session(s)`);
          // All workspaces are indexed concurrently; force a final full GC so the
          // combined parse working-set is released to the OS.
          releaseMemory("startup graphs");
        } else {
          console.log("[workspace-graph] no sessions with workspaceRoot found — waiting for lazy init");
        }
      } catch (err) {
        console.error("[workspace-graph] background init error:", err);
      }
    })();

    // Per-root init failure tracking so a workspace whose `start()` keeps throwing
    // (e.g. watcher/inotify ENOSPC, huge tree, near-full fs) is retried with
    // exponential backoff and eventually abandoned instead of every 5s forever.
    // Without this the reconcile loop can spawn a full reindex child on each tick,
    // a self-sustaining storm on an already memory-starved machine (F2).
    const initFailures = new Map<string, { attempts: number; nextAt: number }>();
    const initializing = new Set<string>();
    const RECONCILE_INTERVAL_MS = 5000;
    const RECONCILE_BACKOFF_BASE_MS = RECONCILE_INTERVAL_MS;
    const RECONCILE_BACKOFF_MAX_MS = 5 * 60 * 1000;
    const RECONCILE_MAX_ATTEMPTS = 6;
    let reconcileInFlight = false;

    const tryInitialize = (root: string) => {
      if (initializing.has(root)) return;
      const fail = initFailures.get(root);
      if (fail) {
        if (fail.attempts >= RECONCILE_MAX_ATTEMPTS) return; // abandoned — already logged
        if (Date.now() < fail.nextAt) return; // still backing off
      }
      initializing.add(root);
      manager
        .initializeForWorkspace(root, { enableWatcher: true })
        .then(() => { initFailures.delete(root); })
        .catch((err) => {
          const attempts = (initFailures.get(root)?.attempts ?? 0) + 1;
          if (attempts >= RECONCILE_MAX_ATTEMPTS) {
            console.error(`[workspace-graph] giving up on ${root} after ${attempts} attempts:`, err);
            initFailures.set(root, { attempts, nextAt: Infinity });
          } else {
            const delay = Math.min(RECONCILE_BACKOFF_BASE_MS * 2 ** (attempts - 1), RECONCILE_BACKOFF_MAX_MS);
            initFailures.set(root, { attempts, nextAt: Date.now() + delay });
            console.error(`[workspace-graph] init for ${root} failed (attempt ${attempts}), retrying in ${Math.round(delay / 1000)}s:`, err);
          }
        })
        .finally(() => { initializing.delete(root); });
    };

    // Periodically reconcile workspace graphs with active (non-archived) sessions
    reconcileInterval = setInterval(async () => {
      if (reconcileInFlight) return; // tick still running — skip to avoid overlap
      reconcileInFlight = true;
      try {
        const sessions = await listSessions(DATA_DIR, { includeSubagents: false, includeArchived: false });
        const activeRoots = new Set(
          sessions.map((s) => s.workspaceRoot).filter((r): r is string => !!r?.trim()).map((r) => r.replace(/[/\\]+$/, ""))
        );

        const watched = new Set(manager.activeWorkspaceRoots);

        // Start watchers for active workspaces that don't have one yet
        for (const root of activeRoots) {
          if (!watched.has(root)) tryInitialize(root);
        }

        // Stop watchers for workspaces that no longer have active sessions
        for (const root of watched) {
          if (!activeRoots.has(root)) {
            console.log(`[workspace-graph] pruning graph for ${root} — no active sessions`);
            initFailures.delete(root);
            manager.stop(root).catch(() => {});
          }
        }
      } catch { /* skip if listing fails */ } finally {
        reconcileInFlight = false;
      }
    }, RECONCILE_INTERVAL_MS);
  } else {
    console.log("[workspace-graph] disabled by config (workspaceGraph: false)");
  }

  registerWsHandler(app, () => DATA_DIR, () => currentConfig);

  // ── Graceful shutdown ────────────────────────────────────────────────
  // Close WebSocket connections, stop workspace-graph watchers, and clear the
  // reconcile interval so no timers/connections leak on exit. Must exit:
  // registering a handler disables the default terminate behavior, and
  // nodemon's hot-reload relies on SIGTERM killing the child — without
  // process.exit() the dev server never restarts.
  const shutdown = () => {
    if (reconcileInterval) clearInterval(reconcileInterval);
    stopShellIdleSweep();
    closeAllConnections();
    closeAllShells();
    getWorkspaceGraphManager()?.stopAll().catch(() => {});
    closeAllDbs();
    void dictationEngine.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  app.get("/api/health", async () => ({ status: "ok", mode: MODE, dataDir: DATA_DIR }));

  // Reload signal for coordinated full-stack refresh (dev mode).
  // startedAt is the process start time — it only changes on backend restart,
  // so the frontend can detect restarts without a reload loop.
  if (MODE === "dev") {
    app.get("/api/reload-signal", async () => ({ startedAt: STARTED_AT }));
  }

  // App info: build timestamp (baked in at compile time) + install timestamp (written by installer) + version
  app.get("/api/app-info", async () => {
    const buildTimestamp: string | undefined = (process.env as Record<string, string | undefined>).BUILD_TIMESTAMP;
    const appVersion: string | undefined = (process.env as Record<string, string | undefined>).APP_VERSION;
    let installedAt: string | null = null;
    try {
      const raw = await readFile(join(DATA_DIR, "install-info.json"), "utf-8");
      const parsed = JSON.parse(raw);
      installedAt = parsed.installedAt ?? null;
    } catch { /* file missing in dev or first run */ }
    return { buildTimestamp: buildTimestamp ?? null, installedAt, version: appVersion ?? null };
  });

  // Open a folder in the OS file manager
  app.get("/api/open-folder", async (req) => {
    const path = (req.query as Record<string, string>).path;
    if (!path) return { ok: false, error: "Missing path query param" };
    const fullPath = resolve(import.meta.dir, "..", "..", "..", path);
    if (!existsSync(fullPath)) return { ok: false, error: "Path does not exist" };
    const cmd = process.platform === "win32" ? "explorer" : "xdg-open";
    Bun.spawn([cmd, fullPath], { detached: true });
    return { ok: true };
  });

  // Dev-only: run master e2e test in headed mode
  const MASTER_TEST_RESULT_FILE = join(DATA_DIR, "master-test-result.json");

  async function storeMasterTestResult(passed: boolean, exitCode: number) {
    const data = { passed, exitCode, timestamp: new Date().toISOString() };
    await writeFile(MASTER_TEST_RESULT_FILE, JSON.stringify(data), "utf-8");
  }

  async function readMasterTestResult(): Promise<{
    passed: boolean | null;
    exitCode: number | null;
    timestamp: string | null;
  }> {
    try {
      const raw = await readFile(MASTER_TEST_RESULT_FILE, "utf-8");
      return JSON.parse(raw);
    } catch {
      return { passed: null, exitCode: null, timestamp: null };
    }
  }

  app.post("/api/run-master-test", async () => {
    if (MODE !== "dev") {
      return { ok: false, error: "Only available in dev mode" };
    }
    const repoDir = resolve(import.meta.dir, "..", "..");
    const proc = Bun.spawn([
      "bash", "-c",
      "source ~/.nvm/nvm.sh && npx playwright test testing/tests-human/master.spec.ts --config testing/playwright.config.ts --headed 2>&1"
    ], {
      cwd: repoDir,
      stdio: ["ignore", "inherit", "inherit"],
    });

    // Don't block — store result when process finishes
    proc.exited.then(async (exitCode) => {
      try {
        await storeMasterTestResult(exitCode === 0, exitCode);
        console.log(`[master-test] finished with exit code ${exitCode}`);
      } catch (err) {
        console.error("[master-test] failed to store result:", err);
      }
    });

    return { ok: true, pid: proc.pid };
  });

  app.get("/api/master-test-result", async () => {
    return readMasterTestResult();
  });

  // Prod binary serves embedded frontend; dev uses Vite on :3100
  if (MODE === "prod" || hasEmbeddedFrontend()) {
    if (hasEmbeddedFrontend()) {
      registerEmbeddedFrontend(app);
    } else {
      console.warn("Prod mode but no embedded frontend assets found.");
    }
  }

  const migrationResult = await migrateToSqlite();
  if (migrationResult.migrated > 0 || migrationResult.errors.length > 0) {
    console.log("SQLite migration:", migrationResult);
  }

  // Abort any turns left in "streaming" status from a prior crash.
  // This ensures session_state rehydration does not restore orphaned streaming
  // state on the frontend (which would cause a stuck stop button).
  abortOrphanedStreamingTurns(DATA_DIR);

  // One-shot migration: move pre-existing archived=1 live sessions into the
  // sibling archive DB so the live DB every navigation path hits only holds
  // live (non-archived) data. Idempotent — no-ops when nothing is archived.
  try {
    // Logs its own per-phase durations and summary; only failures need the caller.
    const archivedResult = migrateArchivedSessions(DATA_DIR);
    if (archivedResult.failed.length > 0) {
      console.error(
        `[archive] ${archivedResult.failed.length} session(s) still in the live DB:`,
        archivedResult.failed
      );
    }
  } catch (err) {
    console.error("[archive] migration failed:", err);
  }

  try {
    await app.listen({ port: PORT, host: "0.0.0.0" });
    console.log(`Backend running in ${MODE} mode on port ${PORT}`);
    console.log(`Data directory: ${DATA_DIR}`);
    console.log(`[startup] ready in ${formatDuration(Date.now() - STARTED_AT)}`);
    if (MODE === "prod") {
      console.log(`Open http://localhost:${PORT}`);
      if (!currentConfig.headless && process.env.VSH_HEADLESS !== "1") {
        Bun.spawnSync(["xdg-open", `http://localhost:${PORT}`]);
      }
    }
  } catch (err: any) {
    if (err?.code === "EADDRINUSE") {
      const isHeadless = currentConfig?.headless || process.env.VSH_HEADLESS === "1";
      if (!isHeadless && process.stdin.isTTY) {
        const rl = (await import("node:readline")).createInterface({ input: process.stdin, output: process.stdout });
        const answer = await new Promise<string>(r => rl.question("\n  Port in use. Kill old and restart? (Y/n): ", r));
        rl.close();
        if (answer.toLowerCase().startsWith("n")) { await pauseOnExit(); process.exit(1); }
      }
      console.log("  Killing old process...");
      Bun.spawnSync(["fuser", "-k", `${PORT}/tcp`]);
      await Bun.sleep(500);
      console.log("  Restarting...");
      // Re-exec the whole binary (clean slate)
      const self = process.execPath;
      watcher?.unsubscribe();
      Bun.spawnSync([self, ...process.argv.slice(1)]);
      process.exit(0);
    }
    console.error("Failed to start server:", err);
    await pauseOnExit();
    process.exit(1);
  }
}

main().catch(async (err) => {
  console.error("Fatal error:", err);
  await pauseOnExit();
  process.exit(1);
});

async function pauseOnExit(): Promise<void> {
  if (process.env.VISUAL_STUDIO_HARNESS_IN_TERMINAL === "1") {
    console.log("\nPress Enter to close...");
    await new Promise<void>((resolve) => {
      process.stdin.once("data", () => resolve());
      process.stdin.setRawMode?.(false);
      process.stdin.resume();
    });
  }
}
