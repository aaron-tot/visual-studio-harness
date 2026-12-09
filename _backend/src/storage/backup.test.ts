import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDataBackup,
  maybeBackupOnVersionChange,
  pruneBackups,
  readLastRun,
} from "./backup";

async function fixtureDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vsh-backup-"));
  await writeFile(join(dir, "config.json"), '{"providers":[]}\n');
  await writeFile(join(dir, "globalPerms.json"), "{}\n");
  await writeFile(join(dir, "context-config.json"), "{}\n");
  await mkdir(join(dir, "agents"), { recursive: true });
  await writeFile(join(dir, "agents", "Main General.json"), "{}");
  await mkdir(join(dir, "mds", "_skills", "coding"), { recursive: true });
  await writeFile(join(dir, "mds", "_skills", "coding", "prompt.md"), "skill");
  await mkdir(join(dir, "tools", "builtin", "bash"), { recursive: true });
  await writeFile(join(dir, "tools", "builtin", "bash", "bash.json"), "{}");
  await mkdir(join(dir, "notes"), { recursive: true });
  await writeFile(join(dir, "notes", "n.json"), "{}");
  await mkdir(join(dir, "oauth"), { recursive: true });
  await writeFile(join(dir, "oauth", "xai.json"), "{}");
  await mkdir(join(dir, "logs"), { recursive: true });
  await writeFile(join(dir, "logs", "big.log"), "exclude me");
  await mkdir(join(dir, "pty-runtime"), { recursive: true });
  await writeFile(join(dir, "pty-runtime", "host.cjs"), "exclude me");
  await writeFile(join(dir, "pricing-cache.json"), "{}");
  return dir;
}

async function backupDirs(dataDir: string): Promise<string[]> {
  const root = join(dataDir, "backups");
  if (!existsSync(root)) return [];
  return (await readdir(root, { withFileTypes: true }))
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort();
}

describe("createDataBackup", () => {
  test("backs up user data under backups/<timestamp> and excludes regenerable data", async () => {
    const dataDir = await fixtureDataDir();
    const { dir, manifest } = await createDataBackup({ dataDir, reason: "manual", backupDatabases: false });

    expect(dir.startsWith(join(dataDir, "backups"))).toBe(true);
    expect(existsSync(join(dir, "config.json"))).toBe(true);
    expect(existsSync(join(dir, "agents", "Main General.json"))).toBe(true);
    expect(existsSync(join(dir, "mds", "_skills", "coding", "prompt.md"))).toBe(true);
    expect(existsSync(join(dir, "tools", "builtin", "bash", "bash.json"))).toBe(true);
    expect(existsSync(join(dir, "globalPerms.json"))).toBe(true);
    expect(existsSync(join(dir, "context-config.json"))).toBe(true);
    expect(existsSync(join(dir, "notes", "n.json"))).toBe(true);
    expect(existsSync(join(dir, "oauth", "xai.json"))).toBe(true);

    expect(existsSync(join(dir, "logs", "big.log"))).toBe(false);
    expect(existsSync(join(dir, "pty-runtime", "host.cjs"))).toBe(false);
    expect(existsSync(join(dir, "pricing-cache.json"))).toBe(false);

    expect(manifest.reason).toBe("manual");
    expect(manifest.files.some((f) => f.path === "config.json")).toBe(true);
    const onDisk = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    expect(onDisk.reason).toBe("manual");
  });

  test("copies SQLite databases with VACUUM INTO when enabled", async () => {
    const dataDir = await fixtureDataDir();
    const dbPath = join(dataDir, "visual-studio-harness.db");
    const db = new Database(dbPath);
    db.run("CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT)");
    db.run("INSERT INTO t (value) VALUES ('kept')");
    db.close();
    await mkdir(join(dataDir, "knowledge"), { recursive: true });
    const knowledge = new Database(join(dataDir, "knowledge", "knowledge.db"));
    knowledge.run("CREATE TABLE docs (id TEXT)");
    knowledge.run("INSERT INTO docs VALUES ('doc')");
    knowledge.close();

    const { dir, manifest } = await createDataBackup({ dataDir, reason: "manual", backupDatabases: true });
    const copied = new Database(join(dir, "db", "visual-studio-harness.db"));
    const row = copied.query("SELECT value FROM t").get() as { value: string };
    copied.close();
    const copiedKnowledge = new Database(join(dir, "db", "knowledge.db"));
    expect((copiedKnowledge.query("SELECT id FROM docs").get() as { id: string }).id).toBe("doc");
    copiedKnowledge.close();

    expect(row.value).toBe("kept");
    expect(manifest.db).toBe("copied");
  });
});

describe("pruneBackups", () => {
  test("keeps the newest N backups and removes older ones", async () => {
    const dataDir = await fixtureDataDir();
    const root = join(dataDir, "backups");
    for (const name of [
      "2026-01-01_00-00-00",
      "2026-01-02_00-00-00",
      "2026-01-03_00-00-00",
      "2026-01-04_00-00-00",
      "2026-01-05_00-00-00",
    ]) {
      mkdirSync(join(root, name), { recursive: true });
    }

    const removed = await pruneBackups(dataDir, 2, 3650);
    expect(removed.length).toBe(3);
    expect(await backupDirs(dataDir)).toEqual([
      "2026-01-04_00-00-00",
      "2026-01-05_00-00-00",
    ]);
  });
});

describe("maybeBackupOnVersionChange", () => {
  test("backs up once when appVersion/buildCommit changes, then records last-run", async () => {
    const dataDir = await fixtureDataDir();
    await writeFile(
      join(dataDir, "last-run.json"),
      JSON.stringify({ appVersion: "0.0.1", buildCommit: "old", lastRunAt: "2026-01-01T00:00:00.000Z" }),
    );

    const first = await maybeBackupOnVersionChange({
      dataDir,
      appVersion: "0.0.2",
      buildCommit: "new",
      backupDatabases: false,
    });
    expect(first.backedUp).toBe(true);
    expect(await backupDirs(dataDir)).toHaveLength(1);
    expect((await readLastRun(dataDir))?.appVersion).toBe("0.0.2");

    const second = await maybeBackupOnVersionChange({
      dataDir,
      appVersion: "0.0.2",
      buildCommit: "new",
      backupDatabases: false,
    });
    expect(second.backedUp).toBe(false);
    expect(await backupDirs(dataDir)).toHaveLength(1);
  });
});
