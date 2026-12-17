import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSummarizer } from "./summarizer";

/**
 * Summarization/compaction requests must identify the conversation the same way
 * chat turns do. OpenCode Go/Zen reject requests without a recognized session
 * header (`400 MissingSessionID`), which broke every auto-compaction run while
 * normal chat (which sends X-Session-Id) worked fine.
 */

const PROVIDER_NAME = "Capture";
const MODEL_NAME = "cap";

async function withCaptureServer(
  run: (baseUrl: string, getHeaders: () => Record<string, string>) => Promise<unknown>,
): Promise<Record<string, string>> {
  let captured: Record<string, string> = {};
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      if (req.method !== "POST" || new URL(req.url).pathname !== "/v1/chat/completions") {
        return new Response("not found", { status: 404 });
      }
      captured = Object.fromEntries(req.headers.entries());
      const encoder = new TextEncoder();
      const sse = new ReadableStream({
        async start(controller) {
          const send = (obj: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
          send({ choices: [{ index: 0, delta: { role: "assistant", content: "summary text" }, finish_reason: null }] });
          send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        },
      });
      return new Response(sse, {
        headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
      });
    },
  });
  try {
    await run(`http://127.0.0.1:${server.port}/v1`, () => captured);
  } finally {
    server.stop(true);
  }
  return captured;
}

/** Writes a minimal config.json pointing one provider at the capture server. */
async function makeDataDir(baseUrl: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vsh-summarizer-headers-"));
  await writeFile(
    join(dir, "config.json"),
    JSON.stringify(
      {
        providers: [
          {
            displayName: PROVIDER_NAME,
            baseUrl,
            models: [{ displayName: MODEL_NAME, modelName: MODEL_NAME }],
          },
        ],
      },
      null,
      2,
    ),
  );
  return dir;
}

const messages = [{ role: "user" as const, content: "summarize this" }];

describe("runSummarizer identity headers on the wire", () => {
  test("sends session + identity headers when sessionId is provided", async () => {
    let dir = "";
    try {
      const headers = await withCaptureServer(async (baseUrl) => {
        dir = await makeDataDir(baseUrl);
        return runSummarizer(dir, {
          modelRef: `${PROVIDER_NAME}/${MODEL_NAME}`,
          messages,
          sessionId: "sum-session-1",
        });
      });

      expect(headers["x-session-id"]).toBe("sum-session-1");
      expect(headers["x-session-affinity"]).toBe("sum-session-1");
      // OpenCode Go/Zen route on this name; x-session-affinity alone is rejected.
      expect(headers["x-opencode-session"]).toBe("sum-session-1");
      expect(headers["x-title"]).toBe("Visual Studio Harness");
      expect(headers["http-referer"]).toBe("https://github.com/aaron-tot/visual-studio-harness");
      expect(headers["user-agent"]).toMatch(/^visual-studio-harness\//);
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  test("no session headers when sessionId is absent (no invented session)", async () => {
    let dir = "";
    try {
      const headers = await withCaptureServer(async (baseUrl) => {
        dir = await makeDataDir(baseUrl);
        return runSummarizer(dir, {
          modelRef: `${PROVIDER_NAME}/${MODEL_NAME}`,
          messages,
        });
      });

      expect(headers["x-session-id"]).toBeUndefined();
      expect(headers["x-session-affinity"]).toBeUndefined();
      expect(headers["x-opencode-session"]).toBeUndefined();
      expect(headers["x-title"]).toBe("Visual Studio Harness");
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  test("provider.headers still wins over identity defaults", async () => {
    let dir = "";
    try {
      const headers = await withCaptureServer(async (baseUrl) => {
        dir = await mkdtemp(join(tmpdir(), "vsh-summarizer-headers-"));
        await writeFile(
          join(dir, "config.json"),
          JSON.stringify({
            providers: [
              {
                displayName: PROVIDER_NAME,
                baseUrl,
                headers: { "HTTP-Referer": "https://example.com/custom" },
                models: [{ displayName: MODEL_NAME, modelName: MODEL_NAME }],
              },
            ],
          }),
        );
        return runSummarizer(dir, {
          modelRef: `${PROVIDER_NAME}/${MODEL_NAME}`,
          messages,
          sessionId: "sum-session-2",
        });
      });

      expect(headers["http-referer"]).toBe("https://example.com/custom");
      expect(headers["x-opencode-session"]).toBe("sum-session-2");
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("runSummarizer model ref resolution", () => {
  test("throws when the configured provider is missing (no silent substitution)", async () => {
    let dir = "";
    try {
      dir = await makeDataDir("http://127.0.0.1:1/v1");
      await expect(
        runSummarizer(dir, {
          modelRef: "Ghost/whatever",
          messages,
          sessionId: "s",
        }),
      ).rejects.toThrow(/Ghost/);
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  test("throws when the configured model is missing (no silent substitution)", async () => {
    let dir = "";
    try {
      dir = await makeDataDir("http://127.0.0.1:1/v1");
      await expect(
        runSummarizer(dir, {
          modelRef: `${PROVIDER_NAME}/ghost-model`,
          messages,
          sessionId: "s",
        }),
      ).rejects.toThrow(/ghost-model/);
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });
});
