/**
 * Chunk planning for context-window-aware summarization.
 *
 * Given the pending un-summarized turns and a per-block token budget derived
 * from the SUMMARIZER's own max context (not the main model's), decide the
 * minimal set of oldest-first blocks such that each block's assembled
 * summarizer input (prompt + always-chained prior summary + covered turns)
 * fits within the budget, and the final block reaches the last turn.
 *
 * Pure and deterministic so both the auto-compaction path and the manual
 * /summarize-range path share identical chunking.
 */
import { countTokens, estimateMessagesTokens } from "./tokenizer";
import { getModelPricing } from "../pricing/models-dev";
import { loadConfig } from "../../storage/config";
import type { ProviderConfig, ModelConfig } from "../../../../_shared/types/config";
import { splitModelRef } from "./summarizer";
import { compactionLog } from "../chat/compaction-log";

/** Default fraction of the summarizer context reserved as headroom. */
export const DEFAULT_SAFETY_MARGIN = 0.2;

/** Clamp a safety margin to [0, 0.9]. Non-finite/NaN falls back to the default. */
export function clampSafetyMargin(m: unknown): number {
  if (typeof m !== "number" || !Number.isFinite(m)) return DEFAULT_SAFETY_MARGIN;
  return Math.min(0.9, Math.max(0, m));
}

/** Per-block token budget for a summarizer window, honoring the margin. */
export function perBlockBudget(maxContext: number, margin: number): number {
  const m = clampSafetyMargin(margin);
  return Math.max(1, Math.floor(maxContext * (1 - m)));
}

/** A turn to be summarized (user/assistant text). */
export interface SummarizerTurn {
  role: "user" | "assistant";
  content: string;
}

/**
 * Label prepended to the user message that triggered an auto-compaction. That
 * message is NOT part of the history being summarized (its turn does not exist
 * yet), so the summarizer must not fold it into the summary — it only signals
 * the human's current direction.
 */
export const UPCOMING_USER_MESSAGE_LABEL =
  "Upcoming user message (sent AFTER the turns above — not part of the history to summarize; " +
  "use it to judge which details above the human still needs and what to keep):";

/** Build the labelled summarizer-only turn for the triggering user message. */
export function buildUpcomingUserMessage(content: string): SummarizerTurn {
  return { role: "user", content: `${UPCOMING_USER_MESSAGE_LABEL}\n${content}` };
}

/** A conversation message from the chat projection (turnId + role/content). */
export interface ChatProjectionMessage {
  turnId: number | null;
  isSummary?: boolean;
  role: string;
  content: string;
}

/**
 * Extract the N raw conversation turns immediately preceding a summary range
 * (turns [priorEndTurn - N + 1 .. priorEndTurn]) from the chat projection, for
 * prepending into the summarizer input. Returns empty when N<=0 or priorEndTurn
 * is null. Read-only — never re-summarizes or alters range boundaries.
 */
export function extractPriorTurns(
  chatMessages: ChatProjectionMessage[],
  priorEndTurn: number | null,
  n: number,
): { turns: SummarizerTurn[]; groups: { userContent: string; assistantContents: string[] }[] } {
  if (n <= 0 || priorEndTurn == null) return { turns: [], groups: [] };
  const min = priorEndTurn - n + 1;
  const turns: SummarizerTurn[] = [];
  const groups: { userContent: string; assistantContents: string[] }[] = [];
  let cur: { userContent: string; assistantContents: string[] } | null = null;
  for (const m of chatMessages) {
    if (m.isSummary) continue;
    const tn = m.turnId;
    if (tn == null || tn < min || tn > priorEndTurn) continue;
    if (m.role !== "user" && m.role !== "assistant") continue;
    const content = m.content ?? "";
    if (!content) continue;
    turns.push({ role: m.role as "user" | "assistant", content });
    if (m.role === "user") {
      if (cur) groups.push(cur);
      cur = { userContent: content, assistantContents: [] };
    } else if (m.role === "assistant") {
      if (!cur) cur = { userContent: "", assistantContents: [] };
      cur.assistantContents.push(content);
    }
  }
  if (cur) groups.push(cur);
  return { turns, groups };
}

/** A planned block = closed [startIndex..endIndex] into the original turn list. */
export interface BlockBoundary {
  startIndex: number;
  endIndex: number;
  /** Estimated input tokens for this block (fixed overhead + covered turns). */
  estimatedTokens: number;
}

/**
 * Plan chunks over `turns` for a summarizer with `budget` input tokens.
 *
 * `priorSummary` + `prompt` are the fixed per-block overhead (chained, always —
 * the summarizeIncludePriorSummary toggle does not govern inter-block continuity,
 * per R6). If the entire range fits in one block, a single boundary is returned
 * (unchanged single-summary behavior). Each turn is atomic: a single turn whose
 * token estimate alone exceeds `budget` cannot be split and must fail loudly per
 * R10.
 */
export function planChunks(options: {
  turns: SummarizerTurn[];
  prioritySummary: string | null;
  prompt: string;
  budget: number;
  /** Raw turns preceding the range, also sent to every block (fixed overhead). */
  priorTurns?: SummarizerTurn[];
  /** Upcoming (not-yet-answered) user message, sent to every block (fixed overhead). */
  upcomingUserMessage?: SummarizerTurn;
}): BlockBoundary[] {
  const { turns, prioritySummary, prompt, budget } = options;
  if (turns.length === 0) return [];
  if (budget <= 0) throw new Error("summary planner: non-positive budget");

  const fixedOverhead = estimateMessagesTokens(
    [
      ...(options.priorTurns ?? []),
      ...(prioritySummary ? [{ role: "user" as const, content: `Previous summary:\n${prioritySummary}` }] : []),
      ...(options.upcomingUserMessage ? [options.upcomingUserMessage] : []),
    ],
  ) + countTokens(prompt);

  // Robust per-turn costs, computed once up front.
  const turnCosts = turns.map((t) => countTokens(t.content));

  // A single turn larger than the available payload can never fit — fail loudly
  // rather than dropping content (no silent fallback).
  const payloadBudget = budget - fixedOverhead;
  if (payloadBudget <= 0) {
    throw new Error(
      `summary planner: fixed overhead (in-prompt + prior summary) exceeds budget (${budget}); cannot fit any turns`,
    );
  }
  if (turnCosts.some((c) => c > payloadBudget)) {
    throw new Error(
      "summary planner: a single turn exceeds the summarizer budget and cannot be split within a turn",
    );
  }

  const chunks: BlockBoundary[] = [];
  let start = 0;
  while (start < turns.length) {
    let used = 0;
    let end = start;
    for (; end < turns.length; end++) {
      if (used + turnCosts[end]! > payloadBudget) break;
      used += turnCosts[end]!;
    }
    // `end` is the first index NOT included. If we advanced zero turns it means
    // the head turn itself overflowed, which the guard above already excludes.
    if (end === start) {
      end = start + 1;
      used = turnCosts[start]!;
    }
    chunks.push({
      startIndex: start,
      endIndex: end - 1,
      estimatedTokens: fixedOverhead + used,
    });
    start = end;
  }
  // Ensure the final block reaches the last turn even if a tail byte overflowed
  // the nominal budget (defensive; greedy loop already guarantees coverage).
  const last = chunks[chunks.length - 1]!;
  if (last.endIndex < turns.length - 1) {
    last.endIndex = turns.length - 1;
  }
  return chunks;
}

/**
 * Resolve the summarizer model's max input context from the models.dev catalog
 * (PricingSnapshot.limitContext). Returns `null` when the model has no
 * resolvable limit (R1/R10) — callers must fail loudly, never guess a window.
 */
export async function resolveSummarizerContextLimit(options: {
  modelRef: string;
  fallbackModelRef?: string | null;
  dataDir: string;
}): Promise<number | null> {
  const config = await loadConfig(options.dataDir);
  const providers = config.providers ?? [];

  // Strict: a stored ref names exactly ONE provider/model. Substituting the
  // first enabled provider/model on a name mismatch would summarize with a model
  // the user never selected — resolve null and log the failing half instead.
  // Mirrors runSummarizer.resolveRef (summarizer.ts): one contract for both.
  const tryRef = async (ref: string): Promise<number | null> => {
    const parsed = splitModelRef(ref);
    if (!parsed) {
      compactionLog("context-limit: invalid ref", { ref });
      return null;
    }
    const provider: ProviderConfig | undefined = providers.find(
      (p: ProviderConfig) => p.displayName === parsed.providerName,
    );
    if (!provider) {
      compactionLog("context-limit: provider not configured", {
        ref, configured: providers.map((p) => p.displayName),
      });
      return null;
    }
    if (provider.enabled === false) {
      compactionLog("context-limit: provider is disabled", {
        ref, provider: provider.displayName,
      });
      return null;
    }
    const model: ModelConfig | undefined = provider.models.find(
      (m: ModelConfig) => m.displayName === parsed.modelName,
    );
    if (!model) {
      compactionLog("context-limit: model not configured", {
        ref, provider: provider.displayName, modelCount: provider.models.length,
      });
      return null;
    }
    if (model.enabled === false) {
      compactionLog("context-limit: model is disabled", {
        ref, model: model.displayName,
      });
      return null;
    }
    try {
      const snap = await getModelPricing(provider, model.modelName, config, options.dataDir);
      if (!snap?.found) {
        compactionLog("context-limit: model not in pricing catalog", {
          ref, provider: provider.displayName, baseUrl: provider.baseUrl,
          pricingProviderId: snap?.providerId ?? "", reason: snap?.error ?? "no snapshot",
        });
        return null;
      }
      if (!(typeof snap.limitContext === "number" && snap.limitContext > 0)) {
        compactionLog("context-limit: catalog entry has no context window", {
          ref, provider: provider.displayName, modelId: model.modelName,
        });
        return null;
      }
      return snap.limitContext;
    } catch (err) {
      compactionLog("context-limit: pricing lookup threw", {
        ref, error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  };

  const primary = await tryRef(options.modelRef);
  if (primary != null) return primary;
  if (options.fallbackModelRef) {
    compactionLog("context-limit: trying configured summarization fallback model", {
      modelRef: options.modelRef, fallbackModelRef: options.fallbackModelRef,
    });
    return tryRef(options.fallbackModelRef);
  }
  compactionLog("context-limit: UNRESOLVED — auto-compaction will be blocked", {
    modelRef: options.modelRef,
  });
  return null;
}
