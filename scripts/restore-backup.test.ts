import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_DICTATION } from "../_shared/types/dictation";
import { backupDataDir } from "./lib/backup";
import { restoreBackup } from "./restore-backup";

async function fixture(): Promise<{ dataDir: string; backupDir: string; original: string }> {
  const dataDir = await mkdtemp(join(tmpdir(), "vsh-restore-"));
  const original = JSON.stringify(
    {
      providers: [{ displayName: "Original", baseUrl: "http://localhost:1/test", models: [] }],
      dictation: DEFAULT_DICTATION,
    },
    null,
    2,
  ) + "\n";
  await writeFile(join(dataDir, "config.json"), original);
  await mkdir(join(dataDir, "mds", "_skills"), { recursive: true });
  await writeFile(join(dataDir, "mds", "_skills", "keep.md"), "kept");
  const backupDir = await backupDataDir({ dataDir, reason: "installer-update" });
  return { dataDir, backupDir, original };
}

describe("restoreBackup", () => {
  test("restores config/mds and creates a pre-restore backup first", async () => {
    const { dataDir, backupDir, original } = await fixture();
    await writeFile(join(dataDir, "config.json"), '{"providers":[]}\n');
    const before = (await readdir(join(dataDir, "backups"))).length;

    const result = await restoreBackup({ backupDir, dataDir });

    expect(await readFile(join(dataDir, "config.json"), "utf8")).toBe(original);
    expect(await readFile(join(dataDir, "mds", "_skills", "keep.md"), "utf8")).toBe("kept");
    expect((await readdir(join(dataDir, "backups"))).length).toBe(before + 1);
    expect(existsSync(result.preRestoreDir)).toBe(true);
  });

  test("refuses an invalid backup config without touching the data dir", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "vsh-restore-bad-"));
    await writeFile(join(dataDir, "config.json"), "{}\n");
    const bad = await mkdtemp(join(tmpdir(), "vsh-bad-backup-"));
    await writeFile(join(bad, "config.json"), '{"providers": "nope"}\n');

    await expect(restoreBackup({ backupDir: bad, dataDir })).rejects.toThrow(/invalid/i);
    expect(await readFile(join(dataDir, "config.json"), "utf8")).toBe("{}\n");
  });

  test("dry run does not write anything", async () => {
    const { dataDir, backupDir } = await fixture();
    await writeFile(join(dataDir, "config.json"), '{"providers":[]}\n');
    await restoreBackup({ backupDir, dataDir, dryRun: true });
    expect(await readFile(join(dataDir, "config.json"), "utf8")).toBe('{"providers":[]}\n');
  });

  test("restores databases with --with-db --force and reports skipping without them", async () => {
    const { dataDir, backupDir } = await fixture();
    const live = new Database(join(dataDir, "visual-studio-harness.db"));
    live.run("CREATE TABLE sessions (id TEXT)");
    live.run("INSERT INTO sessions VALUES ('kept')");
    live.close();
    const dbBackup = await backupDataDir({ dataDir, reason: "installer-update", backupDatabases: true });

    const changed = new Database(join(dataDir, "visual-studio-harness.db"));
    changed.run("DELETE FROM sessions");
    changed.close();

    const skipped = await restoreBackup({ backupDir: dbBackup, dataDir });
    expect(skipped.dbSkipped).toContain("--with-db");
    expect((await readFile(join(dataDir, "config.json"), "utf8")).length).toBeGreaterThan(0);

    const restored = await restoreBackup({ backupDir: dbBackup, dataDir, withDb: true, force: true });
    expect(restored.dbRestored).toContain("visual-studio-harness.db");
    const check = new Database(join(dataDir, "visual-studio-harness.db"));
    expect((check.query("SELECT id FROM sessions").get() as { id: string }).id).toBe("kept");
    check.close();
  });
});
