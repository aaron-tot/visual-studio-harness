export type BackupReason =
  | "installer-update"
  | "first-launch"
  | "schema-fallback"
  | "uninstall"
  | "manual";

export interface BackupManifestFile {
  path: string;
  size: number;
  /** Empty for files too large to hash cheaply (DB copies still have a size). */
  sha256: string;
}

export interface BackupManifest {
  createdAt: string;
  reason: BackupReason;
  appVersion?: string;
  buildCommit?: string;
  installedAt?: string;
  files: BackupManifestFile[];
  db: string;
}

/** Non-regenerable user data that every backup must contain. */
export const ALWAYS_BACKUP_FILES = [
  "config.json",
  "config.json.prev",
  "globalPerms.json",
  "context-config.json",
  "install-info.json",
  "updates.json",
] as const;

/** Directories that hold user-authored or non-regenerable data. */
export const ALWAYS_BACKUP_DIRS = [
  "agents",
  "mds",
  "mds_v1_backup",
  "tools",
  "knowledge",
  "notes",
  "research",
  "designs",
  "audits",
  "audit-prompts",
  "session",
  "oauth",
] as const;

/** Never copy these: regenerable, huge, or would recurse into backups. */
export const NEVER_BACKUP = [
  "backups",
  "logs",
  "pty-runtime",
  "pricing-catalog.json",
  "pricing-cache.json",
  "vec0.so",
  "data",
] as const;

export function backupTimestamp(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}` +
    `_${p(date.getHours())}-${p(date.getMinutes())}-${p(date.getSeconds())}`
  );
}
