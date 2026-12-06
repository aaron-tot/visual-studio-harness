import { describe, expect, test, afterEach } from "bun:test";
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DictationEngine } from "./engine";
import { DictationError, buildServeArgs } from "./wire";
import { DEFAULT_DICTATION } from "../../../../_shared/types/dictation";
import type { DictationConfig } from "../../../../_shared/types";

const STUB = `#!/usr/bin/env bun
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf("--" + name); return i >= 0 ? args[i + 1] : ""; };
if (args.includes("--probe")) {
  console.log(JSON.stringify({ ok: true, version: "stub", engine: "parakeet", model: "m", modelInstalled: true }));
  process.exit(0);
}
const port = Number(flag("port"));
const token = flag("token");
const session = { session_id: "a".repeat(32), state: "listening", detail: "listening", pending: 0,
  speech: false, started_at: Date.now() / 1000, error: "", finals: [] };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status,
  headers: { "Content-Type": "application/json" } });
Bun.serve({ port, hostname: "127.0.0.1", fetch(request) {
  const url = new URL(request.url);
  if (request.headers.get("x-vox-token") !== token) return json({ error: "bad token", code: "bad_token" }, 400);
  if (url.pathname === "/health") return json({ ok: true, state: "ready", detail: "stub ready",
    error: "", model_loaded: true, session });
  if (url.pathname === "/session" && request.method === "POST") {
    session.finals.push({ seq: 1, text: "hello there", actions: [{ kind: "text", value: "hello there" }], decode_s: 0.2, note: "" });
    return json(session, 201);
  }
  if (url.pathname.endsWith("/stop") && request.method === "POST") {
    session.state = "closed";
    return json(session);
  }
  if (url.pathname === "/session/" + session.session_id && request.method === "DELETE") {
    session.state = "closed"; session.finals = [];
    return json(session);
  }
  if (url.pathname === "/session/" + session.session_id) return json(session);
  return json({ error: "no route", code: "no_route" }, 404);
} });
`;

const CRASHING = `#!/usr/bin/env bun
console.error("boom: model exploded");
process.exit(3);
`;

let cleanup: (() => void) | null = null;
let nextPort = 8930;

afterEach(() => {
  cleanup?.();
  cleanup = null;
});

function stubEngine(body = STUB): string {
  const dir = mkdtempSync(join(tmpdir(), "vox-stub-"));
  const path = join(dir, "vox");
  writeFileSync(path, body);
  chmodSync(path, 0o755);
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  return path;
}

/** One config object per engine: the port is fixed for the run. */
function makeConfig(overrides: Partial<DictationConfig> = {}): DictationConfig {
  return {
    ...DEFAULT_DICTATION,
    port: nextPort++,
    enabled: true,
    enginePath: "/nonexistent",
    ...overrides,
  };
}

describe("buildServeArgs", () => {
  test("keeps the model loaded only when alwaysReady", () => {
    const args = buildServeArgs(makeConfig({ alwaysReady: true, idleExitSeconds: 300 }), "token");
    expect(args[args.indexOf("--load-policy") + 1]).toBe("on-start");
    expect(args[args.indexOf("--idle-exit-s") + 1]).toBe("0");
  });

  test("honours the idle window when not always ready", () => {
    const args = buildServeArgs(makeConfig({ alwaysReady: false, idleExitSeconds: 90 }), "token");
    expect(args[args.indexOf("--load-policy") + 1]).toBe("on-demand");
    expect(args[args.indexOf("--idle-exit-s") + 1]).toBe("90");
  });

  test("passes every configured value as its own flag", () => {
    const args = buildServeArgs(makeConfig({ model: "whisper-large", decodeWorkers: 3, language: "en" }), "tok");
    expect(args[args.indexOf("--model") + 1]).toBe("whisper-large");
    expect(args[args.indexOf("--decode-workers") + 1]).toBe("3");
    expect(args[args.indexOf("--language") + 1]).toBe("en");
  });
});

describe("DictationEngine", () => {
  test("reports stopped before anything runs", async () => {
    const engine = new DictationEngine(() => makeConfig());
    const status = await engine.status();
    expect(status.state).toBe("stopped");
    expect(status.pid).toBeNull();
  });

  test("refuses a missing engine path", async () => {
    const engine = new DictationEngine(() => makeConfig());
    await expect(engine.ensureRunning()).rejects.toMatchObject({ code: "engine_missing" });
  });

  test("refuses when dictation is disabled", async () => {
    const engine = new DictationEngine(() => makeConfig({ enabled: false }));
    await expect(engine.ensureRunning()).rejects.toMatchObject({ code: "disabled" });
  });

  test("probes the engine and reports the model", async () => {
    const config = makeConfig({ enginePath: stubEngine() });
    const engine = new DictationEngine(() => config);
    const probe = await engine.probe();
    expect(probe.ok).toBe(true);
    expect(probe.modelInstalled).toBe(true);
  });

  test("surfaces a crashing engine with its stderr", async () => {
    const config = makeConfig({ enginePath: stubEngine(CRASHING) });
    const engine = new DictationEngine(() => config);
    const failure = engine.ensureRunning();
    await expect(failure).rejects.toBeInstanceOf(DictationError);
    await expect(failure).rejects.toMatchObject({ code: "engine_exited" });
    await expect(failure).rejects.toThrow(/boom: model exploded/);
  });

  test("runs a full session against the engine", async () => {
    const config = makeConfig({ enginePath: stubEngine() });
    const engine = new DictationEngine(() => config);
    try {
      const started = await engine.startSession();
      expect(started.sessionId).toBe("a".repeat(32));

      const session = await engine.getSession(started.sessionId);
      expect(session.finals[0].text).toBe("hello there");
      expect(session.finals[0].actions[0]).toEqual({ kind: "text", value: "hello there" });

      expect((await engine.stopSession(started.sessionId)).state).toBe("closed");
      expect((await engine.stopSession(started.sessionId, true)).finals).toHaveLength(0);

      const status = await engine.status();
      expect(status.modelLoaded).toBe(true);
      expect(status.timing.startMs).not.toBeNull();
    } finally {
      await engine.close();
    }
  });

  test("stops the child instead of leaking it", async () => {
    const config = makeConfig({ enginePath: stubEngine() });
    const engine = new DictationEngine(() => config);
    try {
      await engine.ensureRunning();
      expect((await engine.status()).pid).not.toBeNull();
      await engine.close();
      expect((await engine.status()).pid).toBeNull();
    } finally {
      await engine.close();
    }
  });
});
