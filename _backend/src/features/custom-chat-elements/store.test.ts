import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CustomElementError,
  deleteElement,
  listElements,
  loadElement,
  restoreVersion,
  saveElement,
} from "./store";

let root: string;
let dataDir: string;
let workspaceRoot: string;
const sessionId = "session-1";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "vsh-elements-"));
  dataDir = join(root, "data");
  workspaceRoot = join(root, "ws");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function save(overrides: Record<string, unknown> = {}) {
  return saveElement({
    dataDir,
    workspaceRoot,
    sessionId,
    name: "daily-report",
    title: "Daily Report",
    description: "Status report",
    html: "<h1 id='t'></h1><script>document.getElementById('t').textContent = window.__DATA__.title</script>",
    ...overrides,
  });
}

describe("saveElement", () => {
  test("creates a project-scoped element with version 1", async () => {
    const saved = await save();
    expect(saved.created).toBe(true);
    expect(saved.version).toBe(1);
    expect(saved.scope).toBe("project");
    expect(saved.path).toBe(join(workspaceRoot, ".agentHarness", "custom-chat-elements", "daily-report"));

    const meta = JSON.parse(await readFile(join(saved.path, "element.json"), "utf-8"));
    expect(meta.version).toBe(1);
    expect(meta.title).toBe("Daily Report");
  });

  test("an update bumps the version and keeps the previous html in history", async () => {
    const first = await save();
    const second = await save({ html: "<p>v2</p>" });
    expect(second.version).toBe(2);
    expect(second.created).toBe(false);

    const detail = await loadElement({ dataDir, workspaceRoot, sessionId, name: "daily-report" });
    expect(detail.version).toBe(2);
    expect(detail.html).toBe("<p>v2</p>");
    expect(detail.versions.map((v) => v.version)).toEqual([1]);

    const historyFile = await readFile(join(first.path, "history", "1.json"), "utf-8");
    expect(historyFile).toContain("window.__DATA__");
  });

  test("rejects an invalid slug", async () => {
    await expect(save({ name: "Bad Name!" })).rejects.toBeInstanceOf(CustomElementError);
  });

  test("rejects html over the size limit", async () => {
    const huge = "x".repeat(256 * 1024 + 1);
    await expect(save({ html: huge })).rejects.toBeInstanceOf(CustomElementError);
  });

  test("session scope requires a session id", async () => {
    await expect(save({ scope: "session", sessionId: undefined })).rejects.toBeInstanceOf(
      CustomElementError,
    );
  });

  test("global scope lands in the data dir", async () => {
    const saved = await save({ scope: "global" });
    expect(saved.path).toBe(join(dataDir, "custom-chat-elements", "daily-report"));
  });
});

describe("loadElement / listElements / deleteElement", () => {
  test("a project element shadows a global one with the same name", async () => {
    await save({ scope: "global", title: "Global" });
    await save({ scope: "project", title: "Project" });

    const detail = await loadElement({ dataDir, workspaceRoot, sessionId, name: "daily-report" });
    expect(detail.scope).toBe("project");
    expect(detail.title).toBe("Project");

    const listed = await listElements({ dataDir, workspaceRoot, sessionId });
    expect(listed).toHaveLength(1);
    expect(listed[0].scope).toBe("project");
  });

  test("list with an explicit scope filters to it", async () => {
    await save({ scope: "global" });
    await save({ scope: "project" });
    const globalOnly = await listElements({ dataDir, scope: "global", workspaceRoot, sessionId });
    expect(globalOnly.map((e) => e.scope)).toEqual(["global"]);
  });

  test("missing element errors loudly", async () => {
    await expect(
      loadElement({ dataDir, workspaceRoot, sessionId, name: "nope" }),
    ).rejects.toBeInstanceOf(CustomElementError);
  });

  test("delete removes the element directory", async () => {
    const saved = await save();
    await deleteElement({ dataDir, workspaceRoot, sessionId, name: "daily-report", scope: "project" });
    expect(existsSync(saved.path)).toBe(false);
  });
});

describe("restoreVersion", () => {
  test("restores an older html as a new version", async () => {
    await save();
    await save({ html: "<p>v2</p>" });
    const restored = await restoreVersion({
      dataDir,
      workspaceRoot,
      sessionId,
      name: "daily-report",
      version: 1,
    });
    expect(restored.version).toBe(3);
    const detail = await loadElement({ dataDir, workspaceRoot, sessionId, name: "daily-report" });
    expect(detail.html).toContain("window.__DATA__");
    expect(detail.versions.map((v) => v.version)).toEqual([2, 1]);
  });
});
