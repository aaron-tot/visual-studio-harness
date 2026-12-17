/**
 * The "owned set" of a session: every live row the session owns, plus the
 * metrics we log about it.
 *
 * Computed once per session and then shared by the archive copy and the live
 * delete. Previously each of those two phases re-derived the closure, turn ids
 * and snapshot ids — four extra index scans per session, on a connection that
 * was opened twice.
 */
import type { Database } from "bun:sqlite";

type Row = Record<string, unknown>;

export interface OwnedStats {
  turns: number;
  steps: number;
  parts: number;
  spawns: number;
  /** Bytes of owned payload (tool output, raw request/response JSON, snapshots). */
  bytes: number;
}

export interface OwnedSet {
  rootId: string;
  title: string;
  /** Session `updated` timestamp — used to log the session's age. */
  updatedIso: string;
  closure: string[];
  turnIds: number[];
  promptSnapshotIds: number[];
  toolsSnapshotIds: number[];
  stats: OwnedStats;
}

export function placeholders(n: number): string {
  if (n === 0) return "NULL";
  return Array.from({ length: n }, () => "?").join(",");
}

/** rootId + every descendant session (by parent_id), recursively. */
function computeClosure(live: Database, rootId: string): string[] {
  const rows = live
    .query(
      `WITH RECURSIVE closure(id) AS (
         SELECT id FROM sessions WHERE id = ?
         UNION
         SELECT s.id FROM sessions s JOIN closure c ON s.parent_id = c.id
       )
       SELECT id FROM closure`
    )
    .all(rootId) as Row[];
  return rows.map((r) => String(r.id));
}

function turnIdsForSessions(live: Database, closure: string[]): number[] {
  if (closure.length === 0) return [];
  const rows = live
    .query(`SELECT id FROM turns WHERE session_id IN (${placeholders(closure.length)})`)
    .all(...closure) as Row[];
  return rows.map((r) => Number(r.id));
}

function collectPromptSnapshotIds(live: Database, closure: string[]): number[] {
  if (closure.length === 0) return [];
  const cls = placeholders(closure.length);
  // Two `IN (${cls})` occurrences → supply the closure twice.
  const rows = live
    .query(
      `SELECT snapshot_id FROM (
         SELECT DISTINCT system_prompt_snapshot_id AS snapshot_id
           FROM turns WHERE session_id IN (${cls}) AND system_prompt_snapshot_id IS NOT NULL
         UNION
         SELECT DISTINCT prompt_snapshot_id AS snapshot_id
           FROM steps WHERE session_id IN (${cls}) AND prompt_snapshot_id IS NOT NULL
       )`
    )
    .all(...closure, ...closure) as Row[];
  return rows.map((r) => Number(r.snapshot_id));
}

function collectToolsSnapshotIds(live: Database, closure: string[]): number[] {
  if (closure.length === 0) return [];
  const rows = live
    .query(
      `SELECT DISTINCT tools_snapshot_id AS snapshot_id FROM turns
        WHERE session_id IN (${placeholders(closure.length)}) AND tools_snapshot_id IS NOT NULL`
    )
    .all(...closure) as Row[];
  return rows.map((r) => Number(r.snapshot_id));
}

function collectCounts(live: Database, closure: string[]): Omit<OwnedStats, "bytes"> {
  if (closure.length === 0) return { turns: 0, steps: 0, parts: 0, spawns: 0 };
  const cls = placeholders(closure.length);
  const row = live
    .query(
      `SELECT
         (SELECT COUNT(*) FROM turns WHERE session_id IN (${cls})) AS turns,
         (SELECT COUNT(*) FROM steps WHERE session_id IN (${cls})) AS steps,
         (SELECT COUNT(*) FROM step_parts WHERE session_id IN (${cls})) AS parts,
         (SELECT COUNT(*) FROM subagent_spawns
            WHERE parent_session_id IN (${cls}) OR child_session_id IN (${cls})) AS spawns`
    )
    .get(...closure, ...closure, ...closure, ...closure, ...closure) as Row;
  return {
    turns: Number(row.turns),
    steps: Number(row.steps),
    parts: Number(row.parts),
    spawns: Number(row.spawns),
  };
}

/**
 * Bytes of owned payload. Reads the blob columns, so it costs about one pass
 * over the session's own data — the same pages the copy is about to read, which
 * leaves them warm in the page cache. It is what makes the batch disk preflight
 * exact instead of a guess.
 */
function collectBytes(
  live: Database,
  closure: string[],
  promptSnapshotIds: number[],
  toolsSnapshotIds: number[]
): number {
  if (closure.length === 0) return 0;
  const cls = placeholders(closure.length);
  const pcls = placeholders(promptSnapshotIds.length);
  const tcls = placeholders(toolsSnapshotIds.length);
  const params = [
    ...closure,
    ...closure,
    ...closure,
    ...promptSnapshotIds,
    ...toolsSnapshotIds,
  ];
  const row = live
    .query(
      `SELECT
         (SELECT COALESCE(SUM(LENGTH(data)), 0)
            FROM step_parts WHERE session_id IN (${cls}))
       + (SELECT COALESCE(SUM(COALESCE(LENGTH(raw_request_json), 0)
                            + COALESCE(LENGTH(raw_response_json), 0)
                            + COALESCE(LENGTH(config_snapshot_json), 0)), 0)
            FROM turns WHERE session_id IN (${cls}))
       + (SELECT COALESCE(SUM(COALESCE(LENGTH(raw_request_json), 0)
                            + COALESCE(LENGTH(raw_response_json), 0)
                            + COALESCE(LENGTH(provider_metadata_json), 0)
                            + COALESCE(LENGTH(usage_raw_json), 0)), 0)
            FROM steps WHERE session_id IN (${cls}))
       + (SELECT COALESCE(SUM(COALESCE(LENGTH(content), 0)), 0)
            FROM prompt_snapshots WHERE id IN (${pcls}))
       + (SELECT COALESCE(SUM(COALESCE(LENGTH(tools_json), 0)
                            + COALESCE(LENGTH(tool_names_json), 0)), 0)
            FROM tools_snapshots WHERE id IN (${tcls})) AS bytes`
    )
    .get(...params) as Row;
  return Number(row.bytes);
}

/** Resolve a session's owned set. Returns null when the root row no longer exists. */
export function computeOwnedSet(live: Database, rootId: string): OwnedSet | null {
  const root = live
    .query(`SELECT title, updated FROM sessions WHERE id = ?`)
    .get(rootId) as Row | null;
  if (!root) return null;

  const closure = computeClosure(live, rootId);
  if (closure.length === 0) return null;

  const turnIds = turnIdsForSessions(live, closure);
  const promptSnapshotIds = collectPromptSnapshotIds(live, closure);
  const toolsSnapshotIds = collectToolsSnapshotIds(live, closure);
  const counts = collectCounts(live, closure);
  const bytes = collectBytes(live, closure, promptSnapshotIds, toolsSnapshotIds);

  return {
    rootId,
    title: String(root.title),
    updatedIso: String(root.updated),
    closure,
    turnIds,
    promptSnapshotIds,
    toolsSnapshotIds,
    stats: { ...counts, bytes },
  };
}
