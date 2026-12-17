import { describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Database } from "bun:sqlite";
import { getDbForDataDir, liveDbPath } from "../../../db/client";
import { createSession, updateSessionFields } from "../db";
import {
  createTurn,
  createStep,
  finalizeStep,
  finalizeTurnTrace,
} from "../../chat/db-trace";
import { migrateArchivedSessions } from "./migrate";
import { reclaimLiveDb } from "./compact";

describe("archive migration metrics", () => {
  test("reports per-session size/counts/durations and never rewrites the live DB on boot", async () => {
    const base = join(
      tmpdir(),
      `vsh-archive-metrics-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    );
    const dir = join(base, "data");
    await mkdir(join(dir, "sessions"), { recursive: true });
    getDbForDataDir(dir);

    const seedArchived = (id: string) => {
      const now = new Date().toISOString();
      createSession(
        { id, title: id, providerName: "test", modelName: "model", created: now, updated: now },
        dir,
      );
      const turn = createTurn(id, 1, `prompt ${id}`, now, {}, dir);
      const step = createStep(turn, id, 0, {}, dir);
      finalizeStep(step, { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, dir);
      finalizeTurnTrace(turn, { success: true }, dir);
      // Owned payload, so the logged byte figure is non-zero.
      const raw = new Database(liveDbPath(dir));
      try {
        raw
          .query(
            `INSERT INTO step_parts (session_id, turn_id, step_id, type, seq, data, created_at)
             VALUES (?, ?, ?, 'text', 0, ?, ?)`
          )
          .run(id, turn, step, "z".repeat(4096), now);
      } finally {
        raw.close();
      }
      updateSessionFields(id, { archived: true }, dir);
    };

    try {
      seedArchived("MET1");
      const first = migrateArchivedSessions(dir);
      expect(first.moved).toBe(1);
      expect(first.sessions).toHaveLength(1);
      expect(first.sessions[0].turns).toBe(1);
      expect(first.sessions[0].steps).toBe(1);
      expect(first.sessions[0].parts).toBe(1);
      expect(first.sessions[0].bytes).toBeGreaterThan(0);
      expect(first.sessions[0].totalMs).toBeGreaterThanOrEqual(first.sessions[0].copyMs);
      expect(first.durationMs).toBeGreaterThanOrEqual(0);

      const untouched = new Database(liveDbPath(dir));
      try {
        // Boot must not convert the DB or vacuum away the freed pages.
        const mode = untouched.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number };
        expect(mode.auto_vacuum).toBe(0);
        const fl = untouched.query("PRAGMA freelist_count").get() as { freelist_count: number };
        expect(fl.freelist_count).toBeGreaterThan(0);
      } finally {
        untouched.close();
      }

      // Reclaim is explicit. A legacy DB needs one full VACUUM which converts it.
      expect(reclaimLiveDb(dir).via).toBe("full-vacuum");

      const converted = new Database(liveDbPath(dir));
      try {
        const mode = converted.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number };
        expect(mode.auto_vacuum).toBe(2);
        // Create a freelist so the next reclaim has something to reclaim.
        converted
          .query(`INSERT INTO prompt_snapshots (content_hash, content, created_at) VALUES (?, ?, ?)`)
          .run("reclaim-probe", "r".repeat(100_000), new Date().toISOString());
        converted.query(`DELETE FROM prompt_snapshots WHERE content_hash = 'reclaim-probe'`).run();
      } finally {
        converted.close();
      }

      expect(reclaimLiveDb(dir).via).toBe("incremental-vacuum");

      seedArchived("MET2");
      const second = migrateArchivedSessions(dir);
      expect(second.moved).toBe(1);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
