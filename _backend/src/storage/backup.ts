import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, statfsSync, statSync } from "node:fs";
import { chmod, cp, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { archiveDbPath, liveDbPath } from "../db/client";
import {
  ALWAYS_BACKUP_DIRS,
  ALWAYS_BACKUP_FILES,
  backupTimestamp,
  type BackupManifest,
  type BackupManifestFile,
  type BackupReason,
} from "./backup-paths";

export interface CreateDataBackupOptions {
  dataDir: string;
  reason: BackupReason;
  appVersion?: string;
  buildCommit?: string;
  backupDatabases?: boolean;
  /** Override the backup root (used by uninstall to write outside the install dir). */
  destRoot?: string;
}

export interface LastRun {
  appVersion?: string;
  buildCommit?: string;
  buildTimestamp?: string;
  lastRunAt: string;
}

const HASH_LIMIT_BYTES = 256 * 1024 * 1024;
const ONE_GIB = 1024 ** 3;

async function atomicWrite(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  await writeFile(tmp, content, "utf-8");
  try {
    await rename(tmp, filePath);
  } catch {
    await rm(filePath, { force: true });
    await rename(tmp, filePath);
  }
}

async function walkFiles(root: string, current = root): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(current, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(current, entry.name);
    if (entry.isDirectory()) out.push(...(await walkFiles(root, full)));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

async function hashFile(path: string): Promise<{ size: number; sha256: string }> {
  const size = statSync(path).size;
  if (size > HASH_LIMIT_BYTES) return { size, sha256: "" };
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return { size, sha256: hash.digest("hex") };
}

async function backupDatabases(dataDir: string, destDir: string): Promise<string> {
  const sources = [
    liveDbPath(dataDir),
    archiveDbPath(dataDir),
    join(dataDir, "knowledge", "knowledge.db"),
  ].filter((p) => existsSync(p));
  if (sources.length === 0) return "skipped: no database";

  const totalBytes = sources.reduce((n, p) => n + statSync(p).size, 0);
  const fs = statfsSync(dirname(sources[0]));
  const free = Number(fs.bavail) * Number(fs.bsize);
  const required = totalBytes * 2 + ONE_GIB;
  if (free < required) {
    return `skipped: insufficient space (need ${required} bytes, have ${free})`;
  }

  await mkdir(destDir, { recursive: true });
  let copied = 0;
  const failures: string[] = [];
  for (const source of sources) {
    const target = join(destDir, source.split(sep).pop()!);
    try {
      const db = new Database(source);
      try {
        db.run(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
      } finally {
        db.close();
      }
      copied++;
    } catch (err) {
      failures.push(`${source}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (failures.length > 0 && copied === 0) return `skipped: ${failures.join("; ")}`;
  if (failures.length > 0) return `copied (${copied}, failed ${failures.length})`;
  return "copied";
}

async function chmodPrivateBackupFiles(dir: string): Promise<void> {
  await chmod(join(dir, "config.json"), 0o600).catch(() => {});
  await chmod(join(dir, "config.json.prev"), 0o600).catch(() => {});
  const oauth = join(dir, "oauth");
  if (!existsSync(oauth)) return;
  await chmod(oauth, 0o700).catch(() => {});
  for (const file of await walkFiles(oauth)) {
    await chmod(file, 0o600).catch(() => {});
  }
}

/**
 * Write a timestamped backup under `<dataDir>/backups/`. The caller decides
 * whether DB copies are included; small user data is always included.
 */
export async function createDataBackup(
  opts: CreateDataBackupOptions,
): Promise<{ dir: string; manifest: BackupManifest }> {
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

    let dbStatus = "skipped: disabled";
    if (opts.backupDatabases) dbStatus = await backupDatabases(opts.dataDir, join(tmp, "db"));

    const files: BackupManifestFile[] = [];
    for (const file of await walkFiles(tmp)) {
      if (relative(tmp, file) === "manifest.json") continue;
      const { size, sha256 } = await hashFile(file);
      files.push({ path: relative(tmp, file).split(sep).join("/"), size, sha256 });
    }

    let installedAt: string | undefined;
    try {
      installedAt = JSON.parse(await readFile(join(opts.dataDir, "install-info.json"), "utf8")).installedAt;
    } catch {
      /* optional */
    }

    const manifest: BackupManifest = {
      createdAt: new Date().toISOString(),
      reason: opts.reason,
      appVersion: opts.appVersion,
      buildCommit: opts.buildCommit,
      installedAt,
      files,
      db: dbStatus,
    };
    await writeFile(join(tmp, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf-8");

    await chmod(tmp, 0o700).catch(() => {});
    await chmodPrivateBackupFiles(tmp);
    await rename(tmp, dir);
    return { dir, manifest };
  } catch (err) {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Remove old backups: keep the newest `keep` and drop entries older than
 * `maxAgeDays`. Leftover `.tmp-<pid>` dirs are ignored (and cleaned by the
 * failed-backup path).
 */
export async function pruneBackups(
  dataDir: string,
  keep = 30,
  maxAgeDays = 30,
): Promise<string[]> {
  const root = join(dataDir, "backups");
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

export async function readLastRun(dataDir: string): Promise<LastRun | null> {
  try {
    return JSON.parse(await readFile(join(dataDir, "last-run.json"), "utf8")) as LastRun;
  } catch {
    return null;
  }
}

export async function writeLastRun(dataDir: string, lastRun: LastRun): Promise<void> {
  await atomicWrite(join(dataDir, "last-run.json"), JSON.stringify(lastRun, null, 2) + "\n");
}

/**
 * Back up before the first mutation after a binary/version change. This covers
 * manual binary copies and auto-updates that bypass the installer.
 */
export async function maybeBackupOnVersionChange(opts: {
  dataDir: string;
  appVersion?: string;
  buildCommit?: string;
  buildTimestamp?: string;
  backupDatabases?: boolean;
}): Promise<{ backedUp: boolean; dir?: string }> {
  const last = await readLastRun(opts.dataDir);
  const changed =
    !last ||
    last.appVersion !== opts.appVersion ||
    last.buildCommit !== opts.buildCommit;
  if (!changed) return { backedUp: false };

  const { dir } = await createDataBackup({
    dataDir: opts.dataDir,
    reason: "first-launch",
    appVersion: opts.appVersion,
    buildCommit: opts.buildCommit,
    backupDatabases: opts.backupDatabases ?? true,
  });
  await writeLastRun(opts.dataDir, {
    appVersion: opts.appVersion,
    buildCommit: opts.buildCommit,
    buildTimestamp: opts.buildTimestamp,
    lastRunAt: new Date().toISOString(),
  });
  await pruneBackups(opts.dataDir);
  return { backedUp: true, dir };
}
