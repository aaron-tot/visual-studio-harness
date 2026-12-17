import { eq, and, desc, inArray, sum, count, sql } from "drizzle-orm";
import { getDb, getDbForDataDir } from "../../db/client";
import { turns, turnContext, steps, stepParts, promptSnapshots, toolsSnapshots, sessions, summaryRanges } from "../../db/schema";
import type { ModelMessage as CoreMessage } from "ai";
import type { Message, MessagePartType } from "../../../../_shared/types";
import type { TurnSummary, StepSummary, TurnDetail, SessionUsage, TurnStatus, StepPart, TurnRawCapture, TurnStepRawDetail } from "../../../../_shared/types/trace";
import { listContextTurnIds } from "./db-trace";
import { buildModelMessages } from "./message-builder";
import { replayPartsToMessages } from "./replay-parts";
import { buildSummarizationMessages } from "../sessions/summarizer";

function dbFor(dataDir?: string) {
  return dataDir ? getDbForDataDir(dataDir) : getDb();
}

// ── Narrow column projections (NEVER drag raw_request_json / raw_response_json) ──
// tune shapes what projectSessionChat (WS chat history) paints — nothing else.
export const turnChatCols = {
  id: turns.id,
  turnNumber: turns.turnNumber,
  kind: turns.kind,
  origin: turns.origin,
  status: turns.status,
  success: turns.success,
  userContent: turns.userContent,
  userTimestamp: turns.userTimestamp,
  agentName: turns.agentName,
  modelName: turns.modelName,
  providerName: turns.providerName,
  durationMs: turns.durationMs,
  completedAt: turns.completedAt,
  startedAt: turns.startedAt,
  errorMessage: turns.errorMessage,
  errorRaw: turns.errorRaw,
  errorIsCustom: turns.errorIsCustom,
  configSnapshotJson: turns.configSnapshotJson,
};

/** Previews + token chips (listTurnSummaries). */
const turnSummaryCols = {
  id: turns.id,
  turnNumber: turns.turnNumber,
  status: turns.status,
  userContent: turns.userContent,
  modelName: turns.modelName,
  providerName: turns.providerName,
  durationMs: turns.durationMs,
  inputTokens: turns.inputTokens,
  outputTokens: turns.outputTokens,
  totalTokens: turns.totalTokens,
  stepCount: turns.stepCount,
  success: turns.success,
};

/** TurnDetail (inspector, not Raw). */
const turnDetailCols = {
  id: turns.id,
  turnNumber: turns.turnNumber,
  status: turns.status,
  userContent: turns.userContent,
  userTimestamp: turns.userTimestamp,
  agentName: turns.agentName,
  modelName: turns.modelName,
  providerName: turns.providerName,
  durationMs: turns.durationMs,
  inputTokens: turns.inputTokens,
  outputTokens: turns.outputTokens,
  totalTokens: turns.totalTokens,
  stepCount: turns.stepCount,
  success: turns.success,
  systemPromptSnapshotId: turns.systemPromptSnapshotId,
  toolsSnapshotId: turns.toolsSnapshotId,
  errorMessage: turns.errorMessage,
};

/** Step usage/timing/model only — never raw_request_json / raw_response_json. */
const stepDetailCols = {
  id: steps.id,
  stepIndex: steps.stepIndex,
  status: steps.status,
  finishReason: steps.finishReason,
  rawFinishReason: steps.rawFinishReason,
  inputTokens: steps.inputTokens,
  outputTokens: steps.outputTokens,
  totalTokens: steps.totalTokens,
  reasoningTokens: steps.reasoningTokens,
  cacheReadTokens: steps.cacheReadTokens,
  cacheWriteTokens: steps.cacheWriteTokens,
  noCacheInputTokens: steps.noCacheInputTokens,
  stepTimeMs: steps.stepTimeMs,
  responseTimeMs: steps.responseTimeMs,
  timeToFirstOutputMs: steps.timeToFirstOutputMs,
  effectiveOutputTps: steps.effectiveOutputTps,
  outputTps: steps.outputTps,
  inputTps: steps.inputTps,
  modelId: steps.modelId,
  responseModelId: steps.responseModelId,
  providerName: steps.providerName,
  responseId: steps.responseId,
};

/**
 * Reads generation metadata (initiatedAt, initiator, requested range) from a
 * summary turn's configSnapshotJson. The range fallback matters while a
 * summary is STREAMING — the summary_ranges row is only written on success,
 * so the placeholder's timeline anchor comes from the snapshot. Returns null
 * for legacy rows / unparseable snapshots.
 */
function parseSummaryMeta(configSnapshotJson: string | null): {
  initiatedAt?: string;
  initiator?: string;
  range?: { startTurn: number; endTurn: number };
  childSessionId?: string;
} | null {
  if (!configSnapshotJson) return null;
  try {
    const meta = JSON.parse(configSnapshotJson) as {
      initiatedAt?: unknown;
      initiator?: unknown;
      range?: { startTurn?: unknown; endTurn?: unknown };
      childSessionId?: unknown;
    };
    if (!meta || typeof meta !== "object") return null;
    if (meta.initiatedAt == null && meta.initiator == null && meta.range == null && meta.childSessionId == null) return null;
    const range =
      meta.range && typeof meta.range.startTurn === "number" && typeof meta.range.endTurn === "number"
        ? { startTurn: meta.range.startTurn, endTurn: meta.range.endTurn }
        : undefined;
    return {
      initiatedAt: typeof meta.initiatedAt === "string" ? meta.initiatedAt : undefined,
      initiator: typeof meta.initiator === "string" ? meta.initiator : undefined,
      range,
      childSessionId: typeof meta.childSessionId === "string" ? meta.childSessionId : undefined,
    };
  } catch {
    return null;
  }
}

// ── Chat projection: turns → Message[] ───────────────────────────────

/** Row shape selected by `turnChatCols` — reused by the paginated projection. */
export type TurnChatRow = Pick<typeof turns.$inferSelect, keyof typeof turnChatCols>;

export function projectSessionChat(sessionId: string, dataDir?: string): Message[] {
  const db = dbFor(dataDir);
  const turnRows = db
    .select(turnChatCols)
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(turns.turnNumber)
    .all() as TurnChatRow[];

  return projectTurnRows(turnRows, sessionId, dataDir);
}

/**
 * Project an arbitrary, ascending-by-turn set of turn rows into chat Messages.
 * Shared by the full-session projection and the paginated window projection so
 * both stay byte-identical for a given turn set.
 */
export function projectTurnRows(
  turnRows: TurnChatRow[],
  sessionId: string,
  dataDir?: string
): Message[] {
  if (turnRows.length === 0) return [];
  const db = dbFor(dataDir);

  // Single batch fetch: all stepParts for all turns in one query
  const turnIds = turnRows.map((t) => t.id);
  const allParts = db
    .select()
    .from(stepParts)
    .where(inArray(stepParts.turnId, turnIds))
    .orderBy(stepParts.seq)
    .all();

  const partsByTurnId = new Map<number, typeof allParts>();
  for (const p of allParts) {
    const list = partsByTurnId.get(p.turnId);
    if (list) {
      list.push(p);
    } else {
      partsByTurnId.set(p.turnId, [p]);
    }
  }

  // Summary turns sit in the timeline at the circle position: immediately AFTER
  // the last covered real turn (block.endTurn) and BEFORE the next live turn.
  // Sort key is endTurn + 0.5 so they never sort as "last turn" via turnNumber.
  const rangeBySummaryTurn = new Map<number, { endTurn: number; startTurn: number }>();
  const ranges = db
    .select({ summaryTurnId: summaryRanges.summaryTurnId, endTurn: summaryRanges.endTurn, startTurn: summaryRanges.startTurn })
    .from(summaryRanges)
    .where(eq(summaryRanges.sessionId, sessionId))
    .all();
  for (const r of ranges) rangeBySummaryTurn.set(r.summaryTurnId, r);

  type OrderEntry = {
    pos: number;
    isSummary: number;
    id: number;
    /** Display/context turn marker — for summaries this is endTurn (circle), not DB turnNumber */
    turnId: number;
    endTurn?: number;
    startTurn?: number;
  };
  const order: OrderEntry[] = [];
  for (const t of turnRows) {
    if ((t.kind ?? "turn") === "summary") {
      const rng = rangeBySummaryTurn.get(t.id);
      const meta = parseSummaryMeta(t.configSnapshotJson);
      // While a summary is streaming there is NO summary_ranges row yet (it is
      // written on success), so anchor to the snapshot's requested range —
      // the placeholder must sit at the summary position, not the timeline end.
      const endTurn = rng?.endTurn ?? meta?.range?.endTurn ?? t.turnNumber;
      const startTurn = rng?.startTurn ?? meta?.range?.startTurn ?? endTurn;
      // Half-step after last covered turn ⇒ between covered range and live turns.
      order.push({
        pos: endTurn + 0.5,
        isSummary: 1,
        id: t.id,
        turnId: endTurn,
        endTurn,
        startTurn,
      });
    } else {
      order.push({ pos: t.turnNumber, isSummary: 0, id: t.id, turnId: t.turnNumber });
    }
  }
  order.sort((a, b) => a.pos - b.pos || a.isSummary - b.isSummary || a.id - b.id);

  const out: Message[] = [];
  for (const o of order) {
    const t = turnRows.find((x) => x.id === o.id);
    if (!t) continue;

    const parts = partsByTurnId.get(t.id) ?? [];

    const textParts = parts.filter((p) => p.type === "text");
    const text = textParts
      .map((p) => {
        try {
          const d = JSON.parse(p.data);
          return typeof d.content === "string" ? d.content : "";
        } catch {
          return "";
        }
      })
      .join("");

    const msgParts: MessagePartType[] = parts.map((p) => {
      try {
        const d = JSON.parse(p.data);
        return {
          ...d,
          type: p.type as MessagePartType["type"],
          status: p.status as any,
          _seq: p.seq,
          messageId: t.id * 2 + 1,
          // Column fields win — data blob historically dropped toolName on tool_end
          ...(p.toolCallId != null ? { toolCallId: p.toolCallId } : {}),
          ...(p.toolName != null ? { toolName: p.toolName } : {}),
          ...(p.parentToolCallId != null ? { parentToolCallId: p.parentToolCallId } : {}),
        };
      } catch {
        return {
          type: p.type as MessagePartType["type"],
          content: p.data,
          _seq: p.seq,
          ...(p.toolCallId != null ? { toolCallId: p.toolCallId } : {}),
          ...(p.toolName != null ? { toolName: p.toolName } : {}),
          ...(p.parentToolCallId != null ? { parentToolCallId: p.parentToolCallId } : {}),
        };
      }
    });

    // Summary turns: emit a system marker (generation placeholder) followed by
    // the full turn pair (user + assistant) once complete. While the summary
    // is streaming (or after a failure) the marker is the ONLY message — it
    // occupies the summary position so the UI shows progress / failure in
    // place. The user message contains the summarization prompt; the assistant
    // contains the summary.
    // NOTE on identifiers: turnId = the END turn (circle anchor) for display/context
    // anchoring between covered turns; turnNumber = the summary's REAL DB turn_number,
    // used by inspection ({ }) and any DB row lookups. The two intentionally differ.
    if (o.isSummary) {
      const summaryMeta = parseSummaryMeta(t.configSnapshotJson);
      const markerContent = summaryMeta?.initiatedAt
        ? `SUMMARY BEING GENERATED AT ${summaryMeta.initiatedAt}: initiated by [${summaryMeta.initiator ?? "manual"}]`
        : "Summary generated";

      // System marker (id negative to stay unique vs user id*2 / assistant id*2+1)
      out.push({
        id: -t.id,
        role: "system",
        content: markerContent,
        timestamp: t.userTimestamp,
        turnId: o.turnId,
        turnNumber: t.turnNumber,
        agentName: t.agentName ?? undefined,
        isSummary: true,
        summaryEndTurn: o.endTurn,
        summaryStartTurn: o.startTurn,
        status: t.status,
        success: t.success ?? undefined,
        childSessionId: summaryMeta?.childSessionId,
      });

      // Streaming/failed placeholders have no user/assistant pair yet.
      if ((t.status ?? "turn") !== "success") continue;

      // User message (the summarization prompt)
      out.push({
        id: t.id * 2,
        role: "user",
        content: t.userContent,
        timestamp: t.userTimestamp,
        turnId: o.turnId,
        turnNumber: t.turnNumber,
        agentName: t.agentName ?? undefined,
        isSummary: true,
        summaryEndTurn: o.endTurn,
        summaryStartTurn: o.startTurn,
      });

      // Assistant message (the summary result) with full metadata
      out.push({
        id: t.id * 2 + 1,
        role: "assistant",
        content: text || "(empty summary)",
        parts: msgParts.length > 0 ? msgParts : undefined,
        timestamp: t.completedAt ?? t.startedAt,
        turnId: o.turnId,
        turnNumber: t.turnNumber,
        success: t.success ?? undefined,
        status: t.status,
        modelName: t.modelName ?? undefined,
        providerName: t.providerName ?? undefined,
        durationMs: t.durationMs ?? undefined,
        agentName: t.agentName ?? undefined,
        isSummary: true,
        summaryEndTurn: o.endTurn,
        summaryStartTurn: o.startTurn,
      });
      continue;
    }

    out.push({
      id: t.id * 2,
      role: "user",
      content: t.userContent,
      timestamp: t.userTimestamp,
      turnId: o.turnId,
      ...(t.origin === "auto_continue" ? { isAutoContinue: true } : {}),
      agentName: t.agentName ?? undefined,
    });

    out.push({
      id: t.id * 2 + 1,
      role: "assistant",
      content: text || (parts.some((p) => p.type === "tool") ? "(tool-only turn)" : ""),
      parts: msgParts,
      timestamp: t.completedAt ?? t.startedAt,
      turnId: o.turnId,
      success: t.success ?? undefined,
      status: t.status,
      modelName: t.modelName ?? undefined,
      providerName: t.providerName ?? undefined,
      durationMs: t.durationMs ?? undefined,
      agentName: t.agentName ?? undefined,
      errorDetail: t.errorMessage
        ? { message: t.errorMessage, raw: t.errorRaw ?? undefined, isCustom: t.errorIsCustom ?? undefined }
        : undefined,
    });
  }
  return out;
}

export function projectStreamingContent(sessionId: string, dataDir?: string): string {
  const db = dbFor(dataDir);
  const openTurn = db
    .select({ id: turns.id })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "streaming")))
    .get();
  if (!openTurn) return "";
  const textParts = db
    .select({ data: stepParts.data })
    .from(stepParts)
    .where(and(eq(stepParts.turnId, openTurn.id), eq(stepParts.type, "text")))
    .orderBy(stepParts.seq)
    .all();
  return textParts
    .map((p) => {
      try {
        const d = JSON.parse(p.data);
        return typeof d.content === "string" ? d.content : "";
      } catch {
        return "";
      }
    })
    .join("");
}

// ── Model history from context refs ───────────────────────────────────

export function resolveContextTurnIds(
  sessionId: string,
  dataDir?: string,
  opts?: { includeFailedTurns?: boolean; firstTurnNumber?: number | null },
): number[] {
  const db = dbFor(dataDir);
  const includeFailed = opts?.includeFailedTurns ?? true;

  // Query completed turns directly from turns table (no turnContext dependency).
  // Summary turns are ordinary context turns at their numeric position: if the
  // turn is in range it is included, in order, exactly like a normal turn.
  const whereClause = includeFailed
    ? eq(turns.sessionId, sessionId)
    : and(eq(turns.sessionId, sessionId), eq(turns.success, true));

  const rows = db
    .select({ id: turns.id, turnNumber: turns.turnNumber })
    .from(turns)
    .where(whereClause)
    .orderBy(turns.turnNumber)
    .all();

  let results = rows.map((r) => r.id);

  // Apply firstTurnNumber filter (null = all turns, current behavior)
  const firstTn = opts?.firstTurnNumber;
  if (firstTn != null && firstTn > 0) {
    const firstId = rows.find((r) => r.turnNumber >= firstTn)?.id;
    if (firstId != null) {
      const idx = results.indexOf(firstId);
      if (idx > 0) {
        results = results.slice(idx);
      }
    }
  }

  return results;
}

// ── Turn summary/detail projections ───────────────────────────────────

export function listTurnSummaries(sessionId: string, dataDir?: string): TurnSummary[] {
  const db = dbFor(dataDir);
  const rows = db
    .select(turnSummaryCols)
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(turns.turnNumber)
    .all();

  // Batch all context refs for these turns in one query (no N+1); ordering by
  // position keeps each turn's list ordered when grouped in JS.
  const turnIds = rows.map((t) => t.id);
  const ctxRows = turnIds.length > 0
    ? db
        .select({
          turnId: turnContext.turnId,
          turnNumber: turns.turnNumber,
          position: turnContext.position,
        })
        .from(turnContext)
        .innerJoin(turns, eq(turns.id, turnContext.contextTurnId))
        .where(inArray(turnContext.turnId, turnIds))
        .orderBy(turnContext.position)
        .all()
    : [];
  const ctxByTurn = new Map<number, number[]>();
  for (const c of ctxRows) {
    const arr = ctxByTurn.get(c.turnId) ?? [];
    arr.push(c.turnNumber);
    ctxByTurn.set(c.turnId, arr);
  }

  return rows.map((t) => ({
    turnNumber: t.turnNumber,
    status: t.status as TurnStatus,
    userContentPreview: t.userContent?.slice(0, 100),
    modelName: t.modelName ?? undefined,
    providerName: t.providerName ?? undefined,
    durationMs: t.durationMs ?? undefined,
    inputTokens: t.inputTokens ?? undefined,
    outputTokens: t.outputTokens ?? undefined,
    totalTokens: t.totalTokens ?? undefined,
    stepCount: t.stepCount ?? undefined,
    success: t.success ?? undefined,
    contextTurnNumbers: ctxByTurn.get(t.id) ?? [],
  }));
}

export function getTurnDetail(
  sessionId: string,
  turnNumber: number,
  dataDir?: string,
): TurnDetail | null {
  const db = dbFor(dataDir);
  const t = db
    .select(turnDetailCols)
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.turnNumber, turnNumber)))
    .get();
  if (!t) return null;

  const ctxRows = db
    .select({ turnNumber: turns.turnNumber })
    .from(turnContext)
    .innerJoin(turns, eq(turns.id, turnContext.contextTurnId))
    .where(eq(turnContext.turnId, t.id))
    .orderBy(turnContext.position)
    .all();

  const stepRows = db
    .select(stepDetailCols)
    .from(steps)
    .where(eq(steps.turnId, t.id))
    .orderBy(steps.stepIndex)
    .all();

  const stepPartRows = db
    .select()
    .from(stepParts)
    .where(eq(stepParts.turnId, t.id))
    .orderBy(stepParts.seq)
    .all();

  let systemPrompt: string | undefined;
  if (t.systemPromptSnapshotId) {
    const sp = db
      .select({ content: promptSnapshots.content })
      .from(promptSnapshots)
      .where(eq(promptSnapshots.id, t.systemPromptSnapshotId))
      .get();
    if (sp) systemPrompt = sp.content;
  }

  let toolsList: TurnDetail["tools"];
  if (t.toolsSnapshotId) {
    const ts = db
      .select({ toolsJson: toolsSnapshots.toolsJson })
      .from(toolsSnapshots)
      .where(eq(toolsSnapshots.id, t.toolsSnapshotId))
      .get();
    if (ts?.toolsJson) {
      try {
        const parsed = JSON.parse(ts.toolsJson);
        // Transform from OpenAI function calling format to simple format
        // OpenAI format: [{ type: "function", function: { name, description, parameters } }]
        // Simple format: [{ name, description, parameters }]
        toolsList = Array.isArray(parsed)
          ? parsed.map((t: any) => ({
              name: t.name ?? t.function?.name ?? "",
              description: t.description ?? t.function?.description ?? "",
              parameters: t.parameters ?? t.function?.parameters ?? {},
            }))
          : [];
      } catch {}
    }
  }

  return {
    turnNumber: t.turnNumber,
    status: t.status as TurnStatus,
    userContent: t.userContent,
    userTimestamp: t.userTimestamp,
    agentName: t.agentName ?? undefined,
    systemPrompt,
    tools: toolsList,
    modelName: t.modelName ?? undefined,
    providerName: t.providerName ?? undefined,
    durationMs: t.durationMs ?? undefined,
    inputTokens: t.inputTokens ?? undefined,
    outputTokens: t.outputTokens ?? undefined,
    totalTokens: t.totalTokens ?? undefined,
    stepCount: t.stepCount ?? undefined,
    success: t.success ?? undefined,
    contextTurnNumbers: ctxRows.map((r) => r.turnNumber),
    steps: stepRows.map((s) => ({
      id: s.id,
      stepIndex: s.stepIndex,
      status: s.status,
      finishReason: s.finishReason ?? undefined,
      rawFinishReason: s.rawFinishReason ?? undefined,
      inputTokens: s.inputTokens ?? undefined,
      outputTokens: s.outputTokens ?? undefined,
      totalTokens: s.totalTokens ?? undefined,
      reasoningTokens: s.reasoningTokens ?? undefined,
      cacheReadTokens: s.cacheReadTokens ?? undefined,
      cacheWriteTokens: s.cacheWriteTokens ?? undefined,
      noCacheInputTokens: s.noCacheInputTokens ?? undefined,
      stepTimeMs: s.stepTimeMs ?? undefined,
      responseTimeMs: s.responseTimeMs ?? undefined,
      timeToFirstOutputMs: s.timeToFirstOutputMs ?? undefined,
      effectiveOutputTps: s.effectiveOutputTps ?? undefined,
      outputTps: s.outputTps ?? undefined,
      inputTps: s.inputTps ?? undefined,
      modelId: s.modelId ?? undefined,
      responseModelId: s.responseModelId ?? undefined,
      providerName: s.providerName ?? undefined,
      responseId: s.responseId ?? undefined,
    })),
    stepParts: stepPartRows.map((p) => {
      let data: Record<string, unknown> | undefined;
      if (p.data) {
        try {
          data = JSON.parse(p.data);
        } catch {
          data = undefined;
        }
      }
      return {
        id: p.id,
        stepId: p.stepId,
        type: p.type as StepPart["type"],
        seq: p.seq,
        toolCallId: p.toolCallId ?? undefined,
        toolName: p.toolName ?? undefined,
        parentToolCallId: p.parentToolCallId ?? undefined,
        data,
        status: p.status ?? undefined,
      } satisfies StepPart;
    }),
    errorMessage: t.errorMessage ?? undefined,
  };
}

export function getSessionUsage(sessionId: string, dataDir?: string): SessionUsage {
  const db = dbFor(dataDir);

  // Always derive reasoning from successful turns (not on session cache columns)
  const turnAgg = db
    .select({
      inputTokens: sum(turns.inputTokens),
      outputTokens: sum(turns.outputTokens),
      totalTokens: sum(turns.totalTokens),
      reasoningTokens: sum(turns.reasoningTokens),
      turnCount: sql`COUNT(*)`.as("turnCount"),
    })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.success, true)))
    .get();

  const stepCount = db
    .select({ count: count() })
    .from(steps)
    .where(eq(steps.sessionId, sessionId))
    .get();

  const s = db
    .select({
      cachedInputTokens: sessions.cachedInputTokens,
      cachedOutputTokens: sessions.cachedOutputTokens,
      cachedTotalTokens: sessions.cachedTotalTokens,
      cachedTurnCount: sessions.cachedTurnCount,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .get();

  // Prefer session cache for hot path totals when present; always use live reasoning SUM
  if (s && s.cachedInputTokens != null) {
    return {
      inputTokens: s.cachedInputTokens ?? 0,
      outputTokens: s.cachedOutputTokens ?? 0,
      totalTokens: s.cachedTotalTokens ?? 0,
      reasoningTokens: Number(turnAgg?.reasoningTokens ?? 0),
      turnCount: s.cachedTurnCount ?? 0,
      stepCount: Number(stepCount?.count ?? 0),
    };
  }

  return {
    inputTokens: Number(turnAgg?.inputTokens ?? 0),
    outputTokens: Number(turnAgg?.outputTokens ?? 0),
    totalTokens: Number(turnAgg?.totalTokens ?? 0),
    reasoningTokens: Number(turnAgg?.reasoningTokens ?? 0),
    turnCount: Number(turnAgg?.turnCount ?? 0),
    stepCount: Number(stepCount?.count ?? 0),
  };
}

export function getTurnRawCapture(
  turnId: number,
  dataDir?: string,
): { rawRequest: unknown; rawResponse: unknown } | null {
  const db = dbFor(dataDir);
  const t = db
    .select({ rawRequestJson: turns.rawRequestJson, rawResponseJson: turns.rawResponseJson })
    .from(turns)
    .where(eq(turns.id, turnId))
    .get();
  if (!t || (!t.rawRequestJson && !t.rawResponseJson)) return null;
  return {
    rawRequest: t.rawRequestJson ? JSON.parse(t.rawRequestJson) : null,
    rawResponse: t.rawResponseJson ? JSON.parse(t.rawResponseJson) : null,
  };
}

export function getTurnRawCaptureByNumber(
  sessionId: string,
  turnNumber: number,
  dataDir?: string,
): { rawRequest: unknown; rawResponse: unknown } | null {
  const db = dbFor(dataDir);
  const t = db
    .select({ rawRequestJson: turns.rawRequestJson, rawResponseJson: turns.rawResponseJson })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.turnNumber, turnNumber)))
    .get();
  if (!t || (!t.rawRequestJson && !t.rawResponseJson)) return null;
  return {
    rawRequest: t.rawRequestJson ? JSON.parse(t.rawRequestJson) : null,
    rawResponse: t.rawResponseJson ? JSON.parse(t.rawResponseJson) : null,
  };
}

// ── Step-level projections ─────────────────────────────────────────────

export function getStepWithParts(
  sessionId: string,
  turnNumber: number,
  stepIndex: number,
  dataDir?: string,
): TurnDetail["steps"][number] & { parts: unknown[] } | null {
  const db = dbFor(dataDir);
  const t = db
    .select({ id: turns.id })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.turnNumber, turnNumber)))
    .get();
  if (!t) return null;

  const s = db
    .select()
    .from(steps)
    .where(and(eq(steps.turnId, t.id), eq(steps.stepIndex, stepIndex)))
    .get();
  if (!s) return null;

  const parts = db
    .select()
    .from(stepParts)
    .where(eq(stepParts.stepId, s.id))
    .orderBy(stepParts.seq)
    .all();

  const parseJson = (raw: string | null): unknown | undefined => {
    if (!raw) return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  };

  return {
    id: s.id,
    stepIndex: s.stepIndex,
    rawRequest: parseJson(s.rawRequestJson),
    rawResponse: parseJson(s.rawResponseJson),
    status: s.status,
    finishReason: s.finishReason ?? undefined,
    rawFinishReason: s.rawFinishReason ?? undefined,
    inputTokens: s.inputTokens ?? undefined,
    outputTokens: s.outputTokens ?? undefined,
    totalTokens: s.totalTokens ?? undefined,
    reasoningTokens: s.reasoningTokens ?? undefined,
    cacheReadTokens: s.cacheReadTokens ?? undefined,
    cacheWriteTokens: s.cacheWriteTokens ?? undefined,
    noCacheInputTokens: s.noCacheInputTokens ?? undefined,
    stepTimeMs: s.stepTimeMs ?? undefined,
    responseTimeMs: s.responseTimeMs ?? undefined,
    timeToFirstOutputMs: s.timeToFirstOutputMs ?? undefined,
    effectiveOutputTps: s.effectiveOutputTps ?? undefined,
    outputTps: s.outputTps ?? undefined,
    inputTps: s.inputTps ?? undefined,
    modelId: s.modelId ?? undefined,
    responseModelId: s.responseModelId ?? undefined,
    providerName: s.providerName ?? undefined,
    responseId: s.responseId ?? undefined,
    parts: parts.map((p) => {
      try {
        return {
          ...JSON.parse(p.data),
          type: p.type,
          status: p.status,
          _seq: p.seq,
          toolCallId: p.toolCallId ?? undefined,
          toolName: p.toolName ?? undefined,
          parentToolCallId: p.parentToolCallId ?? undefined,
        };
      }
      catch { return { type: p.type, content: p.data, _seq: p.seq }; }
    }),
  } as TurnDetail["steps"][number] & { parts: unknown[] };
}

export function maxStepPartSeq(turnId: number, dataDir?: string): number {
  const db = dbFor(dataDir);
  const row = db
    .select({ maxSeq: stepParts.seq })
    .from(stepParts)
    .where(eq(stepParts.turnId, turnId))
    .orderBy(desc(stepParts.seq))
    .limit(1)
    .get();
  return row?.maxSeq ?? 0;
}

interface ReplayOptions {
  includeText: boolean;
  includeTools: boolean;
  includeReasoning: boolean;
  includePatch: boolean;
  includeOther: boolean;
}

/** Step-faithful replay (shared with message-builder) — never collapses multi-step tool rounds. */
function replayStepPartsToMessages(
  parts: Array<{
    type: string;
    data: string;
    status: string | null;
    toolCallId: string | null;
    toolName: string | null;
  }>,
  opts: ReplayOptions,
): CoreMessage[] {
  return replayPartsToMessages(parts, {
    includeTextParts: opts.includeText,
    includeTools: opts.includeTools,
    includeReasoningParts: opts.includeReasoning,
    includePatchParts: opts.includePatch,
    includeOtherParts: opts.includeOther,
  });
}

/**
 * Reconstructs per-step raw inspection data for a turn.
 * Replays stepParts up to each step boundary with that step's prompt snapshot as instructions.
 * Returns turn-level raw + per-step detail array.
 */
export async function getTurnStepRawCapture(
  sessionId: string,
  turnNumber: number,
  dataDir?: string,
): Promise<TurnRawCapture | null> {
  const db = dbFor(dataDir);
  const t = db
    .select()
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.turnNumber, turnNumber)))
    .get();
  if (!t) return null;
  const isSummaryTurn = (t.kind ?? "turn") === "summary";

  // Turn-level raw fallback
  let turnRawRequest: unknown = null;
  let turnRawResponse: unknown = null;
  if (t.rawRequestJson) { try { turnRawRequest = JSON.parse(t.rawRequestJson); } catch {} }
  if (t.rawResponseJson) { try { turnRawResponse = JSON.parse(t.rawResponseJson); } catch {} }

  // Turn-level system prompt fallback
  let turnSystemPrompt: string | undefined;
  if (t.systemPromptSnapshotId) {
    const sp = db
      .select({ content: promptSnapshots.content })
      .from(promptSnapshots)
      .where(eq(promptSnapshots.id, t.systemPromptSnapshotId))
      .get();
    if (sp) turnSystemPrompt = sp.content;
  }

  // Steps for this turn
  const stepRows = db
    .select()
    .from(steps)
    .where(eq(steps.turnId, t.id))
    .orderBy(steps.stepIndex)
    .all();

  // Load step prompt snapshots + step parts
  const stepIds = stepRows.map(s => s.id);
  const stepPartsRows = stepIds.length
    ? db
        .select()
        .from(stepParts)
        .where(and(eq(stepParts.turnId, t.id), inArray(stepParts.stepId, stepIds)))
        .orderBy(stepParts.seq)
        .all()
    : [];

  const partsByStepId = new Map<number, typeof stepPartsRows>();
  for (const p of stepPartsRows) {
    const list = partsByStepId.get(p.stepId);
    if (list) list.push(p); else partsByStepId.set(p.stepId, [p]);
  }

  const snapIds = [...new Set(stepRows.map(s => s.promptSnapshotId).filter((v): v is number => v != null))];
  const snapMap = new Map<number, string>();
  if (snapIds.length) {
    const snaps = db
      .select({ id: promptSnapshots.id, content: promptSnapshots.content })
      .from(promptSnapshots)
      .where(inArray(promptSnapshots.id, snapIds))
      .all();
    for (const s of snaps) snapMap.set(s.id, s.content);
  }

  // Config snapshot for reconstruction flags
  interface ConfigSnap {
    includeFailedTurnsInHistory: boolean;
    includeToolCallsInHistory: boolean;
    includeReasoningInHistory: boolean;
    includePatchesInHistory: boolean;
    includeOtherPartsInHistory: boolean;
    firstTurnNumber?: number | null;
  }
  let configSnap: ConfigSnap | undefined;
  if (t.configSnapshotJson) { try { configSnap = JSON.parse(t.configSnapshotJson); } catch {} }

  // Base SDK messages: context turns + current user
  const ctxIds = listContextTurnIds(t.id, dataDir);
  let baseMessages: CoreMessage[] = [];
  let systemBlock = turnSystemPrompt ?? "";
  if (isSummaryTurn) {
    // Summary turns: reconstruct the ACTUAL summarizer input — the covered turns
    // (and prior chain summary), NOT the normal-chat context. Re-running
    // buildModelMessages here would apply live-summary logic against the current
    // range state (prepending "[Summary of turns X-Y]" and dropping the covered
    // turns), misrepresenting what was actually sent to the provider.
    const range = db
      .select()
      .from(summaryRanges)
      .where(eq(summaryRanges.summaryTurnId, t.id))
      .get();

    const chatMessages = projectSessionChat(sessionId, dataDir) as Message[];
    const rangeTurns: { role: "user" | "assistant"; content: string }[] = [];
    if (range) {
      for (const m of chatMessages) {
        if (m.isSummary) continue;
        const tn = m.turnId;
        if (tn == null || tn < range.startTurn || tn > range.endTurn) continue;
        if (m.role !== "user" && m.role !== "assistant") continue;
        if (!m.content) continue;
        rangeTurns.push({ role: m.role as "user" | "assistant", content: m.content });
      }

      // Prior chain summary (if any) — text lives in the prior range's step_parts.
      let priorSummary: string | null = null;
      if (range.prevRangeId != null) {
        const prior = db
          .select()
          .from(summaryRanges)
          .where(eq(summaryRanges.id, range.prevRangeId))
          .get();
        if (prior) {
          const part = db
            .select({ data: stepParts.data })
            .from(stepParts)
            .where(and(eq(stepParts.turnId, prior.summaryTurnId), eq(stepParts.type, "text")))
            .orderBy(stepParts.seq)
            .limit(1)
            .get();
          if (part?.data) {
            try {
              const parsed = JSON.parse(part.data);
              if (typeof parsed.content === "string") priorSummary = parsed.content;
            } catch { /* ignore */ }
          }
        }
      }
      baseMessages = buildSummarizationMessages(priorSummary, rangeTurns);
    } else {
      baseMessages = [{ role: "user", content: t.userContent }];
    }
  } else if (configSnap) {
    const built = await buildModelMessages(sessionId, systemBlock, {
      contextTurnIds: ctxIds,
      includeIncompleteTurns: configSnap.includeFailedTurnsInHistory,
      includeTextParts: true,
      includeTools: configSnap.includeToolCallsInHistory ?? true,
      includeReasoningParts: configSnap.includeReasoningInHistory ?? false,
      includePatchParts: configSnap.includePatchesInHistory ?? false,
      includeOtherParts: configSnap.includeOtherPartsInHistory ?? false,
      // maxTurns removed: slider auto mode computes firstTurnNumber as primary filter
      currentTurnNumber: turnNumber,
      firstTurnNumber: configSnap.firstTurnNumber,
      currentUserMessage: t.userContent,
    }, dataDir);
    baseMessages = built.messages;
    systemBlock = built.systemBlock;
  } else {
    baseMessages = [{ role: "user", content: t.userContent }];
  }

  // Strip leading system message — instructions goes in `instructions` param, not messages array
  const systemMsg = baseMessages[0]?.role === "system" ? baseMessages[0].content : undefined;
  const sdkBase = systemMsg ? baseMessages.slice(1) : baseMessages;

  // Replay: accumulate per-step assistant + tool messages
  const stepsOut: TurnStepRawDetail[] = [];
  const accumulated: CoreMessage[] = [];
  for (const s of stepRows) {
    const stepSystemPrompt = s.promptSnapshotId != null
      ? (snapMap.get(s.promptSnapshotId) ?? turnSystemPrompt)
      : turnSystemPrompt;
    // instructions is the base system only (what the wire actually sent); the
    // volatile block is replayed as additional_system_info message pairs below.
    // stepSystemPrompt (base + latest injection) is kept as a display snapshot.
    const instructions = systemMsg ?? "";
    const messages: CoreMessage[] = [
      ...sdkBase,
      ...accumulated,
    ];
    const sdkRequest: Record<string, unknown> = {
      model: t.modelName ?? "unknown",
      ...(instructions ? { instructions } : {}),
      messages,
      temperature: t.temperature ?? undefined,
      maxSteps: t.maxSteps ?? undefined,
    };
    // Verbatim per-step raw (fallback to turn-level)
    let providerRequest: Record<string, unknown> | null = null;
    let response: Record<string, unknown> | null = null;
    if (s.rawRequestJson) { try { providerRequest = JSON.parse(s.rawRequestJson); } catch {} }
    if (s.rawResponseJson) { try { response = JSON.parse(s.rawResponseJson); } catch {} }
    const hasPerStepRaw = !!(s.rawRequestJson || s.rawResponseJson);
    if (!providerRequest) providerRequest = turnRawRequest as Record<string, unknown> | null;
    if (!response) response = turnRawResponse as Record<string, unknown> | null;

    stepsOut.push({
      stepIndex: s.stepIndex,
      status: s.status,
      finishReason: s.finishReason ?? undefined,
      modelId: s.modelId ?? undefined,
      providerName: s.providerName ?? undefined,
      promptSnapshotId: s.promptSnapshotId ?? undefined,
      systemPrompt: stepSystemPrompt,
      sdkRequest,
      providerRequest,
      response,
      hasPerStepRaw,
    });

    // Accumulate this step's parts for next step
    const parts = partsByStepId.get(s.id) ?? [];
    accumulated.push(...replayStepPartsToMessages(parts, {
      includeText: true,
      includeTools: configSnap?.includeToolCallsInHistory ?? true,
      includeReasoning: configSnap?.includeReasoningInHistory ?? false,
      includePatch: configSnap?.includePatchesInHistory ?? false,
      includeOther: configSnap?.includeOtherPartsInHistory ?? false,
    }));
  }

  return { rawRequest: turnRawRequest, rawResponse: turnRawResponse, steps: stepsOut };
}
