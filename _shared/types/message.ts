import type { ToolCallStatus } from "./tools";

/** Stable error category for display routing (shared backend + frontend). */
export type ErrorCategory =
  | "config"       // Invalid provider/model/config
  | "auth"         // API key / auth failure
  | "network"      // Connection / DNS / timeout
  | "streaming"    // LLM streaming failure
  | "server"       // Backend / provider 5xx
  | "abort"        // User-cancelled
  | "unknown";

/**
 * One failed stream attempt (a retryable error event). `status` describes the
 * OUTCOME OF THE RETRY THAT FOLLOWED this failure:
 * - "pending"   — a retry is queued/in-flight right now
 * - "succeeded" — the following attempt completed the turn
 * - "failed"    — the following attempt failed too, or no retry was left
 * - "aborted"   — the user stopped during the retry wait
 */
export interface RetryEntry {
  /** 1-based index of the failed attempt. */
  attempt: number;
  maxAttempts: number;
  /** Friendly error message shown to the user. */
  message: string;
  /** Raw provider/SDK error text (toggle in UI). */
  raw?: string;
  isCustom?: boolean;
  category?: ErrorCategory;
  /** Retryable classification label (e.g. "connection reset", "429"). */
  errorLabel: string;
  errorCode: number | null;
  /** ISO timestamp of when this failure occurred. */
  errorTime: string;
  /** Wait before the retry that followed (0 = not retried). */
  delayMs: number;
  wasRetried: boolean;
  rateLimited?: boolean;
  status: "pending" | "succeeded" | "failed" | "aborted";
}

export type MessagePartType =
  | { type: "text"; content: string; _seq?: number }
  | { type: "tool"; toolCallId: string; toolName: string; status: ToolCallStatus; args: unknown; result?: unknown; error?: string; parentToolCallId?: string; taskId?: string; stepIndex?: number; _seq?: number }
  | { type: "reasoning"; content: string; _seq?: number; /** Runtime-only live TPS badge (never persisted); set while the thinking phase streams. */ liveTps?: number }
  | { type: "snapshot"; hash: string; _seq?: number }
  | { type: "agent"; name: string; _seq?: number }
  | { type: "step-finish"; cost?: number; tokens?: number; _seq?: number }
  | { type: "file"; filename: string; _seq?: number }
  | { type: "retry"; attempt: number; error?: string; _seq?: number }
  | { type: "subtask"; label: string; _seq?: number }
  | { type: "patch"; files: string[]; hash: string; _seq?: number }
  | { type: "question"; questions: string[]; _seq?: number }
  | {
      type: "error";
      message: string;
      raw?: string;
      isCustom?: boolean;
      category?: ErrorCategory;
      /** When the error occurred (ISO). */
      timestamp?: string;
      /** Ordered retry log for this turn's failures (persisted with the part). */
      retries?: RetryEntry[];
      /** Provider name for display (e.g., "Nvidia", "OpenAI", "Anthropic"). */
      providerName?: string;
      /** Model name for display/context on the errored part. */
      modelName?: string;
      _seq?: number;
    };

export interface Message {
  id?: number;
  role: "user" | "assistant" | "system";
  content: string;
  parts?: MessagePartType[];
  timestamp: string;
  agentName?: string;
  providerName?: string;
  modelName?: string;
  durationMs?: number;
  contextTokens?: { used: number; max: number };
  /** True for summary-turn messages (summarization prompt user + result assistant). */
  isSummary?: boolean;
  /**
   * True for the user message of an auto-continue turn (a nudge prompt injected
   * by the auto-continue loop). The turn is a real part of model context; the
   * chat hides its bubble when `autoContinueHideFromChat` is enabled.
   */
  isAutoContinue?: boolean;
  /** For summaries: the covered range's last turn (also the circle anchor / turnId). */
  summaryEndTurn?: number;
  /** For summaries: the covered range's first turn. */
  summaryStartTurn?: number;
  /**
   * Turn identifier for display/context anchoring.
   * - Normal turns: equals the DB turn_number.
   * - Summary turns: set to the summary's END turn (the circle anchor), NOT its
   *   DB turn_number. Kept separate so the UI can anchor the summary between
   *   covered turns while the backend still looks up rows by real turn_number.
   */
  turnId?: number;
  /**
   * The row's REAL DB turn_number. Always set for summary turns so that
   * inspection ({ }), tool-cache lookups etc. resolve to the summary's own DB
   * row instead of misreading turnId (the end-turn anchor) as a turn_number.
   */
  turnNumber?: number;
  success?: boolean;
  status?: string;
  errorDetail?: { message: string; raw?: string; isCustom?: boolean };
  /** For summary markers: the child sub-session that ran the generation (openable). */
  childSessionId?: string;
}

export interface TurnDebugInfo {
  url: string;
  providerName: string;
  model: string;
  temperature?: number;
  thinkingEffort?: string;
  maxSteps?: number;
  requestBody: Record<string, unknown>;
}

export interface TurnData {
  systemMessage: string;
  messages: Message[];
  success?: boolean;
  debugInfo?: TurnDebugInfo;
}

export type TurnsFile = Record<string, TurnData>;
