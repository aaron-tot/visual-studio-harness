import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CUSTOM_ELEMENT_SNAPSHOT_TTL_MS } from "../../../../_shared/types/custom-chat-elements";
import { createSnapshot, pruneSnapshots, readSnapshot } from "./snapshots";

let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "vsh-snapshots-"));
});
afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

function snapshot() {
  return createSnapshot({
    dataDir,
    name: "report",
    scope: "project",
    version: 2,
    html: "<!doctype html><html><body>hi</body></html>",
  });
}

describe("snapshots", () => {
  test("round-trips a snapshot by id", async () => {
    const { id } = await snapshot();
    const stored = await readSnapshot(dataDir, id);
    expect(stored?.name).toBe("report");
    expect(stored?.version).toBe(2);
    expect(stored?.html).toContain("hi");
  });

  test("rejects a non-uuid id (no path traversal)", async () => {
    expect(await readSnapshot(dataDir, "../../config")).toBeNull();
    expect(await readSnapshot(dataDir, "not-a-uuid")).toBeNull();
  });

  test("prunes snapshots past the TTL", async () => {
    const old = await snapshot();
    const fresh = await snapshot();
    const dir = join(dataDir, "custom-chat-elements", ".snapshots");
    const stale = new Date(Date.now() - CUSTOM_ELEMENT_SNAPSHOT_TTL_MS - 60_000);
    await utimes(join(dir, `${old.id}.json`), stale, stale);

    const removed = await pruneSnapshots(dataDir);
    expect(removed).toBe(1);
    expect(await readSnapshot(dataDir, old.id)).toBeNull();
    expect(await readSnapshot(dataDir, fresh.id)).not.toBeNull();
    expect((await readdir(dir)).filter((f) => f.endsWith(".json"))).toHaveLength(1);
  });
});
