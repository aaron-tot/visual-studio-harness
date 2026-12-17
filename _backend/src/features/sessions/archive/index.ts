/**
 * Session archive: move archived sessions (and their owned graph) from the live
 * DB into the sibling archive DB.
 *
 * Layout:
 * - `owned-set`  — everything a session owns + its size/metrics, computed once
 * - `copy`       — INSERT the owned set into the attached archive schema
 * - `delete`     — DELETE the owned set from live (snapshot refcount aware)
 * - `compact`    — reclaim freed pages (incremental when possible, VACUUM on demand)
 * - `migrate`    — the batch + single-session entry points
 */
export { migrateArchivedSessions, moveSessionToArchive } from "./migrate";
export type { MigrationResult, MovedSession } from "./migrate";
export { compactLiveDb, reclaimLiveDb, readLiveDbStats } from "./compact";
export type { CompactionMode, CompactionResult, LiveDbStats } from "./compact";
