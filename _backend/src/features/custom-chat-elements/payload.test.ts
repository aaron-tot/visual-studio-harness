import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PayloadError, resolvePayload } from "./payload";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "vsh-payload-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const allowAny = async (p: string) => p;

describe("resolvePayload", () => {
  test("accepts an inline object, array or scalar", async () => {
    expect((await resolvePayload({ data: { a: 1 } }, allowAny)).value).toEqual({ a: 1 });
    expect((await resolvePayload({ data: [1, 2] }, allowAny)).value).toEqual([1, 2]);
    expect((await resolvePayload({ data: "text" }, allowAny)).value).toBe("text");
    expect((await resolvePayload({ data: 0 }, allowAny)).source).toBe("inline");
  });

  test("rejects passing both data and dataFile", async () => {
    await expect(resolvePayload({ data: {}, dataFile: "a.json" }, allowAny)).rejects.toBeInstanceOf(
      PayloadError,
    );
  });

  test("rejects passing neither", async () => {
    await expect(resolvePayload({}, allowAny)).rejects.toBeInstanceOf(PayloadError);
  });

  test("reads a JSON file through the supplied path guard", async () => {
    const file = join(root, "data.json");
    await writeFile(file, JSON.stringify({ rows: [{ a: 1 }] }), "utf-8");
    const resolved = await resolvePayload({ dataFile: "data.json" }, async () => file);
    expect(resolved.value).toEqual({ rows: [{ a: 1 }] });
    expect(resolved.source).toBe("file");
  });

  test("surfaces the guard's rejection for a disallowed path", async () => {
    await expect(
      resolvePayload({ dataFile: "../escape.json" }, async () => {
        throw new Error("outside workspace");
      }),
    ).rejects.toThrow(/not accessible/);
  });

  test("rejects a file that is not valid JSON", async () => {
    const file = join(root, "bad.json");
    await writeFile(file, "not json", "utf-8");
    await expect(resolvePayload({ dataFile: "bad.json" }, async () => file)).rejects.toThrow(
      /not valid JSON/,
    );
  });

  test("rejects an oversized inline payload", async () => {
    const huge = { blob: "x".repeat(256 * 1024 + 1) };
    await expect(resolvePayload({ data: huge }, allowAny)).rejects.toBeInstanceOf(PayloadError);
  });
});
