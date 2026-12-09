import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  backupDataDir,
  hasUserData,
  pruneBackupRoot,
  resolveDataDirForPlatform,
} from "./backup";

async function fixtureDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vsh-installer-backup-"));
  await writeFile(join(dir, "config.json"), '{"providers":[]}\n');
  await mkdir(join(dir, "agents"), { recursive: true });
  await writeFile(join(dir, "agents", "A.json"), "{}");
  await mkdir(join(dir, "mds", "_skills", "coding"), { recursive: true });
  await writeFile(join(dir, "mds", "_skills", "coding", "prompt.md"), "skill");
  await mkdir(join(dir, "mds_v1_backup", "legacy"), { recursive: true });
  await writeFile(join(dir, "mds_v1_backup", "legacy", "prompt.md"), "legacy skill");
  await mkdir(join(dir, "logs"), { recursive: true });
  await writeFile(join(dir, "logs", "huge.log"), "exclude");
  return dir;
}

describe("resolveDataDirForPlatform", () => {
  test("Linux honors XDG_CONFIG_HOME", () => {
    expect(
      resolveDataDirForPlatform("linux", { XDG_CONFIG_HOME: "/xdg" }, "/home/u"),
    ).toBe("/xdg/visual-studio-harness");
  });

  test("macOS uses Application Support", () => {
    expect(resolveDataDirForPlatform("darwin", {}, "/Users/u")).toBe(
      "/Users/u/Library/Application Support/visual-studio-harness",
    );
  });

  test("Windows uses APPDATA", () => {
    expect(
      resolveDataDirForPlatform("win32", { APPDATA: "C:\\Users\\u\\AppData\\Roaming" }, "C:\\Users\\u"),
    ).toBe(join("C:\\Users\\u\\AppData\\Roaming", "visual-studio-harness"));
  });

  test("DATA_DIR wins over platform defaults", () => {
    expect(resolveDataDirForPlatform("linux", { DATA_DIR: "/data/dir" }, "/home/u")).toBe("/data/dir");
  });
});

describe("backupDataDir", () => {
  test("backs up config, agents and mds under backups/<timestamp> and excludes logs", async () => {
    const dataDir = await fixtureDataDir();
    const dir = await backupDataDir({ dataDir, reason: "installer-update", appVersion: "1.2.3" });

    expect(dir.startsWith(join(dataDir, "backups"))).toBe(true);
    expect(existsSync(join(dir, "config.json"))).toBe(true);
    expect(existsSync(join(dir, "agents", "A.json"))).toBe(true);
    expect(existsSync(join(dir, "mds", "_skills", "coding", "prompt.md"))).toBe(true);
    expect(existsSync(join(dir, "mds_v1_backup", "legacy", "prompt.md"))).toBe(true);
    expect(existsSync(join(dir, "logs", "huge.log"))).toBe(false);
    expect(existsSync(join(dir, "manifest.json"))).toBe(true);

    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    expect(manifest.reason).toBe("installer-update");
    expect(manifest.appVersion).toBe("1.2.3");
  });

  test("can write outside the data dir for uninstall", async () => {
    const dataDir = await fixtureDataDir();
    const external = await mkdtemp(join(tmpdir(), "vsh-external-"));
    const dir = await backupDataDir({ dataDir, reason: "uninstall", destRoot: external });
    expect(dir.startsWith(external)).toBe(true);
    expect(existsSync(join(dir, "config.json"))).toBe(true);
  });

  test("creates unique directories when called twice in the same second", async () => {
    const dataDir = await fixtureDataDir();
    const a = await backupDataDir({ dataDir, reason: "installer-update" });
    const b = await backupDataDir({ dataDir, reason: "installer-update" });
    expect(a).not.toBe(b);
    expect((await readdir(join(dataDir, "backups"))).length).toBe(2);
  });

  test("uninstall backups include the session and knowledge databases", async () => {
    const dataDir = await fixtureDataDir();
    const live = new Database(join(dataDir, "visual-studio-harness.db"));
    live.run("CREATE TABLE sessions (id TEXT)");
    live.run("INSERT INTO sessions VALUES ('kept')");
    live.close();
    await mkdir(join(dataDir, "knowledge"), { recursive: true });
    const knowledge = new Database(join(dataDir, "knowledge", "knowledge.db"));
    knowledge.run("CREATE TABLE docs (id TEXT)");
    knowledge.run("INSERT INTO docs VALUES ('doc')");
    knowledge.close();

    const dir = await backupDataDir({
      dataDir,
      reason: "uninstall",
      backupDatabases: true,
    });

    const copiedSessions = new Database(join(dir, "db", "visual-studio-harness.db"));
    expect((copiedSessions.query("SELECT id FROM sessions").get() as { id: string }).id).toBe("kept");
    copiedSessions.close();
    const copiedKnowledge = new Database(join(dir, "db", "knowledge.db"));
    expect((copiedKnowledge.query("SELECT id FROM docs").get() as { id: string }).id).toBe("doc");
    copiedKnowledge.close();

    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    expect(manifest.db).toBe("copied");
  });
});

describe("hasUserData", () => {
  test("recognizes config-only and agents-only installs", async () => {
    const empty = await mkdtemp(join(tmpdir(), "vsh-empty-"));
    expect(hasUserData(empty)).toBe(false);

    const agentsOnly = await mkdtemp(join(tmpdir(), "vsh-agents-only-"));
    await mkdir(join(agentsOnly, "agents"), { recursive: true });
    expect(hasUserData(agentsOnly)).toBe(true);
  });
});

describe("pruneBackupRoot", () => {
  test("keeps the newest N and removes older backups", async () => {
    const root = await mkdtemp(join(tmpdir(), "vsh-prune-"));
    for (const name of [
      "2026-01-01_00-00-00",
      "2026-01-02_00-00-00",
      "2026-01-03_00-00-00",
      "2026-01-04_00-00-00",
      "2026-01-05_00-00-00",
    ]) {
      await mkdir(join(root, name), { recursive: true });
    }
    const removed = await pruneBackupRoot(root, 2, 3650);
    expect(removed.length).toBe(3);
    expect((await readdir(root)).sort()).toEqual([
      "2026-01-04_00-00-00",
      "2026-01-05_00-00-00",
    ]);
  });
});
