import { test, describe, expect, spyOn, afterEach } from "bun:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  planChunks,
  perBlockBudget,
  clampSafetyMargin,
  DEFAULT_SAFETY_MARGIN,
  extractPriorTurns,
  resolveSummarizerContextLimit,
  buildUpcomingUserMessage,
  UPCOMING_USER_MESSAGE_LABEL,
} from "./summary-blocks";

const turn = (content: string) => ({ role: "user" as const, content });

describe("resolveSummarizerContextLimit strict resolution", () => {
  const originalFetch = globalThis.fetch;
  let errorSpy: ReturnType<typeof spyOn> | undefined;
  let dir = "";
  let lines: string[] = [];

  // A models.dev-shaped catalog using the CURRENT inference URLs, so the test
  // also exercises the flavor-tolerant URL matcher end to end.
  const catalog = {
    "opencode-go": {
      api: "https://opencode.ai/inference/go/openai/v1",
      models: {
        "deepseek-v4.1-flash": { cost: { input: 0.15, output: 0.6 }, limit: { context: 1_000_000 } },
      },
    },
  };

  const GO_PROVIDER = {
    displayName: "OpenCode Go",
    baseUrl: "https://opencode.ai/zen/go/v1",
    models: [{ displayName: "deepseek-v4.1-flash", modelName: "deepseek-v4.1-flash" }],
  };

  async function setup(providers: unknown[]): Promise<string> {
    dir = await mkdtemp(join(tmpdir(), "vsh-summary-blocks-strict-"));
    const sourceUrl = `https://models.dev/api.test-${Date.now()}-${Math.random()}`;
    await writeFile(
      join(dir, "config.json"),
      JSON.stringify({ pricing: { enabled: true, sourceUrl, cacheTtlMinutes: 60 }, providers }),
    );
    globalThis.fetch = (async () => ({ ok: true, json: async () => catalog })) as unknown as typeof fetch;
    return dir;
  }

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    errorSpy?.mockRestore();
    errorSpy = undefined;
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = "";
  });

  function captureLogs(): void {
    lines = [];
    errorSpy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
  }

  test("resolves the configured provider/model exactly (Go flash)", async () => {
    const d = await setup([GO_PROVIDER]);
    captureLogs();
    expect(await resolveSummarizerContextLimit({ modelRef: "OpenCode Go/deepseek-v4.1-flash", dataDir: d }))
      .toBe(1_000_000);
    expect(lines.join("\n")).not.toContain("mismatch");
  });

  test("unknown provider blocks instead of using another provider", async () => {
    const d = await setup([GO_PROVIDER]);
    captureLogs();
    expect(await resolveSummarizerContextLimit({ modelRef: "Ghost/deepseek-v4.1-flash", dataDir: d })).toBeNull();
    expect(lines.join("\n")).toContain("provider not configured");
  });

  test("disabled provider blocks instead of using another provider", async () => {
    const d = await setup([{ ...GO_PROVIDER, enabled: false }]);
    captureLogs();
    expect(await resolveSummarizerContextLimit({ modelRef: "OpenCode Go/deepseek-v4.1-flash", dataDir: d })).toBeNull();
    expect(lines.join("\n")).toContain("provider is disabled");
  });

  test("unknown model blocks instead of using another model", async () => {
    const d = await setup([GO_PROVIDER]);
    captureLogs();
    expect(await resolveSummarizerContextLimit({ modelRef: "OpenCode Go/ghost-model", dataDir: d })).toBeNull();
    expect(lines.join("\n")).toContain("model not configured");
  });

  test("disabled model blocks instead of substituting an enabled sibling", async () => {
    const providers = [{
      ...GO_PROVIDER,
      models: [
        { displayName: "deepseek-v4.1-flash", modelName: "deepseek-v4.1-flash", enabled: false },
        { displayName: "glm-5.3", modelName: "glm-5.3", enabled: true },
      ],
    }];
    const d = await setup(providers);
    captureLogs();
    expect(await resolveSummarizerContextLimit({ modelRef: "OpenCode Go/deepseek-v4.1-flash", dataDir: d })).toBeNull();
    expect(lines.join("\n")).toContain("model is disabled");
  });

  test("uses the user-configured fallback model when the primary does not resolve", async () => {
    const d = await setup([GO_PROVIDER]);
    captureLogs();
    expect(await resolveSummarizerContextLimit({
      modelRef: "Ghost/nope",
      fallbackModelRef: "OpenCode Go/deepseek-v4.1-flash",
      dataDir: d,
    })).toBe(1_000_000);
    expect(lines.join("\n")).toContain("trying configured summarization fallback model");
  });
});

describe("clampSafetyMargin", () => {
  test("uses default for non-number / NaN", () => {
    expect(clampSafetyMargin(null)).toBe(DEFAULT_SAFETY_MARGIN);
    expect(clampSafetyMargin("0.5")).toBe(DEFAULT_SAFETY_MARGIN);
    expect(clampSafetyMargin(NaN)).toBe(DEFAULT_SAFETY_MARGIN);
  });
  test("clamps out-of-range", () => {
    expect(clampSafetyMargin(-1)).toBe(0);
    expect(clampSafetyMargin(5)).toBe(0.9);
  });
  test("keeps valid", () => {
    expect(clampSafetyMargin(0.2)).toBe(0.2);
  });
});

describe("perBlockBudget", () => {
  test("applies margin to max context", () => {
    expect(perBlockBudget(500_000, 0.2)).toBe(400_000);
  });
  test("never below 1", () => {
    expect(perBlockBudget(1, 0.9)).toBe(1);
  });
});

describe("planChunks", () => {
  test("returns [] for no turns", () => {
    expect(planChunks({ turns: [], prioritySummary: null, prompt: "p", budget: 1000 })).toEqual([]);
  });

  test("single block when whole range fits", () => {
    const turns = [turn("one"), turn("two")];
    const chunks = planChunks({ turns, prioritySummary: null, prompt: "", budget: 1000 });
    expect(chunks.length).toBe(1);
    expect(chunks[0]).toMatchObject({ startIndex: 0, endIndex: 1 });
  });

  test("splits into multiple blocks when range exceeds budget", () => {
    // Each turn is ~19 tokens; budget 50 → ~2 turns/block and >1 block.
    const turns = Array.from({ length: 10 }, (_, i) => turn(`message ${i} ` + "word ".repeat(15)));
    const chunks = planChunks({ turns, prioritySummary: null, prompt: "p", budget: 50 });
    expect(chunks.length).toBeGreaterThan(1);
    // Blocks partition the full range, in order, oldest-first.
    let cursor = 0;
    for (const c of chunks) {
      expect(c.startIndex).toBe(cursor);
      expect(c.endIndex).toBeGreaterThanOrEqual(c.startIndex);
      cursor = c.endIndex + 1;
    }
    expect(cursor).toBe(turns.length);
    // Final block reaches the last turn.
    expect(chunks[chunks.length - 1].endIndex).toBe(turns.length - 1);
  });

  test("each block fits under budget (estimatedTokens <= budget)", () => {
    const turns = Array.from({ length: 20 }, (_, i) => turn(`turn ${i} ${"x".repeat(90)}`));
    const chunks = planChunks({ turns, prioritySummary: "prev summary", prompt: "Summarize:", budget: 500 });
    for (const c of chunks) {
      expect(c.estimatedTokens).toBeLessThanOrEqual(500);
    }
  });

  test("prior summary + prompt are included as fixed overhead in every block", () => {
    const turns = Array.from({ length: 8 }, (_, i) => turn(`turn ${i}`));
    const noPrior = planChunks({ turns, prioritySummary: null, prompt: "p", budget: 200 });
    const withPrior = planChunks({ turns, prioritySummary: "SOMEWHAT LONG PRIOR SUMMARY TEXT", prompt: "p", budget: 200 });
    // Prior summary reduces capacity → at least as many blocks.
    expect(withPrior.length).toBeGreaterThanOrEqual(noPrior.length);
  });

  test("throws when a single turn exceeds the block payload budget (no silent split)", () => {
    const giant = "z".repeat(50_000); // ~12.5k tokens, far over a small budget
    expect(() => planChunks({ turns: [turn(giant)], prioritySummary: null, prompt: "", budget: 500 })).toThrow();
  });

  test("throws when fixed overhead alone exceeds budget", () => {
    expect(() =>
      planChunks({
        turns: [turn("short")],
        prioritySummary: "x".repeat(10_000),
        prompt: "y".repeat(10_000),
        budget: 50,
      }),
    ).toThrow();
  });

  test("upcomingUserMessage counts toward the per-block budget (fixed overhead)", () => {
    const turns = Array.from({ length: 12 }, (_, i) => turn(`turn ${i}`));
    const noUpcoming = planChunks({ turns, prioritySummary: null, prompt: "p", budget: 300 });
    const withUpcoming = planChunks({
      turns, prioritySummary: null, prompt: "p", budget: 300,
      upcomingUserMessage: buildUpcomingUserMessage("y".repeat(400)),
    });
    expect(withUpcoming.length).toBeGreaterThanOrEqual(noUpcoming.length);
  });

  test("throws when the upcoming message alone exhausts the budget", () => {
    expect(() =>
      planChunks({
        turns: [turn("short")],
        prioritySummary: null,
        prompt: "p",
        budget: 50,
        upcomingUserMessage: buildUpcomingUserMessage("z".repeat(10_000)),
      }),
    ).toThrow();
  });

  test("priorTurns count toward the per-block budget (fixed overhead)", () => {
    const mk = (content: string) => ({ role: "user" as const, content });
    const turns = Array.from({ length: 12 }, (_, i) => mk(`turn ${i}`));
    // Without prior turns, X tokens fit per block; with a large prior turn the
    // same budget yields the same or more blocks (overhead reduces capacity).
    const noPrior = planChunks({ turns, prioritySummary: null, prompt: "p", budget: 300 });
    const withPrior = planChunks({
      turns, prioritySummary: null, prompt: "p", budget: 300,
      priorTurns: [mk("x".repeat(400))],
    });
    expect(withPrior.length).toBeGreaterThanOrEqual(noPrior.length);
  });
});

describe("buildUpcomingUserMessage", () => {
  test("labels the message so it is not read as history, and keeps the text verbatim", () => {
    const msg = buildUpcomingUserMessage("now switch to the parser bug");
    expect(msg.role).toBe("user");
    expect(msg.content.startsWith(UPCOMING_USER_MESSAGE_LABEL)).toBe(true);
    expect(msg.content.endsWith("now switch to the parser bug")).toBe(true);
    expect(msg.content).toContain("not part of the history to summarize");
  });
});

describe("extractPriorTurns", () => {
  const msg = (turnId: number, role: "user" | "assistant", content: string) =>
    ({ turnId, role, content, isSummary: false });

  test("returns empty when n<=0 or priorEndTurn is null", () => {
    const chat = [msg(1, "user", "a")];
    expect(extractPriorTurns(chat, null, 2)).toEqual({ turns: [], groups: [] });
    expect(extractPriorTurns(chat, 10, 0)).toEqual({ turns: [], groups: [] });
  });

  test("extracts the last N turns before the summary boundary", () => {
    const chat = [
      msg(1, "user", "one"), msg(1, "assistant", "reply1"),
      msg(2, "user", "two"), msg(2, "assistant", "reply2"),
      msg(3, "user", "three"),
    ];
    const { turns, groups } = extractPriorTurns(chat, 2, 2);
    expect(turns.map((t) => t.content)).toEqual(["one", "reply1", "two", "reply2"]);
    expect(groups).toEqual([
      { userContent: "one", assistantContents: ["reply1"] },
      { userContent: "two", assistantContents: ["reply2"] },
    ]);
  });

  test("skips summary messages and empty content", () => {
    const chat = [
      { turnId: 1, role: "system" as const, content: "SUMMARY", isSummary: true },
      msg(1, "user", ""),
      msg(1, "assistant", "real"),
    ];
    const { turns } = extractPriorTurns(chat, 1, 2);
    expect(turns.map((t) => t.content)).toEqual(["real"]);
  });
});
