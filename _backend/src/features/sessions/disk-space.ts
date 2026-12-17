import { existsSync, statSync, statfsSync } from "node:fs";
import { dirname } from "node:path";
import { archiveDbPath, liveDbPath } from "../../db/client";
import { formatBytes } from "../../utils/bytes";

/** Thrown when an archive/migration is refused because the disk is too full. */
export class InsufficientDiskSpaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InsufficientDiskSpaceError";
  }
}

/**
 * What the caller is about to do, and therefore how much free space it needs.
 * There is deliberately no default: every call site states its requirement.
 *
 * - `full-vacuum` — SQLite rebuilds the whole file into a temp copy, so it needs
 *   roughly one live-DB-size of free space.
 * - `copy` — writing `bytes` into the archive DB (plus that same amount of WAL).
 *   An incremental vacuum needs no temp space, so it also uses this form with
 *   the freelist size, which is already allocated inside the live DB file.
 */
export type SpaceRequirement =
  | { kind: "full-vacuum" }
  | { kind: "copy"; bytes: number; label: string };

export interface ArchiveSpaceReport {
  ok: boolean;
  /** Free bytes required for this operation. */
  requiredBytes: number;
  /** Free bytes currently available on the data filesystem. */
  availableBytes: number;
  liveBytes: number;
  archiveBytes: number;
}

function fileBytes(path: string): number {
  try {
    return existsSync(path) ? statSync(path).size : 0;
  } catch {
    return 0;
  }
}

function requiredBytesFor(need: SpaceRequirement, liveBytes: number): number {
  return need.kind === "full-vacuum" ? liveBytes : need.bytes;
}

function describeNeed(need: SpaceRequirement): string {
  return need.kind === "full-vacuum" ? "full vacuum" : `copy ${need.label}`;
}

/**
 * Preflight for archiving/compaction. Logs one `[archive] disk preflight` line
 * per call with the findings and verdict.
 */
export function checkArchiveSpace(
  dataDir: string | undefined,
  need: SpaceRequirement
): ArchiveSpaceReport {
  const live = liveDbPath(dataDir);
  const arch = archiveDbPath(dataDir);
  const liveBytes = fileBytes(live);
  const archiveBytes = fileBytes(arch);
  const requiredBytes = requiredBytesFor(need, liveBytes);
  const fs = statfsSync(dirname(live));
  const availableBytes = Number(fs.bavail) * Number(fs.bsize);
  const ok = availableBytes >= requiredBytes;
  console.log(
    `[archive] disk preflight: liveDB=${formatBytes(liveBytes)} archiveDB=${formatBytes(archiveBytes)} ` +
      `free=${formatBytes(availableBytes)} required=${formatBytes(requiredBytes)} ` +
      `(${describeNeed(need)}) -> ${ok ? "OK" : "INSUFFICIENT"}`
  );
  return { ok, requiredBytes, availableBytes, liveBytes, archiveBytes };
}

/** Fail loudly (before any copy) when there is not enough room to archive. */
export function assertArchiveSpace(
  dataDir: string | undefined,
  need: SpaceRequirement,
  context: string
): void {
  const r = checkArchiveSpace(dataDir, need);
  if (!r.ok) {
    throw new InsufficientDiskSpaceError(
      `[archive] insufficient disk space (${context}): need ${formatBytes(r.requiredBytes)} free ` +
        `for ${describeNeed(need)}, have ${formatBytes(r.availableBytes)}`
    );
  }
}
