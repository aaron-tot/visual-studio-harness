import { join } from "node:path";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { atomicWriteFile } from "../tools/host/atomic-write";
import {
  CUSTOM_ELEMENT_SNAPSHOT_MAX,
  CUSTOM_ELEMENT_SNAPSHOT_TTL_MS,
  type CustomElementScope,
  type CustomElementSnapshot,
} from "../../../../_shared/types/custom-chat-elements";

const SNAPSHOT_DIR = ".snapshots";
const SNAPSHOT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function snapshotsDir(dataDir: string): string {
  return join(dataDir, "custom-chat-elements", SNAPSHOT_DIR);
}

export interface CreateSnapshotParams {
  dataDir: string;
  name: string;
  scope: CustomElementScope;
  version: number;
  html: string;
}

/** Freeze a rendered document so a standalone tab can serve it later. */
export async function createSnapshot(params: CreateSnapshotParams): Promise<{ id: string }> {
  const id = randomUUID();
  const snapshot: CustomElementSnapshot = {
    id,
    name: params.name,
    scope: params.scope,
    version: params.version,
    html: params.html,
    createdAt: new Date().toISOString(),
  };
  await atomicWriteFile(
    join(snapshotsDir(params.dataDir), `${id}.json`),
    JSON.stringify(snapshot),
  );
  await pruneSnapshots(params.dataDir);
  return { id };
}

/** Read a snapshot by id. Rejects ids that are not UUIDs (no path traversal). */
export async function readSnapshot(
  dataDir: string,
  id: string,
): Promise<CustomElementSnapshot | null> {
  if (!SNAPSHOT_ID_PATTERN.test(id)) return null;
  const file = join(snapshotsDir(dataDir), `${id}.json`);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(await readFile(file, "utf-8")) as CustomElementSnapshot;
  } catch {
    return null;
  }
}

/** Drop snapshots beyond the TTL and beyond the max count (oldest first). */
export async function pruneSnapshots(dataDir: string): Promise<number> {
  const dir = snapshotsDir(dataDir);
  if (!existsSync(dir)) return 0;
  await mkdir(dir, { recursive: true });
  const files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
  const now = Date.now();
  const kept: { file: string; mtimeMs: number }[] = [];
  let removed = 0;

  for (const file of files) {
    const info = await stat(join(dir, file)).catch(() => null);
    if (!info) continue;
    if (now - info.mtimeMs > CUSTOM_ELEMENT_SNAPSHOT_TTL_MS) {
      await rm(join(dir, file), { force: true });
      removed++;
      continue;
    }
    kept.push({ file, mtimeMs: info.mtimeMs });
  }

  kept.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const stale of kept.slice(CUSTOM_ELEMENT_SNAPSHOT_MAX)) {
    await rm(join(dir, stale.file), { force: true });
    removed++;
  }
  return removed;
}
