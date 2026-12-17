import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { eq } from "drizzle-orm";
import { getDbForDataDir } from "../../db/client";
import { turns } from "../../db/schema";
import { createSession } from "../sessions/db";
import { projectSessionChat } from "./project-chat";
import { createTurn } from "./db-trace";

const SESSION_ID = "test-project-chat-origin";
let dataDir: string;

function nowIso(): string {
  return new Date().toISOString();
}

beforeAll(async () => {
  const base = join(tmpdir(), `vsh-project-chat-origin-${Date.now()}`);
  dataDir = join(base, "data");
  await mkdir(dataDir, { recursive: true });
  getDbForDataDir(dataDir);
  createSession(
    {
      id: SESSION_ID,
      title: "origin",
      providerName: "test",
      modelName: "test",
      created: nowIso(),
      updated: nowIso(),
    },
    dataDir,
  );

  const db = getDbForDataDir(dataDir);
  db.insert(turns).values({
    sessionId: SESSION_ID,
    turnNumber: 1,
    userContent: "real user question",
    userTimestamp: nowIso(),
    status: "success",
    success: 1,
    startedAt: nowIso(),
    completedAt: nowIso(),
  }).run();

  const autoTurnId = createTurn(
    SESSION_ID,
    2,
    "<system>nudge prompt</system>",
    nowIso(),
    { origin: "auto_continue", modelName: "test-model" },
    dataDir,
  );
  db.update(turns)
    .set({ status: "success", success: 1, completedAt: nowIso() })
    .where(eq(turns.id, autoTurnId))
    .run();
});

afterAll(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

describe("chat projection: turn origin", () => {
  test("user turns are never flagged as auto-continue", () => {
    const messages = projectSessionChat(SESSION_ID, dataDir);
    const real = messages.find((m) => m.content === "real user question");
    expect(real?.role).toBe("user");
    expect(real?.isAutoContinue).toBeUndefined();
  });

  test("auto-continue turns flag their user message but keep content and turn anchor", () => {
    const messages = projectSessionChat(SESSION_ID, dataDir);
    const nudge = messages.find((m) => m.role === "user" && m.content.includes("nudge prompt"));
    expect(nudge?.isAutoContinue).toBe(true);
    expect(nudge?.turnId).toBe(2);
    // The turn is still a full participant: its assistant counterpart exists.
    const assistant = messages.find((m) => m.role === "assistant" && m.turnId === 2);
    expect(assistant).toBeDefined();
  });

  test("createTurn defaults origin to user", () => {
    const db = getDbForDataDir(dataDir);
    const id = createTurn(SESSION_ID, 3, "plain send", nowIso(), undefined, dataDir);
    const row = db.select({ origin: turns.origin }).from(turns).where(eq(turns.id, id)).get();
    expect(row?.origin).toBe("user");
  });
});
