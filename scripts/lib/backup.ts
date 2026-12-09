/**
 * Installer-safe production data backup.
 *
 * Kept dependency-light so it can be bundled into the standalone installer
 * binaries. The include list is shared with the backend so the two never drift.
 */
import { existsSync, statSync } from "node:fs";
import { chmod, cp, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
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
}

const APP_NAME = "visual-studio-harness";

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
      db: "skipped: installer (first-launch backup copies DBs)",
    };
    await writeFile(join(tmp, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf-8");

    await chmod(tmp, 0o700).catch(() => {});
    await chmodPrivateFiles(tmp);
    await rename(tmp, dir);
    return dir;
  } catch (err) {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}
