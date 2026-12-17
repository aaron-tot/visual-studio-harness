/**
 * Copy a session's owned graph into an attached `archive` schema.
 *
 * Snapshot dedupe rules (unchanged): `prompt_snapshots` / `tools_snapshots` are
 * content-hash deduped across all sessions and a given content_hash maps to
 * exactly one id in live. We always copy snapshot rows with their live ids, so
 * the archive ·id ↔ content_hash mapping stays identical to live — FKs remain
 * valid and `INSERT OR IGNORE` is idempotent on re-archive.
 *
 * Failure model: this commits before the live delete runs. On error it rolls
 * back and rethrows, so the live rows are never touched.
 */
import type { Database } from "bun:sqlite";
import { placeholders, type OwnedSet } from "./owned-set";

function copySnapshots(live: Database, owned: OwnedSet): void {
  const { promptSnapshotIds, toolsSnapshotIds } = owned;
  if (promptSnapshotIds.length > 0) {
    live
      .query(
        `INSERT OR IGNORE INTO archive.prompt_snapshots
           (id, content_hash, content, created_at)
         SELECT id, content_hash, content, created_at FROM main.prompt_snapshots
           WHERE id IN (${placeholders(promptSnapshotIds.length)})`
      )
      .run(...promptSnapshotIds);
  }
  if (toolsSnapshotIds.length > 0) {
    live
      .query(
        `INSERT OR IGNORE INTO archive.tools_snapshots
           (id, content_hash, tools_json, tool_names_json, created_at)
         SELECT id, content_hash, tools_json, tool_names_json, created_at
           FROM main.tools_snapshots WHERE id IN (${placeholders(toolsSnapshotIds.length)})`
      )
      .run(...toolsSnapshotIds);
  }
}

/** Copy the owned rows into `archive` and commit. Throws (rolled back) on error. */
export function copyOwnedToArchive(live: Database, owned: OwnedSet): void {
  const cls = placeholders(owned.closure.length);
  const tidCls = placeholders(owned.turnIds.length);

  live.run("BEGIN");
  try {
    copySnapshots(live, owned);

    live
      .query(`INSERT OR IGNORE INTO archive.sessions SELECT * FROM main.sessions WHERE id IN (${cls})`)
      .run(...owned.closure);
    live
      .query(`INSERT OR IGNORE INTO archive.turns SELECT * FROM main.turns WHERE session_id IN (${cls})`)
      .run(...owned.closure);
    live
      .query(`INSERT OR IGNORE INTO archive.steps SELECT * FROM main.steps WHERE session_id IN (${cls})`)
      .run(...owned.closure);
    live
      .query(`INSERT OR IGNORE INTO archive.step_parts SELECT * FROM main.step_parts WHERE session_id IN (${cls})`)
      .run(...owned.closure);
    if (owned.turnIds.length > 0) {
      live
        .query(`INSERT OR IGNORE INTO archive.turn_context SELECT * FROM main.turn_context WHERE turn_id IN (${tidCls})`)
        .run(...owned.turnIds);
    }
    live
      .query(`INSERT OR IGNORE INTO archive.summary_ranges SELECT * FROM main.summary_ranges WHERE session_id IN (${cls})`)
      .run(...owned.closure);
    live
      .query(
        `INSERT OR IGNORE INTO archive.subagent_spawns
           SELECT * FROM main.subagent_spawns
           WHERE parent_session_id IN (${cls}) OR child_session_id IN (${cls})`
      )
      .run(...owned.closure, ...owned.closure);
    live
      .query(`INSERT OR IGNORE INTO archive.events SELECT * FROM main.events WHERE session_id IN (${cls})`)
      .run(...owned.closure);

    live.run("COMMIT");
  } catch (err) {
    // Best effort: a rollback failure must not mask the original error, and the
    // connection is reused for the next session in the batch.
    try {
      live.run("ROLLBACK");
    } catch {
      /* no active transaction */
    }
    throw err;
  }
}
