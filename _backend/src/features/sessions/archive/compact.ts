/**
 * Reclaiming space in the live DB after sessions move to the archive.
 *
 * A full `VACUUM` rewrites the entire file, so on a multi-GB live DB it costs
 * O(live DB) to reclaim O(moved session): measured 444 s on a 17 GB DB.
 *
 * Measured on the same 17 GB DB: deleting a 2 GB session takes 1.5 s, and
 * reclaiming that 2 GB freelist takes 444 s via full VACUUM vs 159 s via
 * `PRAGMA incremental_vacuum`. Both are far too slow to sit on the boot path,
 * so reclaim is explicit (POST /api/db/compact) and never part of migration.
 *
 * `reclaimLiveDb` picks the cheapest available strategy. Incremental mode needs
 * `PRAGMA auto_vacuum = INCREMENTAL`, which SQLite can only apply to a database
 * with no tables or via a `VACUUM` — so the first reclaim on a legacy DB
 * converts it (one full rewrite, logged as such) and every later reclaim is
 * ~3x cheaper.
 */
import { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { evictDbForDataDir, liveDbPath } from "../../../db/client";
import { assertArchiveSpace } from "../disk-space";
import { formatBytes } from "../../../utils/bytes";
import { formatDuration } from "../../../utils/duration";

/** `auto_vacuum` value that enables incremental reclaim (0 = none, 1 = full). */
const AUTO_VACUUM_INCREMENTAL = 2;

export type CompactionMode = "full-vacuum" | "incremental-vacuum";

export interface CompactionResult {
  /** Which reclaim strategy actually ran. */
  via: CompactionMode;
  beforeBytes: number;
  afterBytes: number;
  /** Bytes removed from the file on disk. */
  freedBytes: number;
  durationMs: number;
}

export interface LiveDbStats {
  pageSize: number;
  freelistCount: number;
  freelistBytes: number;
  autoVacuum: number;
}

function sizeOf(livePath: string): number {
  try {
    return statSync(livePath).size;
  } catch {
    return 0;
  }
}

/** Cheap read of the live DB's page/freelist/vacuum state (own connection). */
export function readLiveDbStats(dataDir?: string): LiveDbStats {
  const db = new Database(liveDbPath(dataDir), { readonly: true });
  try {
    const pageSize = (db.query("PRAGMA page_size").get() as { page_size: number }).page_size;
    const freelistCount = (db.query("PRAGMA freelist_count").get() as { freelist_count: number })
      .freelist_count;
    const autoVacuum = (db.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number }).auto_vacuum;
    return { pageSize, freelistCount, freelistBytes: freelistCount * pageSize, autoVacuum };
  } finally {
    db.close();
  }
}

/**
 * SQLite defers the file truncate until the last open connection closes AND a
 * new connection re-opens the file. Reopen once so the shrink lands.
 */
function landTruncation(livePath: string): void {
  const force = new Database(livePath);
  try {
    force.query("PRAGMA wal_checkpoint(TRUNCATE)").get();
  } finally {
    force.close();
  }
}

function report(via: CompactionMode, beforeBytes: number, afterBytes: number, durationMs: number): CompactionResult {
  const freedBytes = Math.max(0, beforeBytes - afterBytes);
  const verb = via === "full-vacuum" ? "VACUUM" : "incremental_vacuum";
  console.log(
    `[archive] reclaim (${verb}): ${formatBytes(beforeBytes)} -> ${formatBytes(afterBytes)} ` +
      `(freed ${formatBytes(freedBytes)}) in ${formatDuration(durationMs)}`
  );
  return { via, beforeBytes, afterBytes, freedBytes, durationMs };
}

/**
 * Full `VACUUM` of the live DB — the manual compaction endpoint's behaviour.
 * Also converts the DB to `auto_vacuum = INCREMENTAL` when a full rewrite has to
 * happen anyway, so subsequent boot reclaims become incremental.
 *
 * Callers must not have in-flight writes to the live DB (`evictDbForDataDir`
 * closes the shared singleton connection here).
 */
export function compactLiveDb(dataDir?: string): CompactionResult {
  // VACUUM rebuilds the DB into a temp file ~1x its size, so it needs a live-DB-
  // size of free space. Refuse up front on a full disk instead of attempting a
  // doomed multi-GB rebuild that aborts with SQLITE_FULL.
  assertArchiveSpace(dataDir, { kind: "full-vacuum" }, "compact live DB");
  const livePath = liveDbPath(dataDir);
  evictDbForDataDir(dataDir);

  const started = performance.now();
  const beforeBytes = (() => {
    const vacuum = new Database(livePath);
    try {
      vacuum.run("PRAGMA busy_timeout = 10000");
      // Fold any WAL pages into the main file so the bytes we measure are real,
      // and so the subsequent VACUUM can actually shrink the file.
      vacuum.query("PRAGMA wal_checkpoint(TRUNCATE)").get();
      const bytes = sizeOf(livePath);
      // Setting the mode requires the same full rewrite, so do both in one pass.
      vacuum.run("PRAGMA auto_vacuum = INCREMENTAL");
      vacuum.run("VACUUM");
      return bytes;
    } finally {
      vacuum.close();
    }
  })();

  landTruncation(livePath);
  return report("full-vacuum", beforeBytes, sizeOf(livePath), performance.now() - started);
}

/**
 * Reclaim the live DB's freelist using the cheapest strategy the database
 * supports: incremental when it is already in incremental auto-vacuum mode,
 * otherwise a full VACUUM that also converts it (one-time cost, logged loudly).
 */
export function reclaimLiveDb(dataDir?: string): CompactionResult {
  const livePath = liveDbPath(dataDir);
  const stats = readLiveDbStats(dataDir);

  if (stats.autoVacuum === AUTO_VACUUM_INCREMENTAL) {
    if (stats.freelistCount === 0) {
      const bytes = sizeOf(livePath);
      return { via: "incremental-vacuum", beforeBytes: bytes, afterBytes: bytes, freedBytes: 0, durationMs: 0 };
    }
    // Incremental vacuum needs no temp file — it only moves pages inside the
    // existing file — so the only space requirement is the WAL it writes.
    assertArchiveSpace(
      dataDir,
      { kind: "copy", bytes: stats.freelistBytes, label: "incremental vacuum" },
      "reclaim live DB"
    );
    evictDbForDataDir(dataDir);
    const started = performance.now();
    const db = new Database(livePath);
    let beforeBytes: number;
    try {
      db.run("PRAGMA busy_timeout = 10000");
      db.query("PRAGMA wal_checkpoint(TRUNCATE)").get();
      beforeBytes = sizeOf(livePath);
      db.run("PRAGMA incremental_vacuum");
    } finally {
      db.close();
    }
    landTruncation(livePath);
    return report("incremental-vacuum", beforeBytes, sizeOf(livePath), performance.now() - started);
  }

  console.log(
    `[archive] live DB is auto_vacuum=${stats.autoVacuum} — converting to INCREMENTAL ` +
      `(one-time full VACUUM, this boot is the slow one)`
  );
  return compactLiveDb(dataDir);
}
