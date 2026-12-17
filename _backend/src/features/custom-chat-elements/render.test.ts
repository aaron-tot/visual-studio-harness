import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveElement } from "./store";
import { RenderError, buildRenderDocument, createRestPathResolver } from "./render";

let root: string;
let dataDir: string;
let workspaceRoot: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "vsh-render-"));
  dataDir = join(root, "data");
  workspaceRoot = join(root, "ws");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function seed(overrides: Record<string, unknown> = {}) {
  await saveElement({
    dataDir,
    workspaceRoot,
    sessionId: "s1",
    name: "report",
    title: "Report",
    description: "desc",
    html: "<div id='out'></div><script>document.getElementById('out').textContent = window.__DATA__.title</script>",
    dataSchema: {
      type: "object",
      required: ["title"],
      properties: { title: { type: "string" } },
    },
    ...overrides,
  });
}

describe("buildRenderDocument", () => {
  test("injects the payload and element meta before the body markup", async () => {
    await seed();
    const rendered = await buildRenderDocument(
      { dataDir, workspaceRoot, sessionId: "s1", name: "report", data: { title: "Today" } },
      async (p) => p,
    );
    expect(rendered.version).toBe(1);
    expect(rendered.scope).toBe("project");
    expect(rendered.dataBytes).toBeGreaterThan(0);
    expect(rendered.html).toContain('window.__DATA__ = {"title":"Today"}');
    expect(rendered.html).toContain('window.__ELEMENT__ = {"name":"report","scope":"project","version":1}');
    expect(rendered.html.indexOf("window.__DATA__")).toBeLessThan(rendered.html.indexOf("<body>"));
  });

  test("escapes a payload that tries to close the script tag", async () => {
    await seed();
    const rendered = await buildRenderDocument(
      {
        dataDir,
        workspaceRoot,
        sessionId: "s1",
        name: "report",
        data: { title: "</script><script>alert(1)</script>" },
      },
      async (p) => p,
    );
    expect(rendered.html).not.toContain("</script><script>alert(1)");
    expect(rendered.html).toContain("\\u003c/script>");
  });

  test("rejects a payload that breaks the dataSchema, naming the failing path", async () => {
    await seed();
    await expect(
      buildRenderDocument({ dataDir, workspaceRoot, name: "report", data: { title: 5 } }, async (p) => p),
    ).rejects.toThrow(/title: expected string/);
  });

  test("errors when the element does not exist", async () => {
    await expect(
      buildRenderDocument({ dataDir, workspaceRoot, name: "missing", data: {} }, async (p) => p),
    ).rejects.toThrow(/not found/);
  });

  test("preview renders without validating the payload", async () => {
    await seed();
    const rendered = await buildRenderDocument(
      { dataDir, workspaceRoot, name: "report", data: {}, preview: true },
      async (p) => p,
    );
    expect(rendered.html).toContain("window.__DATA__ = {}");
  });

  test("RenderError is thrown for schema violations", async () => {
    await seed();
    await expect(
      buildRenderDocument({ dataDir, workspaceRoot, name: "report", data: {} }, async (p) => p),
    ).rejects.toBeInstanceOf(RenderError);
  });
});

describe("createRestPathResolver", () => {
  test("accepts a path inside the workspace", async () => {
    const resolver = createRestPathResolver({ dataDir, workspaceRoot });
    expect(await resolver("reports/day.json")).toBe(join(workspaceRoot, "reports/day.json"));
  });

  test("refuses a path outside the workspace without an allow verdict", async () => {
    const resolver = createRestPathResolver({ dataDir, workspaceRoot });
    await expect(resolver("/etc/passwd")).rejects.toThrow();
  });
});
