/**
 * Moving sessions from the live DB into the sibling archive DB.
 *
 * Boot path (`migrateArchivedSessions`): one connection with the archive
 * attached for the whole batch, one metadata pass per session, one disk
 * preflight for the batch, then a single reclaim at the end. Every phase logs
 * its duration so a slow boot can be attributed instead of guessed at.
 *
 * Live DB remains the only one request handlers hit. The archive DB is
 * write-only from the app's point of view (no restore UI).
 */
import { Database } from "bun:sqlite";
import { archiveDbPath, liveDbPath, openRawDb } from "../../../db/client";
import { assertArchiveSpace, InsufficientDiskSpaceError } from "../disk-space";
import { formatBytes } from "../../../utils/bytes";
import { formatAge, formatDuration } from "../../../utils/duration";
import { computeOwnedSet, type OwnedSet } from "./owned-set";
import { copyOwnedToArchive } from "./copy";
import { deleteOwnedFromLive } from "./delete";
import { readLiveDbStats } from "./compact";

type Row = Record<string, unknown>;

export interface MovedSession {
  id: string;
  bytes: number;
  turns: number;
  steps: number;
  parts: number;
  spawns: number;
  /** Milliseconds since the session was last updated, at move time. */
  ageMs: number;
  copyMs: number;
  deleteMs: number;
  totalMs: number;
}

export interface MigrationResult {
  moved: number;
  failed: string[];
  copiedBytes: number;
  sessions: MovedSession[];
  durationMs: number;
}

/** Ensure the archive file/schema exists (idempotent) — once per batch. */
function ensureArchiveDb(dataDir: string | undefined): void {
  openRawDb(archiveDbPath(dataDir)).close();
}

/** One connection for the whole batch, with the archive DB attached as `archive`. */
function openLiveWithArchive(dataDir: string | undefined): Database {
  const live = new Database(liveDbPath(dataDir));
  live.run("PRAGMA busy_timeout = 10000");
  live.run(`ATTACH DATABASE ? AS archive`, [archiveDbPath(dataDir)]);
  return live;
}

function closeLiveWithArchive(live: Database): void {
  try {
    live.run(`DETACH DATABASE archive`);
  } catch {
    /* already detached */
  } finally {
    live.close();
  }
}

function listArchivedRootIds(live: Database): string[] {
  const rows = live.query(`SELECT id FROM sessions WHERE archived = 1`).all() as Row[];
  return rows.map((r) => String(r.id));
}

/** Copy then delete, timing each phase. Copy commits before the delete starts. */
function moveOwnedSet(live: Database, owned: OwnedSet): MovedSession {
  const started = performance.now();
  const copyStarted = performance.now();
  copyOwnedToArchive(live, owned);
  const copyMs = performance.now() - copyStarted;

  const deleteStarted = performance.now();
  deleteOwnedFromLive(live, owned);
  const deleteMs = performance.now() - deleteStarted;

  return {
    id: owned.rootId,
    bytes: owned.stats.bytes,
    turns: owned.stats.turns,
    steps: owned.stats.steps,
    parts: owned.stats.parts,
    spawns: owned.stats.spawns,
    ageMs: Date.now() - Date.parse(owned.updatedIso),
    copyMs,
    deleteMs,
    totalMs: performance.now() - started,
  };
}

function describeMoved(owned: OwnedSet, moved: MovedSession): string {
  const parts = [
    formatBytes(moved.bytes),
    `${moved.turns} turns`,
    `${moved.steps} steps`,
    `${moved.parts} parts`,
  ];
  if (moved.spawns > 0) parts.push(`${moved.spawns} spawns`);
  parts.push(`updated ${formatAge(owned.updatedIso)}`);
  return (
    `[archive] moved ${moved.id} (${parts.join(" · ")}) ` +
    `copy ${formatDuration(moved.copyMs)} delete ${formatDuration(moved.deleteMs)} ` +
    `total ${formatDuration(moved.totalMs)}`
  );
}

/**
 * Archive one session: ensure the archive schema, preflight the disk, copy the
 * owned graph (committed) and then delete it from live. Returns true when a
 * session graph was moved, false when the root session didn't exist.
 */
export function moveSessionToArchive(dataDir: string | undefined, rootSessionId: string): boolean {
  ensureArchiveDb(dataDir);
  const live = openLiveWithArchive(dataDir);
  try {
    const owned = computeOwnedSet(live, rootSessionId);
    if (!owned) return false;

    // Refuse before touching anything when the disk can't hold the copy.
    assertArchiveSpace(
      dataDir,
      { kind: "copy", bytes: owned.stats.bytes, label: `session ${rootSessionId}` },
      `session ${rootSessionId}`
    );

    console.log(describeMoved(owned, moveOwnedSet(live, owned)));
    return true;
  } finally {
    closeLiveWithArchive(live);
  }
}

/**
 * One-shot boot migration: move every live `archived = 1` session (and any
 * subagent descendants, even if not flagged) into the archive DB, then reclaim
 * the freed space. Idempotent — safe to run every boot; no-ops when nothing is
 * archived.
 */
export function migrateArchivedSessions(dataDir?: string): MigrationResult {
  const started = performance.now();
  const failed: string[] = [];
  const sessions: MovedSession[] = [];
  let copiedBytes = 0;
  let moved = 0;

  const finish = (): MigrationResult => {
    const durationMs = performance.now() - started;
    console.log(
      `[archive] migration done: moved ${moved} session(s) in ${formatDuration(durationMs)}` +
        (copiedBytes > 0 ? `, ${formatBytes(copiedBytes)} copied` : "") +
        (failed.length > 0 ? `, ${failed.length} failed` : "")
    );
    return { moved, failed, copiedBytes, sessions, durationMs };
  };

  ensureArchiveDb(dataDir);
  const live = openLiveWithArchive(dataDir);
  try {
    const ids = listArchivedRootIds(live);
    console.log(`[archive] migration: found ${ids.length} archived session(s) in live DB`);

    if (ids.length > 0) {
      // Plan first: one metadata pass per session, then a single exact preflight
      // for the whole batch. The owned sets are reused by the copy and the delete.
      const planStarted = performance.now();
      const plan: OwnedSet[] = [];
      for (const id of ids) {
        const owned = computeOwnedSet(live, id);
        if (owned) plan.push(owned);
      }
      const planBytes = plan.reduce((sum, owned) => sum + owned.stats.bytes, 0);
      console.log(
        `[archive] migration plan: ${plan.length} session(s), ${formatBytes(planBytes)} to copy ` +
          `in ${formatDuration(performance.now() - planStarted)}`
      );

      try {
        assertArchiveSpace(
          dataDir,
          { kind: "copy", bytes: planBytes, label: `${plan.length} session(s)` },
          `migrate ${plan.length} session(s)`
        );
      } catch (err) {
        if (!(err instanceof InsufficientDiskSpaceError)) throw err;
        // Nothing was copied and the batch is not retried this boot: the
        // remaining sessions retry on a later boot when space is available.
        console.error(`[archive] migration aborted — ${err.message}`);
        return finish();
      }

      for (const owned of plan) {
        try {
          const result = moveOwnedSet(live, owned);
          moved += 1;
          copiedBytes += result.bytes;
          sessions.push(result);
          console.log(describeMoved(owned, result));
        } catch (err) {
          failed.push(owned.rootId);
          console.error(
            `[archive] migration failed for ${owned.rootId}:`,
            err instanceof Error ? err.message : err
          );
        }
      }
    } else {
      console.log("[archive] migration: nothing to do — no archived sessions in live DB");
    }
  } finally {
    closeLiveWithArchive(live);
  }

  // Deliberately no reclaim here. Measured on a 17 GB live DB, one full VACUUM
  // costs ~7 minutes and an incremental_vacuum of a 2 GB freelist ~3 minutes —
  // both on the boot critical path, for a space-only benefit. Freed pages are
  // reused by new sessions, so the DB simply stops growing. Reclaim is an
  // explicit action (POST /api/db/compact → reclaimLiveDb).
  const stats = readLiveDbStats(dataDir);
  if (stats.freelistBytes > 0) {
    console.log(
      `[archive] live DB keeps ${formatBytes(stats.freelistBytes)} of freed pages ` +
        `(reused by new sessions) — not compacting on boot; POST /api/db/compact to reclaim`
    );
  }

  return finish();
}
