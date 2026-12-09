/**
 * Restore a timestamped production backup.
 *
 * Usage: bun run restore <backupDir> [--dry-run]
 *
 * Validates the backup config BEFORE touching live data, then writes a
 * pre-restore backup and copies the restorable files/dirs back.
 */
import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ConfigFileSchema } from "../_backend/src/config/schema";
import { ALWAYS_BACKUP_DIRS, ALWAYS_BACKUP_FILES } from "../_backend/src/storage/backup-paths";
import { backupDataDir, resolveDataDirForPlatform } from "./lib/backup";

export interface RestoreOptions {
  backupDir: string;
  dataDir: string;
  dryRun?: boolean;
}

export interface RestoreResult {
  restored: string[];
  preRestoreDir: string;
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

  const files = ALWAYS_BACKUP_FILES.filter((rel) => existsSync(join(opts.backupDir, rel)));
  const dirs = ALWAYS_BACKUP_DIRS.filter((rel) => existsSync(join(opts.backupDir, rel)));
  const restored = [...files, ...dirs];

  if (opts.dryRun) return { restored, preRestoreDir: "" };

  // Never overwrite live data without a fresh copy of what is being replaced.
  const preRestoreDir = await backupDataDir({ dataDir: opts.dataDir, reason: "manual" });

  for (const rel of files) {
    const dest = join(opts.dataDir, rel);
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(join(opts.backupDir, rel), dest);
  }
  for (const rel of dirs) {
    await cp(join(opts.backupDir, rel), join(opts.dataDir, rel), {
      recursive: true,
      preserveTimestamps: true,
    });
  }

  return { restored, preRestoreDir };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const backupDir = args.find((a) => !a.startsWith("--"));
  const dryRun = args.includes("--dry-run");
  if (!backupDir) {
    console.error("Usage: bun run scripts/restore-backup.ts <backupDir> [--dry-run]");
    process.exit(1);
  }
  const dataDir = resolveDataDirForPlatform();
  const result = await restoreBackup({ backupDir, dataDir, dryRun });
  console.log(
    dryRun
      ? `[restore] dry-run: would restore ${result.restored.join(", ")} into ${dataDir}`
      : `[restore] restored ${result.restored.length} entries into ${dataDir}; pre-restore backup: ${result.preRestoreDir}`,
  );
}
