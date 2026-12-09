/**
 * Restore a timestamped production backup.
 *
 * Usage: bun run restore <backupDir> [--data-dir <dir>] [--with-db] [--force] [--dry-run]
 *
 * Validates the backup config BEFORE touching live data, then writes a
 * pre-restore backup and copies the restorable files/dirs back.
 */
import { existsSync, statSync } from "node:fs";
import { copyFile, cp, mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ConfigFileSchema } from "../_backend/src/config/schema";
import { resolveDataDir } from "../_backend/src/paths";
import { ALWAYS_BACKUP_DIRS, ALWAYS_BACKUP_FILES } from "../_backend/src/storage/backup-paths";
import { backupDataDir } from "./lib/backup";

export interface RestoreOptions {
  backupDir: string;
  dataDir: string;
  dryRun?: boolean;
  /** Restore visual-studio-harness.db / archive / knowledge.db from db/. */
  withDb?: boolean;
  /** Required with withDb; confirms the app is stopped. */
  force?: boolean;
}

export interface RestoreResult {
  restored: string[];
  preRestoreDir: string;
  dbRestored: string[];
  dbSkipped?: string;
}

const RESTORE_SKIP = new Set(["install-info.json", "updates.json"]);

async function atomicCopy(src: string, dest: string): Promise<void> {
  await mkdir(dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  await copyFile(src, tmp);
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await rename(tmp, dest);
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

async function restoreDatabase(src: string, dest: string): Promise<void> {
  await rm(`${dest}-wal`, { force: true }).catch(() => {});
  await rm(`${dest}-shm`, { force: true }).catch(() => {});
  await atomicCopy(src, dest);
}

export async function restoreBackup(opts: RestoreOptions): Promise<RestoreResult> {
  const sourceConfig = join(opts.backupDir, "config.json");
  if (!existsSync(sourceConfig)) {
    throw new Error(`Backup has no config.json: ${sourceConfig}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(sourceConfig, "utf8"));
  } catch (err) {
    throw new Error(`Invalid backup config JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    ConfigFileSchema.parse(parsed);
  } catch (err) {
    throw new Error(`Invalid backup config: ${err instanceof Error ? err.message : String(err)}`);
  }

  const files = ALWAYS_BACKUP_FILES.filter(
    (rel) => !RESTORE_SKIP.has(rel) && existsSync(join(opts.backupDir, rel)),
  );
  const dirs = ALWAYS_BACKUP_DIRS.filter((rel) => existsSync(join(opts.backupDir, rel)));
  const dbDir = join(opts.backupDir, "db");
  const dbFiles = [
    "visual-studio-harness.db",
    "visual-studio-harness.archive.db",
    "knowledge.db",
  ].filter((name) => existsSync(join(dbDir, name)));
  const restored = [...files, ...dirs];

  if (opts.dryRun) {
    return {
      restored,
      preRestoreDir: "",
      dbRestored: opts.withDb ? dbFiles : [],
      dbSkipped: dbFiles.length > 0 && !opts.withDb ? "pass --with-db after stopping the app" : undefined,
    };
  }

  if (opts.withDb && !opts.force) {
    throw new Error(
      "Refusing to restore databases without --force. Stop Visual Studio Harness first; a live app will corrupt the restored DB.",
    );
  }

  // Never overwrite live data without a fresh copy of what is being replaced.
  const preRestoreDir = await backupDataDir({
    dataDir: opts.dataDir,
    reason: "manual",
    backupDatabases: opts.withDb === true,
  });

  for (const rel of files) {
    await atomicCopy(join(opts.backupDir, rel), join(opts.dataDir, rel));
  }
  for (const rel of dirs) {
    await cp(join(opts.backupDir, rel), join(opts.dataDir, rel), {
      recursive: true,
      preserveTimestamps: true,
    });
  }

  const dbRestored: string[] = [];
  if (opts.withDb) {
    for (const name of dbFiles) {
      const source = join(dbDir, name);
      const dest =
        name === "knowledge.db"
          ? join(opts.dataDir, "knowledge", "knowledge.db")
          : join(opts.dataDir, name);
      await restoreDatabase(source, dest);
      dbRestored.push(name);
    }
  }

  return {
    restored,
    preRestoreDir,
    dbRestored,
    dbSkipped: dbFiles.length > 0 && !opts.withDb ? "pass --with-db after stopping the app" : undefined,
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const valueFor = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const backupDir = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--data-dir");
  const dryRun = args.includes("--dry-run");
  const withDb = args.includes("--with-db");
  const force = args.includes("--force");
  if (!backupDir) {
    console.error("Usage: bun run restore <backupDir> [--data-dir <dir>] [--with-db] [--force] [--dry-run]");
    process.exit(1);
  }
  const dataDir = valueFor("--data-dir") || resolveDataDir();
  const result = await restoreBackup({ backupDir, dataDir, dryRun, withDb, force });
  console.log(`[restore] target data dir: ${dataDir}`);
  if (dryRun) {
    console.log(`[restore] dry-run: would restore ${result.restored.join(", ")}`);
  } else {
    console.log(`[restore] restored ${result.restored.length} entries; pre-restore backup: ${result.preRestoreDir}`);
    if (result.dbRestored.length > 0) console.log(`[restore] databases restored: ${result.dbRestored.join(", ")}`);
  }
  if (result.dbSkipped) console.warn(`[restore] DB backup found but not restored: ${result.dbSkipped}`);
}
