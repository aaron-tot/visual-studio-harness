import type { DictationSession } from "@shared/types";

/**
 * What the composer should say about a dictation session.
 *
 * One mapping, used by the strip and the button title, derived from the session
 * snapshot the engine returned — never from a guess made at click time. While
 * the model loads the session is `starting` and says so; only a `listening`
 * snapshot claims to be listening.
 */

export type DictationUi = "off" | "starting" | "listening" | "decoding" | "error";

export interface SessionView {
  ui: DictationUi;
  /** One-line status for the strip above the composer, null when idle. */
  strip: string | null;
  /** Tooltip / aria-label for the mic button. */
  title: string;
}

export const IDLE_TITLE = "dictate";
export const LISTENING_QUIET = "listening — speak, or click the mic to stop";
export const LISTENING_SPEECH = "hearing you…";
export const ENGINE_COLD = "starting the engine…";

export function describeSession(session: DictationSession | null): SessionView {
  if (!session) return { ui: "off", strip: null, title: IDLE_TITLE };

  switch (session.state) {
    case "starting": {
      const text = session.detail || ENGINE_COLD;
      return { ui: "starting", strip: text, title: text };
    }
    case "listening": {
      const text = session.speech ? LISTENING_SPEECH : LISTENING_QUIET;
      return { ui: "listening", strip: text, title: text };
    }
    case "draining": {
      const text = plural(session.pending);
      return { ui: "decoding", strip: text, title: text };
    }
    case "failed": {
      const text = session.error || session.detail || "dictation failed";
      return { ui: "error", strip: text, title: `${text} — click to retry` };
    }
    default:
      return { ui: "off", strip: null, title: IDLE_TITLE };
  }
}

export function plural(pending: number): string {
  if (pending <= 0) return "transcribing…";
  return `transcribing ${pending} utterance${pending === 1 ? "" : "s"}…`;
}

export interface DictationController {
  state: DictationUi;
  enabled: boolean;
  pending: number;
  speech: boolean;
  detail: string;
  error: string;
  /** Strip copy for the current state (null when idle). */
  strip: string | null;
  /** Button tooltip for the current state. */
  title: string;
  toggle: () => void;
  stop: () => void;
}
