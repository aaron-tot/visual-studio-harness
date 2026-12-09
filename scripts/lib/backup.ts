/**
 * Installer-safe production data backup.
 *
 * Kept dependency-light so it can be bundled into the standalone installer
 * binaries. The include list is shared with the backend so the two never drift.
 */
import { Database } from "bun:sqlite";
import { existsSync, statfsSync, statSync } from "node:fs";
import { chmod, cp, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  ALWAYS_BACKUP_DIRS,
  ALWAYS_BACKUP_FILES,
  backupTimestamp,
  type BackupReason,
} from "../../_backend/src/storage/backup-paths";

export interface BackupDataDirOptions {
  dataDir: string;
  reason: BackupReason;
  appVersion?: string;
  /** Override backup root (uninstall writes outside the install dir). */
  destRoot?: string;
  /** Include VACUUM INTO copies of the session/knowledge DBs (uninstall). */
  backupDatabases?: boolean;
}

const APP_NAME = "visual-studio-harness";
const ONE_GIB = 1024 ** 3;
const DEFAULT_KEEP = 30;
const DEFAULT_MAX_AGE_DAYS = 30;

/**
 * Resolve the production data dir exactly like `_backend/src/paths.ts`.
 * Exported with injectable platform/env/home for tests.
 */
export function resolveDataDirForPlatform(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  if (env.DATA_DIR) return resolve(env.DATA_DIR);
  if (platform === "win32") {
    return join(env.APPDATA || join(home, "AppData", "Roaming"), APP_NAME);
  }
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", APP_NAME);
  }
  return join(env.XDG_CONFIG_HOME || join(home, ".config"), APP_NAME);
}

/** True when the folder holds any user data worth preserving (config may be missing). */
export function hasUserData(dataDir: string): boolean {
  return [
    "config.json",
    "agents",
    "mds",
    "mds_v1_backup",
    "tools",
    "notes",
    "research",
    "designs",
    "audits",
    "globalPerms.json",
    "context-config.json",
    "visual-studio-harness.db",
  ].some((rel) => existsSync(join(dataDir, rel)));
}

async function walkFiles(root: string, current = root): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const full = join(current, entry.name);
    if (entry.isDirectory()) out.push(...(await walkFiles(root, full)));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

async function chmodPrivateFiles(dir: string): Promise<void> {
  await chmod(join(dir, "config.json"), 0o600).catch(() => {});
  await chmod(join(dir, "config.json.prev"), 0o600).catch(() => {});
  const oauth = join(dir, "oauth");
  if (!existsSync(oauth)) return;
  await chmod(oauth, 0o700).catch(() => {});
  for (const file of await walkFiles(oauth)) await chmod(file, 0o600).catch(() => {});
}

async function backupDatabasesToDir(dataDir: string, destDir: string): Promise<string> {
  const sources = [
    { src: join(dataDir, "visual-studio-harness.db"), name: "visual-studio-harness.db" },
    { src: join(dataDir, "visual-studio-harness.archive.db"), name: "visual-studio-harness.archive.db" },
    { src: join(dataDir, "knowledge", "knowledge.db"), name: "knowledge.db" },
  ].filter((s) => existsSync(s.src));
  if (sources.length === 0) return "skipped: no database";

  const totalBytes = sources.reduce((n, s) => n + statSync(s.src).size, 0);
  const fs = statfsSync(dirname(sources[0].src));
  const free = Number(fs.bavail) * Number(fs.bsize);
  const required = totalBytes * 2 + ONE_GIB;
  if (free < required) {
    return `skipped: insufficient space (need ${required} bytes, have ${free})`;
  }

  await mkdir(destDir, { recursive: true });
  const failures: string[] = [];
  let copied = 0;
  for (const source of sources) {
    const target = join(destDir, source.name);
    try {
      const db = new Database(source.src);
      try {
        db.run(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
      } finally {
        db.close();
      }
      copied++;
    } catch (err) {
      failures.push(`${source.src}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (failures.length > 0 && copied === 0) return `skipped: ${failures.join("; ")}`;
  if (failures.length > 0) return `copied (${copied}, failed ${failures.length})`;
  return "copied";
}

/** Remove old timestamped backups. Keeps newest `keep` and drops entries older than `maxAgeDays`. */
export async function pruneBackupRoot(
  root: string,
  keep = DEFAULT_KEEP,
  maxAgeDays = DEFAULT_MAX_AGE_DAYS,
): Promise<string[]> {
  if (!existsSync(root)) return [];
  const entries = (await readdir(root, { withFileTypes: true }))
    .filter((e) => e.isDirectory() && /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:-\d+)?$/.test(e.name))
    .map((e) => e.name)
    .sort();
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const remove = new Set(entries.slice(0, Math.max(0, entries.length - keep)));
  for (const name of entries) {
    const [datePart, timePart] = name.split("_");
    const [y, mo, d] = datePart.split("-").map(Number);
    const [h, mi, s] = timePart.split("-").map(Number);
    const at = new Date(y, mo - 1, d, h, mi, s).getTime();
    if (Number.isFinite(at) && at < cutoff) remove.add(name);
  }
  for (const name of remove) await rm(join(root, name), { recursive: true, force: true });
  return [...remove];
}

/** Back up config, agents, mds and the rest of the non-regenerable data. */
export async function backupDataDir(opts: BackupDataDirOptions): Promise<string> {
  const destRoot = opts.destRoot ?? join(opts.dataDir, "backups");
  const baseName = backupTimestamp();
  let name = baseName;
  let n = 0;
  while (existsSync(join(destRoot, name))) name = `${baseName}-${++n}`;
  const dir = join(destRoot, name);
  const tmp = `${dir}.tmp-${process.pid}`;

  try {
    await mkdir(destRoot, { recursive: true, mode: 0o700 });
    await mkdir(tmp, { recursive: true, mode: 0o700 });

    for (const rel of ALWAYS_BACKUP_FILES) {
      const src = join(opts.dataDir, rel);
      if (existsSync(src)) await cp(src, join(tmp, rel), { preserveTimestamps: true });
    }
    for (const rel of ALWAYS_BACKUP_DIRS) {
      const src = join(opts.dataDir, rel);
      if (existsSync(src)) await cp(src, join(tmp, rel), { recursive: true, preserveTimestamps: true });
    }

    const dbStatus = opts.backupDatabases
      ? await backupDatabasesToDir(opts.dataDir, join(tmp, "db"))
      : "skipped: disabled";

    const files = (await walkFiles(tmp)).map((file) => ({
      path: relative(tmp, file).split(sep).join("/"),
      size: statSync(file).size,
      sha256: "",
    }));
    const manifest = {
      createdAt: new Date().toISOString(),
      reason: opts.reason,
      appVersion: opts.appVersion,
      files,
      db: dbStatus,
    };
    await writeFile(join(tmp, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf-8");

    await chmod(tmp, 0o700).catch(() => {});
    await chmodPrivateFiles(tmp);
    await rename(tmp, dir);
    await pruneBackupRoot(destRoot).catch(() => {});
    return dir;
  } catch (err) {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}
