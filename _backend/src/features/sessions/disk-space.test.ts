import { describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { liveDbPath } from "../../db/client";
import { assertArchiveSpace, checkArchiveSpace } from "./disk-space";

describe("archive disk preflight", () => {
  test("a full vacuum requires one live-DB-size and passes when roomy", async () => {
    const base = join(tmpdir(), `vsh-space-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    const dataDir = join(base, "data");
    await mkdir(dataDir, { recursive: true });
    await writeFile(liveDbPath(dataDir), Buffer.alloc(1024));

    const r = checkArchiveSpace(dataDir, { kind: "full-vacuum" });
    expect(r.liveBytes).toBe(1024);
    expect(r.requiredBytes).toBe(1024);
    expect(r.ok).toBe(r.availableBytes >= r.requiredBytes);
    expect(() => assertArchiveSpace(dataDir, { kind: "full-vacuum" }, "test")).not.toThrow();

    await rm(base, { recursive: true, force: true });
  });

  test("a copy requires only the bytes being copied, not the live DB size", async () => {
    const base = join(tmpdir(), `vsh-space-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    const dataDir = join(base, "data");
    await mkdir(dataDir, { recursive: true });
    await writeFile(liveDbPath(dataDir), Buffer.alloc(1_000_000));

    const r = checkArchiveSpace(dataDir, { kind: "copy", bytes: 2048, label: "1 session" });
    expect(r.liveBytes).toBe(1_000_000);
    expect(r.requiredBytes).toBe(2048);
    expect(r.ok).toBe(r.availableBytes >= 2048);
    expect(() =>
      assertArchiveSpace(dataDir, { kind: "copy", bytes: 2048, label: "1 session" }, "test")
    ).not.toThrow();

    await rm(base, { recursive: true, force: true });
  });
});
