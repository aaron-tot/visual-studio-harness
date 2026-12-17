import type { WebSocket } from "ws";
import { broadcastToAll } from "../../ws/configPush";
import type { ConfigFile, SessionMeta, ThinkingEffort } from "../../../../_shared/types";
import { runTurn } from "./run-turn";
import type { TurnEvents } from "./types";
import type { StepToolBatchBeforePayload, StepToolBatchAfterPayload } from "../../../../_shared/types/step-batch";
import {
  sendToSession,
  sendSessionState,
  setActiveSession,
  getActiveSession,
} from "../sessions/view-tracker";
import {
  waitForPermission,
  cancelPermissionsForSession,
} from "../tools/permission-wait";
import { waitForSubagentConfig } from "../subagents/config-wait";
import { waitForSlotBusyDecision } from "../subagents/slot-busy-wait";
import { waitForAgentChange } from "../tools/agent-change-wait";
import { buildHookContext, getBus } from "../hooks";
import type { SessionAbortPayload } from "../hooks";
import { isAbortError, LlmError } from "../../llm/errors";
import { updateSessionMeta } from "../sessions/store";
import type { TurnResult } from "./types";
import {
  AUTO_CONTINUE_MSG,
  AUTO_CONTINUE_THINKING_MSG,
  shouldAutoContinueOnTool,
  shouldAutoContinueOnThinking,
  runAutoContinue,
  runContinuationTurn,
} from "./auto-continue";
import { persistAutoContinueCapNote } from "./db-trace";
import { emitErrorAndDone, emitDoneOnly, classifyError } from "./error-delivery";
import { getSessionAborts, cancelSession, consumePendingContinue, clearPendingContinue, wasUserCancelled, clearUserCancelled } from "./session-abort";
import { chatDebug } from "./debug";
import { logMemory } from "../../utils/memory";

const toolContinueAttempts = new Map<string, number[]>();
const thinkingContinueAttempts = new Map<string, number[]>();

interface SessionUpdateWsMessage {
  sessionId: string;
  providerName?: string;
  modelName?: string;
  agentName?: string | null;
  thinkingEffort?: ThinkingEffort;
}

export async function handleSessionUpdate(msg: SessionUpdateWsMessage, dataDir: string, config: ConfigFile): Promise<SessionMeta> {
  const fields: Partial<SessionMeta> = {};
  if (msg.providerName !== undefined) fields.providerName = msg.providerName;
  if (msg.modelName !== undefined) fields.modelName = msg.modelName;
  if (msg.agentName !== undefined) fields.agentName = msg.agentName || undefined;
  if (msg.thinkingEffort !== undefined) fields.thinkingEffort = msg.thinkingEffort;
  if (Object.keys(fields).length === 0) throw new Error("session_update: no fields to update");
  return updateSessionMeta(dataDir, msg.sessionId, fields);
}

function streamWsHandlers(getSessionId: () => string, getTurnId: () => number | undefined, announceStreamStart: () => void): Pick<TurnEvents, "onToken" | "onReasoning" | "onToolCall" | "onToolResult" | "onToolUpdate" | "onToolBatchStart" | "onToolBatchEnd" | "onStepEnd" | "onThinkingEnd" | "announceStreamStart" | "onRetryError" | "onRetryUpdate"> {
  return {
    onToken: (token, seq, tps) => { const sid = getSessionId(); sendToSession(sid, { type: "token", sessionId: sid, content: token, seq, ...(tps != null ? { tps } : {}) }); },
    onReasoning: (delta, seq, tps) => { const sid = getSessionId(); sendToSession(sid, { type: "reasoning", sessionId: sid, content: delta, seq, ...(tps != null ? { tps } : {}) }); },
    onToolCall: (e) => {
      const sid = getSessionId();
      const tid = getTurnId();
      // Send tool_executing heartbeat for streaming timeout tracking
      sendToSession(sid, { type: "tool_executing", sessionId: sid, ...(tid != null ? { turnId: tid } : {}), toolCallId: e.toolCallId, toolName: e.toolName });
      // Send original tool_start event
      sendToSession(sid, { type: "tool_start", sessionId: sid, toolCallId: e.toolCallId, toolName: e.toolName, args: e.args, stepIndex: e.stepIndex, ...(e.seq != null ? { seq: e.seq } : {}), ...(e.parentToolCallId ? { parentToolCallId: e.parentToolCallId } : {}) });
    },
    onToolResult: (e) => {
      const sid = getSessionId();
      const tid = getTurnId();
      // Send tool_completed heartbeat for streaming timeout tracking
      sendToSession(sid, { type: "tool_completed", sessionId: sid, ...(tid != null ? { turnId: tid } : {}), toolCallId: e.toolCallId });
      // Send original tool_end event
      sendToSession(sid, { type: "tool_end", sessionId: sid, toolCallId: e.toolCallId, status: e.isError ? "error" : "completed", result: e.output, error: e.isError ? String(e.output) : undefined, ...(e.seq != null ? { seq: e.seq } : {}), ...(tid != null ? { turnId: tid } : {}) });
    },
    onToolUpdate: (e) => { const sid = getSessionId(); sendToSession(sid, { type: "tool_update", sessionId: sid, toolCallId: e.toolCallId, status: e.status, ...(e.seq != null ? { seq: e.seq } : {}), ...(e.taskId ? { taskId: e.taskId } : {}) }); },
    onToolBatchStart: (e) => { const sid = getSessionId(); sendToSession(sid, { type: "step_tool_start", sessionId: sid, stepIndex: e.stepIndex, toolCalls: e.toolCalls }); },
    onToolBatchEnd: (e) => { const sid = getSessionId(); sendToSession(sid, { type: "step_tool_end", sessionId: sid, stepIndex: e.stepIndex, toolCalls: e.toolCalls.map((t) => ({ toolCallId: t.toolCallId, toolName: t.toolName, result: t.result, status: t.isError ? "error" : "completed" })) }); },
    onStepEnd: (e) => { const sid = getSessionId(); const tid = getTurnId(); sendToSession(sid, { type: "step_end", sessionId: sid, stepIndex: e.stepIndex, ...(tid != null ? { turnId: tid } : {}) }); if (e.contextTokens) sendToSession(sid, { type: "context_tokens", sessionId: sid, ...e.contextTokens }); },
    onThinkingEnd: () => { const sid = getSessionId(); sendToSession(sid, { type: "thinking_end", sessionId: sid }); },
    onRetryError: ({ entry, seq }) => {
      const sid = getSessionId();
      sendToSession(sid, {
        type: "retry_start",
        sessionId: sid,
        attempt: entry.attempt,
        maxAttempts: entry.maxAttempts,
        totalDelayMs: entry.delayMs,
        errorLabel: entry.errorLabel,
        seq,
        message: entry.message,
        ...(entry.raw ? { raw: entry.raw } : {}),
        ...(entry.isCustom != null ? { isCustom: entry.isCustom } : {}),
        ...(entry.category ? { category: entry.category } : {}),
        ...(entry.errorCode != null ? { errorCode: entry.errorCode } : {}),
        errorTime: entry.errorTime,
      });
    },
    onRetryUpdate: (entry) => {
      const sid = getSessionId();
      sendToSession(sid, {
        type: "retry_update",
        sessionId: sid,
        attempt: entry.attempt,
        maxAttempts: entry.maxAttempts,
        errorLabel: entry.errorLabel,
        status: entry.status,
        errorTime: entry.errorTime,
        message: entry.message,
        ...(entry.raw ? { raw: entry.raw } : {}),
        ...(entry.isCustom != null ? { isCustom: entry.isCustom } : {}),
        ...(entry.category ? { category: entry.category } : {}),
        ...(entry.errorCode != null ? { errorCode: entry.errorCode } : {}),
      });
    },
    announceStreamStart,
  };
}

export async function handleChatMessage(socket: WebSocket, msg: any, dataDir: string, config: ConfigFile) {
  const abortController = new AbortController();
  const sessionAborts = getSessionAborts();

  let socketClosed = false;
  const onClose = () => {
    socketClosed = true;
    if (sessionId) {
      cancelPermissionsForSession(sessionId);
      clearPendingContinue(sessionId);
    }
  };
  socket.on("close", onClose);

  let sessionId = msg.sessionId && msg.sessionId !== "new" ? msg.sessionId : "";
  const lookupKey = msg.sessionId || ""; // Use the exact sessionId the cancel will carry
  if (sessionId || lookupKey) sessionAborts.set(lookupKey, abortController);
  let streamingTurnId: number | undefined;
  const getSid = () => sessionId;
  const getTurnId = () => streamingTurnId;

  let streamAnnounced = false;
  let streamSuccess = true;
  const announceStreamStart = () => {
    if (!sessionId) return;
    streamAnnounced = true;
    broadcastToAll({ type: "session_stream_start", sessionId });
  };

  const handlers = streamWsHandlers(getSid, getTurnId, announceStreamStart);
  const announceStreamEnd = (success: boolean) => {
    if (!streamAnnounced || !sessionId) return;
    broadcastToAll({ type: "session_stream_end", sessionId, success });
  };

  if (sessionId) {
    clearUserCancelled(sessionId);
    const active = getActiveSession(socket);
    if (!active || active === sessionId) setActiveSession(socket, sessionId);
  }

  try {
    logMemory("before LLM turn");
    console.error("[ws-chat] sending ctxFirstTurnNumber:", msg.contextFirstTurnNumber ?? null);
    let result = await runTurn(dataDir, config, {
      content: msg.content, sessionId: msg.sessionId, workspaceRoot: msg.workspaceRoot,
      agentName: msg.agentName ?? undefined, providerName: msg.providerName,
      modelName: msg.modelName, thinkingEffort: msg.thinkingEffort, noSystemPrompt: !msg.agentName,
      contextFirstTurnNumber: msg.contextFirstTurnNumber ?? null,
    }, {
      source: "ws", signal: abortController.signal,
      onSessionReady: ({ sessionId: id, created, meta, turnId }) => {
        if (id !== lookupKey) sessionAborts.delete(lookupKey);
        sessionId = id; sessionAborts.set(id, abortController);
        streamingTurnId = turnId;
        announceStreamStart();
        const active = getActiveSession(socket);
        if (created || !active || active === id) setActiveSession(socket, id);
        chatDebug("handleChatMessage", "session ready", { id, created, hadActive: active, activeNow: getActiveSession(socket) });
        if (created && socket.readyState === 1) socket.send(JSON.stringify({ type: "session_created", session: meta }));
        // Push initial state only for a freshly created session. For an existing
        // session starting a turn, do NOT re-send full state: that would replace
        // the client's windowed history and wipe paging (historyHasMore), which
        // blocked load-older while streaming. The client already holds its window.
        if (created && getActiveSession(socket) === id) sendSessionState(socket, id);
      },
      ...handlers,
      askPermission: async (toolName, args, callId) => {
        sendToSession(sessionId, { type: "permission_request", sessionId, toolCallId: callId, toolName, args });
        sendToSession(sessionId, { type: "tool_update", sessionId, toolCallId: callId, status: "awaiting_permission" });
        const timeoutMs = config.permissionRequestTimeoutEnabled ? config.permissionRequestTimeoutMs : undefined;
        const ok = await waitForPermission(callId, timeoutMs, sessionId);
        sendToSession(sessionId, { type: "tool_update", sessionId, toolCallId: callId, status: ok ? "running" : "error" });
        return ok;
      },
      requestSubagentConfig: async (req) => {
        sendToSession(sessionId, { type: "subagent_config_request", sessionId, requestId: req.requestId, toolCallId: req.toolCallId, reason: req.reason, suggestedProvider: req.suggestedProvider, suggestedModel: req.suggestedModel });
        if (req.toolCallId) sendToSession(sessionId, { type: "tool_update", sessionId, toolCallId: req.toolCallId, status: "awaiting_config" });
        return waitForSubagentConfig(req.requestId);
      },
      requestSlotBusyDecision: async (req) => {
        sendToSession(sessionId, { type: "slot_busy_request", sessionId, requestId: req.requestId, toolCallId: req.toolCallId, detail: req.detail, free: req.free, total: req.total, modelAlias: req.modelAlias, baseUrl: req.baseUrl, defaultPollIntervalSec: req.defaultPollIntervalSec, defaultWaitTimeoutSec: req.defaultWaitTimeoutSec });
        if (req.toolCallId) sendToSession(sessionId, { type: "tool_update", sessionId, toolCallId: req.toolCallId, status: "awaiting_config" });
        return waitForSlotBusyDecision(req.requestId, undefined, sessionId);
      },
      requestAgentChange: async (req) => {
        sendToSession(sessionId, { type: "agent_change_request", sessionId, requestId: req.requestId, toolCallId: req.toolCallId, suggestedAgent: req.suggestedAgent, reason: req.reason, agents: req.agents });
        if (req.toolCallId) sendToSession(sessionId, { type: "tool_update", sessionId, toolCallId: req.toolCallId, status: "awaiting_agent_change" });
        return waitForAgentChange(req.requestId, undefined, sessionId);
      },
      abortTurn: () => cancelSession(sessionId, dataDir),
      onSlotWaitStart: (info) => {
        sendToSession(sessionId, { type: "slot_wait_started", sessionId, requestId: info.requestId, toolCallId: info.toolCallId, detail: info.detail, free: info.free, total: info.total, modelAlias: info.modelAlias, pollIntervalSec: info.pollIntervalSec, waitTimeoutSec: info.waitTimeoutSec });
        if (info.toolCallId) sendToSession(sessionId, { type: "tool_update", sessionId, toolCallId: info.toolCallId, status: "awaiting_config" });
      },
      onSlotWaitStatus: (info) => { sendToSession(sessionId, { type: "slot_wait_status", sessionId, requestId: info.requestId, message: info.message }); },
      onSlotWaitEnd: (info) => { sendToSession(sessionId, { type: "slot_wait_ended", sessionId, requestId: info.requestId }); },
    });

    // NOTE: done/error is deliberately NOT emitted here. It must wait until the
    // auto-continue loops (and any pending continue) below have fully settled,
    // so the frontend keeps `streaming=true` for the whole turn chain and never
    // flips the Send button back mid-stream or drops continuation tokens.
    if (!socketClosed && !wasUserCancelled(sessionId) && config.autoContinueOnToolEnd) {
      result = await runAutoContinue({
        sessionId,
        initialResult: result,
        attempts: toolContinueAttempts,
        shouldContinue: shouldAutoContinueOnTool,
        maxAttempts: config.autoContinueOnToolEndMaxAttempts ?? 5,
        windowValue: config.autoContinueOnToolEndWindowValue ?? 1,
        windowUnit: config.autoContinueOnToolEndWindowUnit ?? "minutes",
        prompt: config.autoContinueOnToolEndPrompt ?? AUTO_CONTINUE_MSG,
        runTurn: (content) =>
          runContinuationTurn({ dataDir, config, sessionId, content, origin: "auto_continue", streamHandlers: handlers, sessionAborts, cancelSession, socket }),
        isCancelled: () => wasUserCancelled(sessionId),
        onCapExhausted: (last) => {
          if (last.turnId != null) {
            persistAutoContinueCapNote({
              sessionId,
              turnId: last.turnId,
              kind: "tool_end",
              maxAttempts: config.autoContinueOnToolEndMaxAttempts ?? 5,
              windowValue: config.autoContinueOnToolEndWindowValue ?? 1,
              windowUnit: config.autoContinueOnToolEndWindowUnit ?? "minutes",
            }, dataDir);
          }
        },
      });
    }

    if (!socketClosed && !wasUserCancelled(sessionId) && config.autoContinueOnThinkingEnd) {
      result = await runAutoContinue({
        sessionId,
        initialResult: result,
        attempts: thinkingContinueAttempts,
        shouldContinue: shouldAutoContinueOnThinking,
        maxAttempts: config.autoContinueOnThinkingEndMaxAttempts ?? 5,
        windowValue: config.autoContinueOnThinkingEndWindowValue ?? 1,
        windowUnit: config.autoContinueOnThinkingEndWindowUnit ?? "minutes",
        prompt: config.autoContinueOnThinkingEndPrompt ?? AUTO_CONTINUE_THINKING_MSG,
        runTurn: (content) =>
          runContinuationTurn({ dataDir, config, sessionId, content, origin: "auto_continue", streamHandlers: handlers, sessionAborts, cancelSession, socket }),
        isCancelled: () => wasUserCancelled(sessionId),
        onCapExhausted: (last) => {
          if (last.turnId != null) {
            persistAutoContinueCapNote({
              sessionId,
              turnId: last.turnId,
              kind: "thinking_end",
              maxAttempts: config.autoContinueOnThinkingEndMaxAttempts ?? 5,
              windowValue: config.autoContinueOnThinkingEndWindowValue ?? 1,
              windowUnit: config.autoContinueOnThinkingEndWindowUnit ?? "minutes",
            }, dataDir);
          }
        },
      });
    }

    const continued = consumePendingContinue(sessionId);
    if (continued && !socketClosed && !wasUserCancelled(sessionId)) {
      const continuedResult = await runContinuationTurn({ dataDir, config, sessionId, content: continued.content, origin: "user", agentName: continued.agentName, streamHandlers: handlers, sessionAborts, cancelSession, socket });
      if (continuedResult) result = continuedResult;
    }

    // Turn chain fully settled — now emit the terminal done/error once so the
    // frontend flips back to Send exactly once, and continuation-held tokens
    // are never dropped mid-stream.
    if (!socketClosed) {
      if (result.error) {
        emitErrorAndDone(socket, result.sessionId, {
          error: result.error,
          rawError: result.rawError,
          errorIsCustom: result.errorIsCustom,
          category: "streaming",
        }, result.turnId, result.agentName, result.modelName, result.providerName, result.durationMs, result.retries);
      } else {
        emitDoneOnly(socket, result.sessionId, result.turnId, result.agentName, result.modelName, result.providerName, result.durationMs);
      }
    }
  } catch (err: unknown) {
    streamSuccess = false;
    const effectiveSessionId = sessionId || msg.sessionId || "new";
    // Ensure cleanup even on early-exit paths (before onSessionReady)
    if (sessionId) {
      toolContinueAttempts.delete(sessionId);
      thinkingContinueAttempts.delete(sessionId);
    }
    if (!isAbortError(err)) {
      const info = classifyError(err, {
        provider: msg.providerName,
        model: msg.modelName,
      });
      // The socket only carries the error to the UI — without this the backend
      // console stays silent on any turn-level failure (auto-compaction included).
      console.error(
        `[ws-chat] turn failed session=${effectiveSessionId} category=${info.category}: ` +
        `${info.error ?? String(err)}${info.rawError && info.rawError !== info.error ? ` | raw: ${info.rawError}` : ""}`,
      );
      const errRetries = err instanceof LlmError ? err.retries : undefined;
      // Send directly to the originating socket — always guaranteed safe.
      emitErrorAndDone(socket, effectiveSessionId, info, streamingTurnId, undefined, undefined, undefined, undefined, errRetries);
    } else {
      // For abort errors, still send done so the frontend un-sticks
      emitDoneOnly(socket, effectiveSessionId, streamingTurnId);
    }
  } finally {
    logMemory("after LLM turn");
    announceStreamEnd(streamSuccess);
    streamAnnounced = false;
    socket.removeListener("close", onClose);
    const cleanKey = sessionId || (lookupKey || "");
    if (cleanKey) {
      sessionAborts.delete(cleanKey);
      toolContinueAttempts.delete(cleanKey);
      thinkingContinueAttempts.delete(cleanKey);
    }
    if (sessionId) {
      clearPendingContinue(sessionId);
    }
    if (lookupKey && lookupKey !== sessionId && lookupKey !== cleanKey) sessionAborts.delete(lookupKey);
  }
}
