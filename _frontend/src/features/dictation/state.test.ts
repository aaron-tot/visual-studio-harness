import { describe, expect, test } from "bun:test";
import type { DictationSession } from "@shared/types";
import {
  ENGINE_COLD,
  IDLE_TITLE,
  LISTENING_QUIET,
  LISTENING_SPEECH,
  describeSession,
  plural,
} from "./state";

function session(overrides: Partial<DictationSession> = {}): DictationSession {
  return {
    sessionId: "a".repeat(32),
    state: "listening",
    detail: "listening",
    pending: 0,
    speech: false,
    startedAt: 0,
    error: "",
    finals: [],
    ...overrides,
  };
}

describe("describeSession", () => {
  test("idle when there is no session", () => {
    expect(describeSession(null)).toEqual({ ui: "off", strip: null, title: IDLE_TITLE });
  });

  test("loading model is starting, with the engine's own words", () => {
    const view = describeSession(
      session({ state: "starting", detail: "loading parakeet:model on cuda…" }),
    );
    expect(view.ui).toBe("starting");
    expect(view.strip).toBe("loading parakeet:model on cuda…");
    expect(view.title).toBe("loading parakeet:model on cuda…");
  });

  test("starting without a detail still never claims to listen", () => {
    const view = describeSession(session({ state: "starting", detail: "" }));
    expect(view.ui).toBe("starting");
    expect(view.strip).toBe(ENGINE_COLD);
  });

  test("listening while quiet", () => {
    const view = describeSession(session({ speech: false }));
    expect(view.ui).toBe("listening");
    expect(view.strip).toBe(LISTENING_QUIET);
  });

  test("hearing you while speech is detected", () => {
    const view = describeSession(session({ speech: true }));
    expect(view.strip).toBe(LISTENING_SPEECH);
  });

  test("draining counts the utterances still decoding", () => {
    const view = describeSession(session({ state: "draining", pending: 2 }));
    expect(view.ui).toBe("decoding");
    expect(view.strip).toBe("transcribing 2 utterances…");
  });

  test("failed carries the reason", () => {
    const view = describeSession(session({ state: "failed", error: "engine exited" }));
    expect(view.ui).toBe("error");
    expect(view.strip).toBe("engine exited");
    expect(view.title).toContain("click to retry");
  });

  test("closed is idle", () => {
    expect(describeSession(session({ state: "closed" })).ui).toBe("off");
  });
});

describe("plural", () => {
  test("wording by count", () => {
    expect(plural(0)).toBe("transcribing…");
    expect(plural(1)).toBe("transcribing 1 utterance…");
    expect(plural(3)).toBe("transcribing 3 utterances…");
  });
});
