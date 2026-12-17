/**
 * Delete a session's owned rows from the live DB.
 *
 * Runs on the same connection as the archive copy, in its own transaction after
 * the copy has committed. A retry after a failed delete is idempotent: the rows
 * are gone and the archive insert uses `INSERT OR IGNORE`.
 *
 * Snapshot rows are only deleted when no remaining live turn/step references
 * them, because they are shared across sessions by content hash.
 */
import type { Database } from "bun:sqlite";
import { placeholders, type OwnedSet } from "./owned-set";

function deleteUnreferencedSnapshots(
  live: Database,
  promptSnapshotIds: number[],
  toolsSnapshotIds: number[]
): void {
  if (promptSnapshotIds.length > 0) {
    live
      .query(
        `DELETE FROM prompt_snapshots WHERE id IN (${placeholders(promptSnapshotIds.length)})
           AND NOT EXISTS (
             SELECT 1 FROM turns t WHERE t.system_prompt_snapshot_id = prompt_snapshots.id
           )
           AND NOT EXISTS (
             SELECT 1 FROM steps s WHERE s.prompt_snapshot_id = prompt_snapshots.id
           )`
      )
      .run(...promptSnapshotIds);
  }
  if (toolsSnapshotIds.length > 0) {
    live
      .query(
        `DELETE FROM tools_snapshots WHERE id IN (${placeholders(toolsSnapshotIds.length)})
           AND NOT EXISTS (
             SELECT 1 FROM turns tr WHERE tr.tools_snapshot_id = tools_snapshots.id
           )`
      )
      .run(...toolsSnapshotIds);
  }
}

/** Delete the owned rows from live and commit. Throws (rolled back) on error. */
export function deleteOwnedFromLive(live: Database, owned: OwnedSet): void {
  const cls = placeholders(owned.closure.length);
  const tidCls = placeholders(owned.turnIds.length);

  live.run("BEGIN");
  try {
    if (owned.turnIds.length > 0) {
      live
        .query(`DELETE FROM turn_context WHERE turn_id IN (${tidCls})`)
        .run(...owned.turnIds);
    }
    live.query(`DELETE FROM step_parts WHERE session_id IN (${cls})`).run(...owned.closure);
    live.query(`DELETE FROM steps WHERE session_id IN (${cls})`).run(...owned.closure);
    live.query(`DELETE FROM turns WHERE session_id IN (${cls})`).run(...owned.closure);
    live.query(`DELETE FROM summary_ranges WHERE session_id IN (${cls})`).run(...owned.closure);
    live
      .query(
        `DELETE FROM subagent_spawns WHERE parent_session_id IN (${cls}) OR child_session_id IN (${cls})`
      )
      .run(...owned.closure, ...owned.closure);
    live.query(`DELETE FROM events WHERE session_id IN (${cls})`).run(...owned.closure);
    live.query(`DELETE FROM sessions WHERE id IN (${cls})`).run(...owned.closure);

    deleteUnreferencedSnapshots(live, owned.promptSnapshotIds, owned.toolsSnapshotIds);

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
