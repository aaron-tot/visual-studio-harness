import { eq, and, or, desc, isNull, max, sum, count, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { getDb, getDbForDataDir } from "../../db/client";
import type { TurnOrigin } from "../../../../_shared/types";
import {
  sessions,
  turns,
  turnContext,
  steps,
  stepParts,
  promptSnapshots,
  toolsSnapshots,
} from "../../db/schema";
import type { TraceTurn, TraceStep, TraceStepPart } from "../../../../_shared/types/trace";
import type { RetryEntry } from "../../../../_shared/types";

function dbFor(dataDir?: string) {
  return dataDir ? getDbForDataDir(dataDir) : getDb();
}

// ── Turn helpers ─────────────────────────────────────────────────────

export function getNextTurnNumber(sessionId: string, dataDir?: string): number {
  const db = dbFor(dataDir);
  const row = db
    .select({ m: max(turns.turnNumber) })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .get();
  const current = row?.m;
  return (typeof current === "number" ? current : 0) + 1;
}

export function createTurn(
  sessionId: string,
  turnNumber: number,
  userContent: string,
  userTimestamp: string,
  opts?: {
    agentName?: string;
    modelName?: string;
    providerName?: string;
    maxSteps?: number;
    temperature?: number;
    thinkingEffort?: string;
    origin?: TurnOrigin;
  },
  dataDir?: string,
): number {
  const db = dbFor(dataDir);
  const result = db
    .insert(turns)
    .values({
      sessionId,
      turnNumber,
      userContent,
      userTimestamp,
      status: "streaming",
      startedAt: new Date().toISOString(),
      agentName: opts?.agentName ?? null,
      modelName: opts?.modelName ?? null,
      providerName: opts?.providerName ?? null,
      maxSteps: opts?.maxSteps ?? null,
      temperature: opts?.temperature ?? null,
      thinkingEffort: opts?.thinkingEffort ?? null,
      origin: opts?.origin ?? "user",
    })
    .returning({ id: turns.id })
    .get();
  return result.id;
}

export function insertTurnContext(
  turnId: number,
  contextTurnIds: number[],
  dataDir?: string,
): void {
  const db = dbFor(dataDir);
  if (contextTurnIds.length === 0) return;

  const values = contextTurnIds.map((ctxId, i) => ({
    turnId,
    contextTurnId: ctxId,
    position: i,
  }));
  db.insert(turnContext).values(values).run();
}

export function listContextTurnIds(turnId: number, dataDir?: string): number[] {
  const db = dbFor(dataDir);
  const rows = db
    .select({ contextTurnId: turnContext.contextTurnId })
    .from(turnContext)
    .where(eq(turnContext.turnId, turnId))
    .orderBy(turnContext.position)
    .all();
  return rows.map((r) => r.contextTurnId);
}

// ── Snapshot helpers ─────────────────────────────────────────────────

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf-8").digest("hex");
}

export function ensurePromptSnapshot(content: string, dataDir?: string): number {
  const db = dbFor(dataDir);
  const hash = sha256(content);
  const existing = db
    .select({ id: promptSnapshots.id })
    .from(promptSnapshots)
    .where(eq(promptSnapshots.contentHash, hash))
    .get();
  if (existing) return existing.id;
  const result = db
    .insert(promptSnapshots)
    .values({ contentHash: hash, content, createdAt: new Date().toISOString() })
    .returning({ id: promptSnapshots.id })
    .get();
  return result.id;
}

export function ensureToolsSnapshot(toolsJson: string, dataDir?: string): number {
  const db = dbFor(dataDir);
  const parsed = JSON.parse(toolsJson);
  const canonical = JSON.stringify(parsed, (key, value) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.keys(value).sort().reduce((acc, k) => { acc[k] = (value as Record<string, unknown>)[k]; return acc; }, {} as Record<string, unknown>)
      : value
  );
  const hash = sha256(canonical);
  const existing = db
    .select({ id: toolsSnapshots.id })
    .from(toolsSnapshots)
    .where(eq(toolsSnapshots.contentHash, hash))
    .get();
  if (existing) return existing.id;
  const names = Array.isArray(parsed) ? parsed.map((t: any) => t.name ?? t.function?.name).filter(Boolean) : [];
  const result = db
    .insert(toolsSnapshots)
    .values({
      contentHash: hash,
      toolsJson: canonical,
      toolNamesJson: names.length > 0 ? JSON.stringify(names) : null,
      createdAt: new Date().toISOString(),
    })
    .returning({ id: toolsSnapshots.id })
    .get();
  return result.id;
}

export function updateTurnSnapshots(
  turnId: number,
  promptSnapshotId?: number,
  toolsSnapshotId?: number,
  dataDir?: string,
): void {
  const db = dbFor(dataDir);
  const updates: Record<string, unknown> = {};
  if (promptSnapshotId !== undefined) updates.systemPromptSnapshotId = promptSnapshotId;
  if (toolsSnapshotId !== undefined) updates.toolsSnapshotId = toolsSnapshotId;
  if (Object.keys(updates).length > 0) {
    db.update(turns).set(updates).where(eq(turns.id, turnId)).run();
  }
}

// ── Step helpers ─────────────────────────────────────────────────────

export function createStep(
  turnId: number,
  sessionId: string,
  stepIndex: number,
  opts?: {
    providerName?: string;
    modelId?: string;
    callId?: string;
    requestMetaJson?: string;
    warningsJson?: string;
    promptSnapshotId?: number;
    pricingJson?: string;
  },
  dataDir?: string,
): number {
  const db = dbFor(dataDir);
  const result = db
    .insert(steps)
    .values({
      sessionId,
      turnId,
      stepIndex,
      status: "streaming",
      providerName: opts?.providerName ?? null,
      modelId: opts?.modelId ?? null,
      callId: opts?.callId ?? null,
      requestMetaJson: opts?.requestMetaJson ?? null,
      warningsJson: opts?.warningsJson ?? null,
      promptSnapshotId: opts?.promptSnapshotId ?? null,
      pricingJson: opts?.pricingJson ?? null,
      startedAt: new Date().toISOString(),
    })
    .returning({ id: steps.id })
    .get();
  return result.id;
}

export function finalizeStep(
  stepId: number,
  opts: {
    finishReason?: string;
    rawFinishReason?: string;
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    reasoningTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    noCacheInputTokens?: number;
    usageRawJson?: string;
    stepTimeMs?: number;
    responseTimeMs?: number;
    timeToFirstOutputMs?: number;
    effectiveOutputTps?: number;
    outputTps?: number;
    inputTps?: number;
    toolExecutionMsJson?: string;
    performanceJson?: string;
    providerMetadataJson?: string;
    warningsJson?: string;
    responseId?: string;
    responseModelId?: string;
    pricingJson?: string;
    costUsd?: number;
  },
  dataDir?: string,
): void {
  const db = dbFor(dataDir);
  db.update(steps)
    .set({
      status: "completed",
      completedAt: new Date().toISOString(),
      finishReason: opts.finishReason ?? null,
      rawFinishReason: opts.rawFinishReason ?? null,
      inputTokens: opts.inputTokens ?? null,
      outputTokens: opts.outputTokens ?? null,
      totalTokens: opts.totalTokens ?? null,
      reasoningTokens: opts.reasoningTokens ?? null,
      cacheReadTokens: opts.cacheReadTokens ?? null,
      cacheWriteTokens: opts.cacheWriteTokens ?? null,
      noCacheInputTokens: opts.noCacheInputTokens ?? null,
      usageRawJson: opts.usageRawJson ?? null,
      stepTimeMs: opts.stepTimeMs ?? null,
      responseTimeMs: opts.responseTimeMs ?? null,
      timeToFirstOutputMs: opts.timeToFirstOutputMs ?? null,
      effectiveOutputTps: opts.effectiveOutputTps ?? null,
      outputTps: opts.outputTps ?? null,
      inputTps: opts.inputTps ?? null,
      toolExecutionMsJson: opts.toolExecutionMsJson ?? null,
      performanceJson: opts.performanceJson ?? null,
      providerMetadataJson: opts.providerMetadataJson ?? null,
      warningsJson: opts.warningsJson ?? null,
      responseId: opts.responseId ?? null,
      responseModelId: opts.responseModelId ?? null,
      pricingJson: opts.pricingJson ?? null,
      costUsd: opts.costUsd ?? null,
    })
    .where(eq(steps.id, stepId))
    .run();
}

// ── Step part helpers ────────────────────────────────────────────────

export function insertStepPart(
  sessionId: string,
  turnId: number,
  stepId: number,
  type: string,
  data: unknown,
  seq: number,
  status?: string,
  opts?: { toolCallId?: string; toolName?: string; parentToolCallId?: string },
  dataDir?: string,
): number {
  const db = dbFor(dataDir);
  const result = db
    .insert(stepParts)
    .values({
      sessionId,
      turnId,
      stepId,
      type,
      seq,
      status: status ?? null,
      data: JSON.stringify(data),
      toolCallId: opts?.toolCallId ?? null,
      toolName: opts?.toolName ?? null,
      parentToolCallId: opts?.parentToolCallId ?? null,
      createdAt: new Date().toISOString(),
    })
    .returning({ id: stepParts.id })
    .get();
  return result.id;
}

export function updateStepPartData(
  partId: number,
  data: unknown,
  opts?: { seq?: number; status?: string },
  dataDir?: string,
): void {
  const db = dbFor(dataDir);
  const updateData: Record<string, unknown> = {
    data: JSON.stringify(data),
    updatedAt: new Date().toISOString(),
  };
  if (opts?.seq != null) updateData.seq = opts.seq;
  if (opts?.status != null) updateData.status = opts.status;
  db.update(stepParts).set(updateData).where(eq(stepParts.id, partId)).run();
}

export function updateStepPartStatus(
  partId: number,
  status: string,
  data?: unknown,
  dataDir?: string,
): void {
  const db = dbFor(dataDir);
  const updateData: Record<string, unknown> = { status, updatedAt: new Date().toISOString() };
  if (data !== undefined) {
    updateData.data = JSON.stringify(data);
  }
  db.update(stepParts).set(updateData).where(eq(stepParts.id, partId)).run();
}

// ── Read helpers (for unit tests; full chat projection in Phase 4) ───

export function getTurnById(turnId: number, dataDir?: string): TraceTurn | null {
  const db = dbFor(dataDir);
  const row = db.select().from(turns).where(eq(turns.id, turnId)).get();
  if (!row) return null;
  return row as unknown as TraceTurn;
}

export function getTurnByNumber(
  sessionId: string,
  turnNumber: number,
  dataDir?: string,
): TraceTurn | null {
  const db = dbFor(dataDir);
  const row = db
    .select()
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.turnNumber, turnNumber)))
    .get();
  if (!row) return null;
  return row as unknown as TraceTurn;
}

export function listStepsForTurn(turnId: number, dataDir?: string): TraceStep[] {
  const db = dbFor(dataDir);
  return db
    .select()
    .from(steps)
    .where(eq(steps.turnId, turnId))
    .orderBy(steps.stepIndex)
    .all() as unknown as TraceStep[];
}

export function listStepPartsForTurn(turnId: number, dataDir?: string): TraceStepPart[] {
  const db = dbFor(dataDir);
  return db
    .select()
    .from(stepParts)
    .where(eq(stepParts.turnId, turnId))
    .orderBy(stepParts.seq)
    .all() as unknown as TraceStepPart[];
}

// ── Retry support ─────────────────────────────────────────────────────

export function clearTurnSteps(turnId: number, dataDir?: string): void {
  const db = dbFor(dataDir);
  db.delete(stepParts).where(eq(stepParts.turnId, turnId)).run();
  db.delete(steps).where(eq(steps.turnId, turnId)).run();
}

// ── Aggregate helpers ────────────────────────────────────────────────

export function recomputeTurnUsage(turnId: number, dataDir?: string): void {
  const db = dbFor(dataDir);
  const row = db
    .select({
      inputTokens: sum(steps.inputTokens),
      outputTokens: sum(steps.outputTokens),
      totalTokens: sum(steps.totalTokens),
      reasoningTokens: sum(steps.reasoningTokens),
      cacheReadTokens: sum(steps.cacheReadTokens),
      cacheWriteTokens: sum(steps.cacheWriteTokens),
      stepCount: count(),
      costUsd: sum(steps.costUsd),
    })
    .from(steps)
    .where(eq(steps.turnId, turnId))
    .get();
  db.update(turns)
    .set({
      inputTokens: Number(row?.inputTokens ?? 0),
      outputTokens: Number(row?.outputTokens ?? 0),
      totalTokens: Number(row?.totalTokens ?? 0),
      reasoningTokens: Number(row?.reasoningTokens ?? 0),
      cacheReadTokens: Number(row?.cacheReadTokens ?? 0),
      cacheWriteTokens: Number(row?.cacheWriteTokens ?? 0),
      stepCount: Number(row?.stepCount ?? 0),
      costUsd: row?.costUsd != null ? Number(row.costUsd) : null,
    })
    .where(eq(turns.id, turnId))
    .run();
}

export function recomputeSessionUsage(sessionId: string, dataDir?: string): void {
  const db = dbFor(dataDir);
  const row = db
    .select({
      inputTokens: sum(turns.inputTokens),
      outputTokens: sum(turns.outputTokens),
      totalTokens: sum(turns.totalTokens),
      reasoningTokens: sum(turns.reasoningTokens),
      turnCount: sum(sql`CASE WHEN ${turns.success} = 1 THEN 1 ELSE 0 END`),
      costUsd: sum(turns.costUsd),
    })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.success, true)))
    .get();
  db.update(sessions)
    .set({
      cachedInputTokens: Number(row?.inputTokens ?? 0),
      cachedOutputTokens: Number(row?.outputTokens ?? 0),
      cachedTotalTokens: Number(row?.totalTokens ?? 0),
      cachedTurnCount: Number(row?.turnCount ?? 0),
    })
    .where(eq(sessions.id, sessionId))
    .run();
}

// ── Finalize / abort ─────────────────────────────────────────────────

export function finalizeTurnTrace(
  turnId: number,
  outcome: { success: boolean; finishReason?: string; errorMessage?: string; errorRaw?: string; errorIsCustom?: boolean },
  dataDir?: string,
  sdkSteps?: Array<{
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    reasoningTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  }>,
): void {
  const db = dbFor(dataDir);

  // Recompute turn usage from steps - prefer passed steps (from streamChat result) over DB query
  // to avoid race condition where step finalizations haven't completed DB writes yet
  // (param is named `sdkSteps` so it does not shadow the imported `steps` table used below)
  if (sdkSteps && sdkSteps.length > 0) {
    const agg = sdkSteps.reduce<{
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
      reasoningTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      stepCount: number;
    }>(
      (acc, s) => ({
        inputTokens: acc.inputTokens + (s.inputTokens ?? 0),
        outputTokens: acc.outputTokens + (s.outputTokens ?? 0),
        totalTokens: acc.totalTokens + (s.totalTokens ?? 0),
        reasoningTokens: acc.reasoningTokens + (s.reasoningTokens ?? 0),
        cacheReadTokens: acc.cacheReadTokens + (s.cacheReadTokens ?? 0),
        cacheWriteTokens: acc.cacheWriteTokens + (s.cacheWriteTokens ?? 0),
        stepCount: acc.stepCount + 1,
      }),
      { inputTokens: 0, outputTokens: 0, totalTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, stepCount: 0 },
    );
    // TraceStep from streamChat does not carry costUsd — read the authoritative
    // sum from steps.cost_usd (steps are finalized before finalizeTurnTrace runs).
    // SUM skips NULLs: no step cost → NULL (no snapshot), all-zero costs → 0 (free).
    const costRow = db
      .select({ c: sum(steps.costUsd) })
      .from(steps)
      .where(eq(steps.turnId, turnId))
      .get();
    db.update(turns)
      .set({
        inputTokens: agg.inputTokens,
        outputTokens: agg.outputTokens,
        totalTokens: agg.totalTokens,
        reasoningTokens: agg.reasoningTokens,
        cacheReadTokens: agg.cacheReadTokens,
        cacheWriteTokens: agg.cacheWriteTokens,
        stepCount: agg.stepCount,
        costUsd: costRow?.c != null ? Number(costRow.c) : null,
      })
      .where(eq(turns.id, turnId))
      .run();
  } else {
    recomputeTurnUsage(turnId, dataDir);
  }

  // Close open step_parts (both NULL and "streaming" status)
  db.update(stepParts)
    .set({ status: "completed", updatedAt: new Date().toISOString() })
    .where(and(eq(stepParts.turnId, turnId), or(isNull(stepParts.status), eq(stepParts.status, "streaming"))))
    .run();

  // Finalize turn
  const now = new Date().toISOString();
  const turnRow = db
    .select({ startedAt: turns.startedAt, sessionId: turns.sessionId })
    .from(turns)
    .where(eq(turns.id, turnId))
    .get();

  let durationMs: number | null = null;
  if (turnRow?.startedAt) {
    durationMs = Date.now() - new Date(turnRow.startedAt).getTime();
  }

  db.update(turns)
    .set({
      status: outcome.success ? "success" : "error",
      success: outcome.success,
      finishReason: outcome.finishReason ?? null,
      errorMessage: outcome.errorMessage ?? null,
      errorRaw: outcome.errorRaw ?? null,
      errorIsCustom: outcome.errorIsCustom ?? null,
      durationMs,
      completedAt: now,
    })
    .where(eq(turns.id, turnId))
    .run();

  // Update session cached totals
  if (turnRow?.sessionId) {
    recomputeSessionUsage(turnRow.sessionId, dataDir);
  }
}

export function abortTurnTrace(
  turnId: number,
  dataDir?: string,
  errorInfo?: { errorMessage?: string; errorRaw?: string; errorIsCustom?: boolean }
): void {
  const db = dbFor(dataDir);

  // Complete any streaming step_parts (preserves partial content)
  db.update(stepParts)
    .set({ status: "completed", updatedAt: new Date().toISOString() })
    .where(and(eq(stepParts.turnId, turnId), or(isNull(stepParts.status), eq(stepParts.status, "streaming"))))
    .run();

  // Mark open steps as error (completed steps keep their status)
  db.update(steps)
    .set({ status: "error", completedAt: new Date().toISOString() })
    .where(and(eq(steps.turnId, turnId), eq(steps.status, "streaming")))
    .run();

  // Recompute turn usage from whatever steps exist (completed + errored)
  recomputeTurnUsage(turnId, dataDir);

  const now = new Date().toISOString();
  const turnRow = db
    .select({ startedAt: turns.startedAt, sessionId: turns.sessionId })
    .from(turns)
    .where(eq(turns.id, turnId))
    .get();

  let durationMs: number | null = null;
  if (turnRow?.startedAt) {
    durationMs = Date.now() - new Date(turnRow.startedAt).getTime();
  }

  db.update(turns)
    .set({
      status: "aborted",
      success: false,
      finishReason: "aborted",
      errorMessage: errorInfo?.errorMessage ?? null,
      errorRaw: errorInfo?.errorRaw ?? null,
      errorIsCustom: errorInfo?.errorIsCustom ?? null,
      durationMs,
      completedAt: now,
    })
    .where(eq(turns.id, turnId))
    .run();

  // Update session cache
  if (turnRow?.sessionId) {
    recomputeSessionUsage(turnRow.sessionId, dataDir);
  }
}

// ── Raw capture ───────────────────────────────────────────────────────

export function updateTurnRawCapture(
  turnId: number,
  rawRequest: Record<string, unknown> | undefined,
  rawResponse: Record<string, unknown> | undefined,
  dataDir?: string,
): void {
  const db = dbFor(dataDir);
  const updates: Record<string, unknown> = {};
  if (rawRequest !== undefined) updates.rawRequestJson = JSON.stringify(rawRequest);
  if (rawResponse !== undefined) updates.rawResponseJson = JSON.stringify(rawResponse);
  if (Object.keys(updates).length > 0) {
    db.update(turns).set(updates).where(eq(turns.id, turnId)).run();
  }
}

export function writeStepRaw(
  stepId: number,
  rawRequest: Record<string, unknown> | undefined,
  rawResponse: Record<string, unknown> | undefined,
  dataDir?: string,
): void {
  const db = dbFor(dataDir);
  const updates: Record<string, unknown> = {};
  if (rawRequest !== undefined) updates.rawRequestJson = JSON.stringify(rawRequest);
  if (rawResponse !== undefined) updates.rawResponseJson = JSON.stringify(rawResponse);
  if (Object.keys(updates).length > 0) {
    db.update(steps).set(updates).where(eq(steps.id, stepId)).run();
  }
}

export function updateTurnConfigSnapshot(
  turnId: number,
  snapshot: Record<string, unknown> | undefined,
  dataDir?: string,
): void {
  if (!snapshot) return;
  const db = dbFor(dataDir);
  db.update(turns).set({ configSnapshotJson: JSON.stringify(snapshot) }).where(eq(turns.id, turnId)).run();
}

// ── Pricing helpers ───────────────────────────────────────────────────────

/** Update turn pricing snapshot and computed cost */
export function updateTurnPricing(
  turnId: number,
  pricingJson: string,
  costUsd: number | null,
  dataDir?: string,
): void {
  const db = dbFor(dataDir);
  db.update(turns)
    .set({ pricingJson, costUsd })
    .where(eq(turns.id, turnId))
    .run();
}

/** Update step pricing snapshot and computed cost */
export function updateStepPricing(
  stepId: number,
  pricingJson: string,
  costUsd: number | null,
  dataDir?: string,
): void {
  const db = dbFor(dataDir);
  db.update(steps)
    .set({ pricingJson, costUsd })
    .where(eq(steps.id, stepId))
    .run();
}

// ── Utility ──────────────────────────────────────────────────────────

export function getActiveTraceTurn(sessionId: string, dataDir?: string): TraceTurn | null {
  const db = dbFor(dataDir);
  const row = db
    .select()
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "streaming")))
    .orderBy(desc(turns.id))
    .get();
  if (!row) return null;
  return row as unknown as TraceTurn;
}

// ── Retry/error part persistence ──────────────────────────────────────

/** ID of the most recent step row for a turn (null when the turn has no steps). */
export function getLastStepId(turnId: number, dataDir?: string): number | null {
  const db = dbFor(dataDir);
  const row = db
    .select({ id: steps.id })
    .from(steps)
    .where(eq(steps.turnId, turnId))
    .orderBy(desc(steps.id))
    .limit(1)
    .get();
  return row?.id ?? null;
}

/**
 * Persist a turn's retry/error log as a single custom part (type "error").
 * Written at turn finalization so it survives the per-attempt part wipe
 * (clearTurnSteps on retry). Idempotent: no-op when retries is empty or an
 * "error" part already exists for the turn. Attached to the turn's last step,
 * or a synthetic audit step when the final attempt produced no steps.
 */
export function persistRetryLogPart(
  sessionId: string,
  turnId: number,
  retries: RetryEntry[],
  dataDir?: string,
): void {
  if (!retries || retries.length === 0) return;
  const db = dbFor(dataDir);

  const existing = db
    .select({ id: stepParts.id })
    .from(stepParts)
    .where(and(eq(stepParts.turnId, turnId), eq(stepParts.type, "error")))
    .limit(1)
    .get();
  if (existing) return;

  let stepId = getLastStepId(turnId, dataDir);
  if (stepId == null) {
    stepId = createStep(turnId, sessionId, 0, undefined, dataDir);
    finalizeStep(stepId, { finishReason: "error" }, dataDir);
  }

  const seqRow = db
    .select({ m: max(stepParts.seq) })
    .from(stepParts)
    .where(eq(stepParts.turnId, turnId))
    .get();
  const seq = Number(seqRow?.m ?? 0) + 1;

  const last = retries[retries.length - 1];
  insertStepPart(
    sessionId, turnId, stepId, "error",
    {
      message: last.message,
      raw: last.raw ?? undefined,
      isCustom: last.isCustom ?? undefined,
      category: last.category ?? undefined,
      errorTime: last.errorTime,
      retries,
    },
    seq, "completed", undefined, dataDir,
  );
}

export interface AutoContinueCapNote {
  sessionId: string;
  turnId: number;
  kind: "tool_end" | "thinking_end";
  maxAttempts: number;
  windowValue: number;
  windowUnit: string;
}

/**
 * Persist a human-readable note when an auto-continue loop stopped because the
 * per-window retry cap was hit (the agent was left stopped on a tool).
 *
 * Written as a custom "system" step part attached to the given turn's last step
 * (or a synthetic step when the turn has none), mirroring persistRetryLogPart.
 * Best-effort: any persistence error is swallowed so the note never breaks the
 * turn flow. Idempotent: no-op when a cap note already exists for the turn.
 */
export function persistAutoContinueCapNote(note: AutoContinueCapNote, dataDir?: string): void {
  const db = dbFor(dataDir);

  const existing = db
    .select({ id: stepParts.id })
    .from(stepParts)
    .where(and(eq(stepParts.turnId, note.turnId), eq(stepParts.type, "system")))
    .limit(1)
    .get();
  if (existing) return;

  let stepId = getLastStepId(note.turnId, dataDir);
  if (stepId == null) {
    stepId = createStep(note.turnId, note.sessionId, 0, undefined, dataDir);
    finalizeStep(stepId, { finishReason: "stop" }, dataDir);
  }

  const seqRow = db
    .select({ m: max(stepParts.seq) })
    .from(stepParts)
    .where(eq(stepParts.turnId, note.turnId))
    .get();
  const seq = Number(seqRow?.m ?? 0) + 1;

  const detected = note.kind === "tool_end" ? "tool call" : "reasoning block";
  insertStepPart(
    note.sessionId,
    note.turnId,
    stepId,
    "system",
    {
      message: `Auto-continue detected the agent stopped on a ${detected}, but the retry cap of ${note.maxAttempts} within ${note.windowValue} ${note.windowUnit} was hit. No further auto-continuation was attempted.`,
      kind: "auto_continue_cap",
      detected: note.kind,
      maxAttempts: note.maxAttempts,
      windowValue: note.windowValue,
      windowUnit: note.windowUnit,
    },
    seq,
    "completed",
    undefined,
    dataDir,
  );
}

/**
 * Abort all turns with `status = "streaming"` across all sessions.
 * Called at backend startup to clean up orphaned turns from a prior crash.
 * Returns the number of turns aborted.
 */
export function abortOrphanedStreamingTurns(dataDir?: string): number {
  const db = dbFor(dataDir);
  const orphaned = db
    .select({ id: turns.id })
    .from(turns)
    .where(eq(turns.status, "streaming"))
    .all();
  for (const t of orphaned) {
    abortTurnTrace(t.id, dataDir);
  }
  if (orphaned.length > 0) {
    console.log(`[startup] aborted ${orphaned.length} orphaned streaming turn(s) from prior crash`);
  }
  return orphaned.length;
}

export function sessionHasTurns(sessionId: string, dataDir?: string): boolean {
  const db = dbFor(dataDir);
  const row = db
    .select({ id: turns.id })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .limit(1)
    .get();
  return !!row;
}
