import { create } from "zustand";
import { wsClient } from "../../lib/ws";
import { useSessionViewStore } from "../../stores/sessionView";
import { useSessionStore } from "../../stores/sessions";
import {
  sortParts,
  textContentFromParts,
  maxSeqOf,
  consolidateTextParts,
  partsFromSnapshot,
} from "./parts-util";
import type { ChatState, RetryCountdownState } from "./types";
import type { MessagePartType, RetryEntry } from "../../../../_shared/types";
import {
  getSession,
  getTurns,
  getEffectiveContextConfig,
  getSessionDraftInput,
  putSessionDraftInput,
} from "../../lib/api";
import type { SessionConfig } from "../../../../_shared/types";
import { resolveHistoryPageSize } from "../../../../_shared/chat-history";
import { useConfigStore } from "../../stores/config";
import { chatDebug } from "./debug";

/** Current page size (initial load + per scroll-up increment) from user config. */
function historyPageSize(): number {
  return resolveHistoryPageSize(useConfigStore.getState().config.chatHistoryPageSize);
}

import {
  pendingPermToolNames,
  beginAwaitSessionState,
  resetHydrateState,
  incrementEpoch,
  loadSessionEpoch,
} from "./session-hydrate";

// ── Draft input persistence (debounced) ──────────────────────────────────────
let _draftSaveTimeoutId: ReturnType<typeof setTimeout> | null = null;
const DRAFT_SAVE_DEBOUNCE_MS = 400;
const NEW_CHAT_DRAFT_KEY = "VISUAL STUDIO HARNESS.newChatDraft";

function saveDraftDebounced(sessionId: string | null, content: string) {
  if (_draftSaveTimeoutId) clearTimeout(_draftSaveTimeoutId);
  _draftSaveTimeoutId = setTimeout(() => {
    _draftSaveTimeoutId = null;
    if (sessionId) {
      putSessionDraftInput(sessionId, content).catch((err) => {
        console.error("[draft] save failed:", err);
      });
    } else {
      // No session yet — persist to localStorage for new chat
      try {
        localStorage.setItem(NEW_CHAT_DRAFT_KEY, content);
      } catch { /* ignore */ }
    }
  }, DRAFT_SAVE_DEBOUNCE_MS);
}

function clearDraftSaveTimeout() {
  if (_draftSaveTimeoutId) {
    clearTimeout(_draftSaveTimeoutId);
    _draftSaveTimeoutId = null;
  }
}

// ── Streaming timeout safety net ──────────────────────────────────────────
// Prevents "Thinking" from hanging forever if error/done events are lost
// (e.g. WebSocket disconnect, backend crash, race condition).
// Uses lastBackendActivity timestamp (updated on ANY backend event) instead of
// timer reset. If no backend activity for STREAM_TIMEOUT_MS, force-stop with an error.
const STREAM_TIMEOUT_MS = 90_000;
let _streamTimeoutId: ReturnType<typeof setTimeout> | null = null;

/** Update lastBackendActivity and (re)start the streaming timeout check. */
export function touchStreamTimeout(): void {
  const now = Date.now();
  useChatStore.getState().setLastBackendActivity(now);
  if (_streamTimeoutId) clearTimeout(_streamTimeoutId);
  _streamTimeoutId = setTimeout(() => {
    _streamTimeoutId = null;
    const store = useChatStore.getState();
    const inactiveMs = Date.now() - store.lastBackendActivity;
    if (inactiveMs < STREAM_TIMEOUT_MS) {
      // Activity occurred after timeout was scheduled; re-arm.
      touchStreamTimeout();
      return;
    }
    // Guard: only force-stop an ACTIVE stream. If streaming is already false the
    // turn resolved — do not surface a phantom timeout over a finished message.
    const { streaming, streamingTurnId, sessionId } = store;
    if (!streaming) return;
    chatDebug("stream-timeout", "force-stopping after inactivity", {
      inactiveMs,
      streaming,
      streamingTurnId,
      sessionId,
      lastBackendActivity: store.lastBackendActivity,
    });
    store.failStreaming("Request timed out — no response from server. Please check the backend and try again.", { category: "network" });
  }, STREAM_TIMEOUT_MS);
}

/** Clear the streaming timeout when streaming ends. */
export function clearStreamTimeout(): void {
  if (_streamTimeoutId) {
    clearTimeout(_streamTimeoutId);
    _streamTimeoutId = null;
  }
}

export const useChatStore = create<ChatState>((set, get) => ({
  messages: [],
  historyHasMore: false,
  historyCursor: null,
  historyLoading: false,
  streaming: false,
  stopping: false,
  streamingContent: "",
  streamingParts: [],
  streamingOutputTps: null,
  // Live context token size (used / auto-compaction threshold) from per-step
  // provider returns. null = unknown (no step/usage seen yet).
  contextTokens: null,
  setContextTokens: (ctx) => set({ contextTokens: ctx }),
  lastSeq: 0,
  _partSeq: 0,
  _textSeq: 0,
  _reasonIdx: 0,
  _pendingDropdownAgent: undefined,
  /** Bumped on New Chat / clear so the composer resets to settings defaults. */
  composerResetEpoch: 0,
  _pendingContinueMessage: null,
  sessionId: null,
  streamingTurnId: null,
  sessionMeta: null,
  workspaceRoot: localStorage.getItem("VISUAL STUDIO HARNESS.workspaceRoot") || "",
  turns: {},
  inspectedTurnId: null,
  contextFirstTurnNumber: null,
  contextConfigMode: "fixed" as "sliding" | "fixed",
  contextConfigWindowSize: 10,
  setContextFirstTurnNumber: (tn) => set({ contextFirstTurnNumber: tn }),
  setContextConfigMode: (mode: "sliding" | "fixed") => set({ contextConfigMode: mode }),
  setContextConfigWindowSize: (n: number) => set({ contextConfigWindowSize: n }),
  contextConfigVersion: 0,
  bumpContextConfigVersion: () => set((s) => ({ contextConfigVersion: s.contextConfigVersion + 1 })),
  compacting: false,
  setCompacting: (v: boolean) => set({ compacting: v }),
  stagedChatInput: "",
  subagentConfigPrompt: null,
  setSubagentConfigPrompt: (prompt) => set({ subagentConfigPrompt: prompt }),
  slotBusyPrompt: null,
  setSlotBusyPrompt: (prompt) => set({ slotBusyPrompt: prompt }),
  agentChangePrompt: null,
  setAgentChangePrompt: (prompt) => set({ agentChangePrompt: prompt }),
  slotWaitState: null,
  retryCountdown: null,
  abortSlotWait: (requestId) => {
    const sid = get().sessionId || "";
    wsClient.send({ type: "slot_wait_abort", sessionId: sid, requestId });
  },
  setRetryCountdown: (state: RetryCountdownState) => set({ retryCountdown: state }),
  updateRetryCountdown: (remainingMs: number) => set((s) => ({ retryCountdown: s.retryCountdown ? { ...s.retryCountdown, remainingMs } : null })),
  clearRetryCountdown: () => set({ retryCountdown: null }),
  onRetryError: ({ entry, seq }) => {
    touchStreamTimeout();
    return set((state) => {
      if (seq <= state.lastSeq) return {};
      const parts = [...state.streamingParts];
      // Create a stable key for this error to group retries of the same upstream failure
      const errorKey = `${entry.errorCode ?? "none"}:${entry.category ?? "unknown"}:${entry.errorLabel}`;
      // Find existing error part for this specific upstream error
      const idx = parts.findIndex(
        (p) => p.type === "error" && (p as any).errorKey === errorKey,
      );
      const prev = idx >= 0 ? (parts[idx] as { type: "error"; retries?: RetryEntry[]; errorKey?: string } | undefined) : undefined;
      // Mark previous pending retries for THIS error as failed
      const retries = (prev?.retries ?? []).map((r) =>
        r.status === "pending" ? { ...r, status: "failed" as const } : r
      );
      retries.push(entry);
      const errPart = {
        type: "error" as const,
        message: entry.message,
        raw: entry.raw,
        isCustom: entry.isCustom,
        category: entry.category,
        timestamp: entry.errorTime,
        retries,
        providerName: state._pendingProviderName,
        errorKey,
        _seq: seq,
      };
      if (idx >= 0) parts[idx] = errPart as any;
      else parts.push(errPart as any);
      return {
        streamingParts: parts,
        lastSeq: Math.max(state.lastSeq, seq),
        _partSeq: Math.max(state._partSeq, seq),
        retryCountdown: {
          attempt: entry.attempt,
          maxAttempts: entry.maxAttempts,
          totalDelayMs: entry.delayMs,
          remainingMs: entry.delayMs,
          errorLabel: entry.errorLabel,
        },
      };
    });
  },
  onRetryUpdate: (entry) => {
    touchStreamTimeout();
    return set((state) => {
      const parts = [...state.streamingParts];
      // Compute the same errorKey used in onRetryError
      const errorKey = `${entry.errorCode ?? "none"}:${entry.category ?? "unknown"}:${entry.errorLabel}`;
      // Find the error part for this upstream error
      const idx = parts.findIndex(
        (p) => p.type === "error" && (p as any).errorKey === errorKey,
      );
      if (idx < 0) return {}; // No matching error part (shouldn't happen)
      const errPart = parts[idx] as { type: "error"; retries?: RetryEntry[]; errorKey?: string };
      if (!errPart.retries || errPart.retries.length === 0) return {};
      // Find the retry entry with matching attempt number and update its status
      const retries = errPart.retries.map((r) =>
        r.attempt === entry.attempt ? { ...r, status: entry.status } : r
      );
      parts[idx] = { ...errPart, retries } as any;
      return { streamingParts: parts };
    });
  },
  streamingStartTime: null,
  lastBackendActivity: 0,
  setStreamingStartTime: (time) => set({ streamingStartTime: time }),
  setLastBackendActivity: (ts: number) => set({ lastBackendActivity: ts }),

  setWorkspaceRoot: (path) => {
    localStorage.setItem("VISUAL STUDIO HARNESS.workspaceRoot", path);
    set({ workspaceRoot: path });
  },

  updateSessionMeta: (patch) =>
    set((state) => ({
      sessionMeta: state.sessionMeta ? { ...state.sessionMeta, ...patch } : null,
    })),

  loadTurns: async (sessionId) => {
    try {
      const { turns } = await getTurns(sessionId);
      set({ turns });
    } catch (err) {
      console.error("loadTurns failed:", err);
      set({ turns: {} });
    }
  },

  setInspectedTurnId: (turnId) => set({ inspectedTurnId: turnId }),
  stageChatInput: (content) => {
    const next =
      typeof content === "function"
        ? (content as (prev: string) => string)(get().stagedChatInput)
        : content;
    set({ stagedChatInput: next });
    const sid = get().sessionId;
    saveDraftDebounced(sid, next);
  },

  loadSession: async (id) => {
    const epoch = incrementEpoch();
    const requestId = epoch;
    useSessionViewStore.getState().setCurrentSession(id);
    beginAwaitSessionState(epoch, requestId);

    set({
      sessionId: id,
      messages: [],
      historyHasMore: false,
      historyCursor: null,
      historyLoading: false,
      streaming: false,
      stopping: false,
      streamingContent: "",
      streamingParts: [],
      streamingOutputTps: null,
      contextTokens: null,
      streamingTurnId: null,
      lastSeq: 0,
      _partSeq: 0,
      _textSeq: 0,
      _reasonIdx: 0,
      streamingStartTime: null,
      stagedChatInput: "",
      retryCountdown: null,
    });

    wsClient.send({ type: "request_session_state", sessionId: id, requestId, limit: historyPageSize() });

    try {
      const meta = await getSession(id);
      if (epoch !== loadSessionEpoch) return;
      if (meta) {
        const ws = meta.workspaceRoot || get().workspaceRoot;
        if (meta.workspaceRoot) {
          localStorage.setItem("VISUAL STUDIO HARNESS.workspaceRoot", meta.workspaceRoot);
        }
        set({ sessionMeta: meta, workspaceRoot: ws });
      }
    } catch {
    }

    // Load draft input for this session
    try {
      const { draft } = await getSessionDraftInput(id);
      if (epoch === loadSessionEpoch) {
        set({ stagedChatInput: draft ?? "" });
      }
    } catch { /* ignore */ }

    // Load context config (effective: session > project > global)
    try {
      const workspaceRootForCtx = get().workspaceRoot;
      const ctxCfg = await getEffectiveContextConfig(id, workspaceRootForCtx || undefined);
      set({
        contextFirstTurnNumber: ctxCfg.firstTurnNumber,
        contextConfigMode: ctxCfg.mode ?? "fixed",
        contextConfigWindowSize: ctxCfg.windowSize ?? 10,
      });
    } catch { /* ignore */ }
  },

  loadOlderMessages: () => {
    const { sessionId, historyCursor, historyHasMore, historyLoading, messages } = get();
    if (!sessionId || !historyHasMore || historyLoading) return;
    // Fall back to the oldest loaded turn when the cursor wasn't supplied by the
    // (windowed) session_state payload — keeps load-older working end-to-end.
    let cursor = historyCursor;
    if (cursor == null) {
      const turnIds = messages.map((m) => m.turnId).filter((t): t is number => typeof t === "number");
      if (turnIds.length === 0) return;
      cursor = Math.min(...turnIds);
    }
    // Persist the resolved cursor so the echoed requestId matches on response.
    set({ historyCursor: cursor, historyLoading: true });
    wsClient.send({ type: "request_session_history", sessionId, requestId: cursor, beforeTurnNumber: cursor, limit: historyPageSize() });
  },

  clearNewChatDraft: () => {
    try { localStorage.removeItem(NEW_CHAT_DRAFT_KEY); } catch { /* ignore */ }
    set({ stagedChatInput: "" });
  },

  startNewChat: () => {
    const { sessionId } = get();
    if (sessionId) {
      // There's an active session - clear it and start fresh
      set({
        sessionId: null,
        sessionMeta: null,
        messages: [],
        streaming: false,
        stopping: false,
        streamingContent: "",
        streamingParts: [],
        streamingOutputTps: null,
        contextTokens: null,
        streamingTurnId: null,
        lastSeq: 0,
        _partSeq: 0,
        _textSeq: 0,
        _reasonIdx: 0,
        streamingStartTime: null,
        retryCountdown: null,
      });
    }
    // New Chat always resets the composer to the settings defaults.
    set((s) => ({ composerResetEpoch: s.composerResetEpoch + 1 }));
    // Clear session store activeId so sidebar green indicator clears
    useSessionStore.getState().setActive(null);
    // Load new chat draft from localStorage
    try {
      const draft = localStorage.getItem(NEW_CHAT_DRAFT_KEY);
      if (draft) {
        set({ stagedChatInput: draft });
      }
    } catch { /* ignore */ }
  },

  sendMessage: (content, config: SessionConfig, options) => {
    const { sessionId, messages, workspaceRoot } = get();
    const preserveDraft = options?.preserveDraft === true;
    // We are starting a live, client-initiated turn. Any in-flight
    // "awaiting session state" rehydration buffer (from a prior load or
    // reconnect) must be cleared so this turn's token/done events are
    // applied directly and not stranded in the pending-delta buffer.
    resetHydrateState();
    const userMsg = { role: "user" as const, content, timestamp: new Date().toISOString() };
    const startTime = Date.now();
    set({
      messages: [...messages, userMsg],
      streaming: true,
      stopping: false,
      streamingContent: "",
      streamingParts: [],
      streamingOutputTps: null,
      streamingTurnId: null,
      lastSeq: 0,
      _partSeq: 0,
      _textSeq: 0,
      _reasonIdx: 0,
      _pendingAgentName: config.agentName || "Default (no system prompt)",
      _pendingModelName: config.modelName,
      _pendingProviderName: config.providerName,
      streamingStartTime: startTime,
      ...(preserveDraft ? {} : { stagedChatInput: "" }),
    });
    // Clear persisted draft for this session (or new chat) unless the caller
    // wants the composer untouched (e.g. the approval button).
    if (!preserveDraft) {
      if (sessionId) {
        clearDraftSaveTimeout();
        putSessionDraftInput(sessionId, "").catch((err) => console.error("[draft] clear failed:", err));
      } else {
        // No session yet — clear new chat draft from localStorage
        try { localStorage.removeItem(NEW_CHAT_DRAFT_KEY); } catch { /* ignore */ }
      }
    }
    chatDebug("store", "sendMessage -> streaming=true", { sessionId, agentName: config.agentName });
    touchStreamTimeout();
    const { contextFirstTurnNumber: ctxTn } = get();
    const wsMsg = {
      type: "chat",
      sessionId: sessionId || "new",
      content,
      workspaceRoot: sessionId ? undefined : workspaceRoot || undefined,
      agentName: config.agentName || undefined,
      providerName: config.providerName,
      modelName: config.modelName,
      thinkingEffort: config.thinkingEffort,
      contextFirstTurnNumber: ctxTn,
    };
    wsClient.send(wsMsg);
  },

  clearMessages: () => {
    clearStreamTimeout();
    clearDraftSaveTimeout();
    useSessionViewStore.getState().setCurrentSession(null);
    resetHydrateState();
    // Clear new chat draft
    try { localStorage.removeItem(NEW_CHAT_DRAFT_KEY); } catch { /* ignore */ }
    set({
      messages: [],
      historyHasMore: false,
      historyCursor: null,
      historyLoading: false,
      streaming: false,
      stopping: false,
      streamingContent: "",
      streamingParts: [],
      streamingOutputTps: null,
      contextTokens: null,
      streamingTurnId: null,
      lastSeq: 0,
      _partSeq: 0,
      _textSeq: 0,
      _reasonIdx: 0,
      sessionId: null,
      sessionMeta: null,
      turns: {},
      inspectedTurnId: null,
      streamingStartTime: null,
      retryCountdown: null,
    });
    // Leaving to the new-chat composer resets the composer to defaults too.
    set((s) => ({ composerResetEpoch: s.composerResetEpoch + 1 }));
  },

  stopStreaming: () => {
    clearStreamTimeout();
    const state = get();
    const { sessionId, stopping } = state;
    if (stopping) return; // already stopping
    if (sessionId) {
      wsClient.send({ type: "cancel", sessionId });
    }
    set({ stopping: true, streamingStartTime: null, retryCountdown: null });
  },

  appendToken: (token, seq, tps) => {
    touchStreamTimeout();
    return set((state) => {
      if (seq != null && seq <= state.lastSeq) return {};
      const nextSeq = seq ?? state.lastSeq + 1;
      const parts = [...state.streamingParts];
      const last = parts[parts.length - 1];
      if (last && last.type === "text") {
        parts[parts.length - 1] = { ...last, content: (last.content || "") + token };
      } else {
        parts.push({ type: "text", content: token, _seq: nextSeq });
      }
      const content = textContentFromParts(parts);
      const msgs = [...state.messages];
      const lastMsg = msgs[msgs.length - 1];
      if (lastMsg?.role === "assistant") {
        msgs[msgs.length - 1] = { ...lastMsg, content };
      }
      return {
        messages: msgs,
        streamingParts: parts,
        streamingContent: content,
        streamingOutputTps: typeof tps === "number" ? tps : state.streamingOutputTps,
        lastSeq: nextSeq,
        _partSeq: nextSeq,
      };
    });
  },

  clearOutputTps: () => set({ streamingOutputTps: null }),

  appendReasoning: (delta, seq, tps) => {
    touchStreamTimeout();
    return set((state) => {
      if (seq != null && seq <= state.lastSeq) return {};
      const nextSeq = seq ?? state.lastSeq + 1;
      const parts = [...state.streamingParts];
      const last = parts[parts.length - 1];
      const tpsPatch = typeof tps === "number" ? { liveTps: tps } : {};
      if (last && last.type === "reasoning") {
        parts[parts.length - 1] = { ...last, content: (last.content || "") + delta, ...tpsPatch };
        return { streamingParts: parts, lastSeq: nextSeq, _partSeq: nextSeq };
      }
      parts.push({ type: "reasoning", content: delta, _seq: nextSeq, ...tpsPatch } as any);
      return { streamingParts: parts, lastSeq: nextSeq, _partSeq: nextSeq, _reasonIdx: parts.length };
    });
  },

  endThinking: () => {
    return set((state) => {
      const parts = [...state.streamingParts];
      // Clear liveTps from the active (last) reasoning part — phase ended.
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i];
        if (p.type === "reasoning" && (p as { liveTps?: number }).liveTps != null) {
          parts[i] = { ...p, liveTps: undefined };
          break;
        }
      }
      return { streamingParts: parts };
    });
  },

  doneStreaming: (modelName?, providerName?, durationMs?, turnId?, agentName?) => {
    clearStreamTimeout();
    return set((state) => {
      const hasContinue = state._pendingContinueMessage;
      const wasStopped = state.stopping;
      chatDebug("store", "doneStreaming", { turnId, hadContinue: !!hasContinue, nextStreaming: !!hasContinue, wasStopped });
      const msgs = [...state.messages];
      const last = msgs[msgs.length - 1];
      // Turn ended — settle any pending retry entries in ALL error parts and KEEP them
      // (amber recovered log) so the collapsibles survive the committed message.
      const outcome = wasStopped ? ("aborted" as const) : ("succeeded" as const);
      const settledParts = state.streamingParts.map((p) => {
        if (p.type !== "error" || !p.retries || p.retries.length === 0) return p;
        return {
          ...p,
          retries: p.retries.map((r) => (r.status === "pending" ? { ...r, status: outcome } : r)),
        };
      });
      const parts = settledParts.length > 0 ? sortParts(settledParts) : undefined;
      const content = parts ? textContentFromParts(parts) : "";
      const effectiveAgentName = agentName || state._pendingAgentName || last?.agentName;
      const effectiveModelName = modelName || state._pendingModelName || last?.modelName;
      const effectiveProviderName = providerName || state._pendingProviderName || last?.providerName;
      if (last?.role === "assistant") {
        msgs[msgs.length - 1] = { ...last, content: content || last.content, parts: parts || last.parts, modelName: effectiveModelName, providerName: effectiveProviderName, agentName: effectiveAgentName, durationMs, turnId, success: true as any };
      } else {
        msgs.push({ role: "assistant", content, timestamp: new Date().toISOString(), parts, modelName: effectiveModelName, providerName: effectiveProviderName, agentName: effectiveAgentName, durationMs, turnId, success: true as any });
      }
      if (wasStopped) {
        msgs.push({ role: "user", content: "<system> Stream stopped by user </system>", timestamp: new Date().toISOString() });
      }
      if (turnId != null) {
        const userIdx = msgs.length - 2;
        if (userIdx >= 0 && msgs[userIdx].role === "user") msgs[userIdx] = { ...msgs[userIdx], turnId };
      }
      if (state.sessionId) void get().loadTurns(state.sessionId);
      let updatedMessages = msgs;
      let nextAgentName: string | undefined;
      if (hasContinue) {
        updatedMessages = [...msgs, { role: "user" as const, content: hasContinue.content, timestamp: new Date().toISOString() }];
        nextAgentName = hasContinue.agentName;
      }
      return { messages: updatedMessages, streaming: !!hasContinue, stopping: false, streamingContent: "", streamingParts: [], streamingOutputTps: null, streamingTurnId: null, lastSeq: hasContinue ? 0 : state.lastSeq, _reasonIdx: 0, _pendingAgentName: nextAgentName, _pendingModelName: undefined, _pendingProviderName: undefined, _pendingDropdownAgent: undefined, _pendingContinueMessage: null, streamingStartTime: hasContinue ? Date.now() : null, retryCountdown: null };
    });
  },

  failStreaming: (error, meta) => {
    clearStreamTimeout();
    return set((state) => {
      // Guard: never mutate a committed turn. If streaming is already false, the
      // turn resolved (done) or another path settled it — a late timeout/race
      // must not overwrite the final assistant message. Category 'network'
      // timeouts are the classic late-arrival case; keep the finished turn.
      if (!state.streaming) {
        chatDebug("store", "failStreaming ignored: streaming is false (turn already settled)", { turnId: meta?.turnId });
        return {};
      }
      // Defensive: never rewrite an already-committed successful assistant
      // message even if a race left streaming true.
      const lastCommittedMsg = state.messages[state.messages.length - 1];
      if (lastCommittedMsg?.role === "assistant" && (lastCommittedMsg as any).success === true) {
        chatDebug("store", "failStreaming ignored: last assistant already success (will not rewrite)", { turnId: meta?.turnId });
        return { streaming: false, stopping: false, streamingContent: "", streamingParts: [], streamingOutputTps: null, streamingTurnId: null, lastSeq: 0, _reasonIdx: 0, _pendingContinueMessage: null, streamingStartTime: null, retryCountdown: null };
      }
      const errText = (error || "Unknown error").trim() || "Unknown error";
      const raw = meta?.rawError?.trim();
      const isCustom = meta?.errorIsCustom === true && !!raw && raw !== errText;
      const category = meta?.category;
      const errLine = `[Error: ${errText}]`;
      const msgs = [...state.messages];

      // Get streamed parts from either active streamingParts OR the last assistant message
      // (which may have been created by a previous failStreaming call).
      // This prevents losing content if failStreaming is called multiple times
      // (e.g., backend error + frontend timeout race).
      let parts: MessagePartType[] = [];
      const lastMsg = msgs[msgs.length - 1];
      if (state.streamingParts.length > 0) {
        parts = sortParts(state.streamingParts);
      } else if (lastMsg?.role === "assistant" && lastMsg.parts?.length) {
        parts = sortParts(lastMsg.parts);
      }
      // Merge the backend retry log into the matching error part(s) by errorKey.
      // If backendRetries have errorKey info, match by that; otherwise fall back
      // to the first error part (legacy behavior).
      const backendRetries = (meta?.retries ?? []).map((r) =>
        r.status === "pending" ? { ...r, status: "failed" as const } : r
      );
      if (backendRetries.length > 0) {
        // Group backend retries by their errorKey (if present)
        const retriesByKey = new Map<string, RetryEntry[]>();
        for (const r of backendRetries) {
          const key = (r as any).errorKey ?? `${r.errorCode ?? "none"}:${r.category ?? "unknown"}:${r.errorLabel}`;
          const list = retriesByKey.get(key);
          if (list) list.push(r);
          else retriesByKey.set(key, [r]);
        }
        // Merge into existing error parts by errorKey
        for (const [key, retries] of retriesByKey) {
          const idx = parts.findIndex(
            (p) => p.type === "error" && (p as any).errorKey === key,
          );
          if (idx >= 0) {
            const existing = parts[idx] as { type: "error"; retries?: RetryEntry[] };
            parts[idx] = { ...existing, retries } as any;
          } else {
            // New error part for this key
            const firstRetry = retries[0];
            parts.push({
              type: "error" as const,
              message: firstRetry.message,
              raw: firstRetry.raw,
              isCustom: firstRetry.isCustom,
              category: firstRetry.category,
              timestamp: firstRetry.errorTime,
              retries,
              providerName: state._pendingProviderName,
              errorKey: key,
            } as any);
          }
        }
      } else if (parts.some((p) => p.type === "error")) {
        // No backend retries — settle any pending retries in existing error parts
        // Also update the error part with new meta if it provides more detail (e.g., providerName)
        parts = parts.map((p) => {
          if (p.type !== "error") return p;
          const updated: typeof p = { ...p };
          // Settle pending retries
          if (updated.retries && updated.retries.length > 0) {
            updated.retries = updated.retries.map((r) =>
              r.status === "pending" ? { ...r, status: "failed" as const } : r
            );
          }
          // Enhance with new meta if available and not already set
          if (meta?.providerName && !updated.providerName) {
            updated.providerName = meta.providerName;
          }
          if (meta?.modelName && !updated.modelName) {
            updated.modelName = meta.modelName;
          }
          if (meta?.errorTime && !updated.timestamp) {
            updated.timestamp = meta.errorTime;
          }
          // Update message if the new error text is more specific
          if (meta?.category && updated.category !== meta.category && meta.category !== "network") {
            // Prefer non-network category (backend error over frontend timeout)
            updated.category = meta.category;
            updated.message = errText;
            if (isCustom && raw) updated.raw = raw;
            updated.isCustom = isCustom;
          }
          return updated;
        });
      } else {
        // No error parts at all — create one for the final error
        const errorKey = `${0}:${category ?? "unknown"}:${errText.slice(0, 50)}`;
        parts = [
          ...parts,
          {
            type: "error" as const,
            message: errText,
            raw: isCustom ? raw : undefined,
            isCustom,
            category,
            timestamp: meta?.errorTime ?? new Date().toISOString(),
            providerName: meta?.providerName || state._pendingProviderName,
            errorKey,
          } as any,
        ];
      }
      const streamed = textContentFromParts(parts);
      const content = streamed ? `${streamed}\n\n${errLine}` : errLine;
      const last = msgs[msgs.length - 1];
      const agentName = meta?.agentName || (state as any)._pendingAgentName || last?.agentName;
      const errDetail: Record<string, unknown> = { message: errText, raw: isCustom ? raw : undefined, isCustom };
      if (category) errDetail.category = category;
      const patch: Record<string, unknown> = { content, parts, modelName: meta?.modelName || last?.modelName, providerName: meta?.providerName || last?.providerName, agentName, durationMs: meta?.durationMs, turnId: meta?.turnId ?? last?.turnId, success: false, errorDetail: errDetail };
      if (meta?.status) patch.status = meta.status;
      if (last?.role === "assistant") {
        msgs[msgs.length - 1] = { ...last, ...patch } as any;
      } else {
        msgs.push({ role: "assistant", content, parts, timestamp: new Date().toISOString(), ...patch } as any);
      }
      if (meta?.turnId != null) {
        const userIdx = msgs.length - 2;
        if (userIdx >= 0 && msgs[userIdx].role === "user") msgs[userIdx] = { ...msgs[userIdx], turnId: meta.turnId };
      }
      if (state.sessionId) void get().loadTurns(state.sessionId);
      return { messages: msgs, streaming: false, stopping: false, streamingContent: "", streamingParts: [], streamingOutputTps: null, streamingTurnId: null, lastSeq: 0, _reasonIdx: 0, _pendingContinueMessage: null, streamingStartTime: null, retryCountdown: null };
    });
  },

  onToolStart: ({ toolCallId, toolName, args, parentToolCallId, seq, stepIndex }) => {
    touchStreamTimeout();
    return set((state) => {
      if (seq != null && seq <= state.lastSeq) return {};
      if (state.streamingParts.some((p) => p.type === "tool" && p.toolCallId === toolCallId)) {
        return seq != null ? { lastSeq: Math.max(state.lastSeq, seq), _partSeq: Math.max(state._partSeq, seq) } : {};
      }
      const nextSeq = seq ?? state.lastSeq + 1;
      const parts = [...state.streamingParts, { type: "tool" as const, toolCallId, toolName, status: "running" as const, args, stepIndex, _seq: nextSeq, ...(parentToolCallId ? { parentToolCallId } : {}) }];
      return { streamingParts: parts, streamingContent: textContentFromParts(parts), lastSeq: nextSeq, _partSeq: nextSeq };
    });
  },

  onToolUpdate: ({ toolCallId, status, taskId }) => {
    touchStreamTimeout();
    return set((state) => ({
      streamingParts: state.streamingParts.map((p) => p.type === "tool" && p.toolCallId === toolCallId ? { ...p, status, ...(taskId ? { taskId } : {}) } : p),
    }));
  },

  onToolEnd: ({ toolCallId, status, result, error, turnId }) => {
    touchStreamTimeout();
    return set((state) => ({
      streamingParts: state.streamingParts.map((p) => p.type === "tool" && p.toolCallId === toolCallId ? { ...p, status, result, error } : p),
      ...(turnId != null ? { streamingTurnId: turnId } : {}),
    }));
  },

  respondPermission: (toolCallId, decision, sessionId, toolName) => {
    const sid = sessionId ?? get().sessionId;
    const resolvedName = pendingPermToolNames.get(toolCallId) || toolName;
    pendingPermToolNames.delete(toolCallId);
    const approved = decision === "approve" || decision === "approve_session" || decision === "approve_workspace" || decision === "approve_global";
    set((state) => ({
      streamingParts: state.streamingParts.map((p) => p.type === "tool" && p.toolCallId === toolCallId ? { ...p, status: approved ? ("running" as const) : ("error" as const), ...(approved ? {} : { error: p.error || "Permission denied" }) } : p),
      messages: state.messages.map((m) => {
        if (!m.parts?.length) return m;
        let changed = false;
        const parts = m.parts.map((p) => {
          if (p.type !== "tool" || p.toolCallId !== toolCallId) return p;
          if (p.status !== "awaiting_permission") return p;
          changed = true;
          return { ...p, status: approved ? ("running" as const) : ("error" as const), ...(approved ? {} : { error: p.error || "Permission denied" }) };
        });
        return changed ? { ...m, parts } : m;
      }),
    }));
    wsClient.send({ type: "permission_response", sessionId: sid || "", toolCallId, decision, toolName: resolvedName });
  },

  respondSubagentConfig: (payload) => {
    wsClient.send({ type: "subagent_config_response", sessionId: payload.sessionId || get().sessionId || "", requestId: payload.requestId, action: payload.action, providerName: payload.providerName, modelName: payload.modelName, temperature: payload.temperature, thinkingEffort: payload.thinkingEffort, maxSteps: payload.maxSteps });
    set({ subagentConfigPrompt: null });
    if (payload.action === "global") {
      void import("../../stores/config").then(({ useConfigStore }) => { void useConfigStore.getState().fetch(); });
    }
  },

  respondSlotBusy: (payload) => {
    wsClient.send({ type: "slot_busy_response", sessionId: payload.sessionId || get().sessionId || "", requestId: payload.requestId, action: payload.action, pollIntervalSec: payload.pollIntervalSec, waitTimeoutSec: payload.waitTimeoutSec });
    set({ slotBusyPrompt: null });
  },

  respondAgentChange: (payload) => {
    const sendPayload: Record<string, unknown> = { type: "agent_change_response", sessionId: payload.sessionId || get().sessionId || "", requestId: payload.requestId, action: payload.action, agentName: payload.agentName };
    if (payload.action === "switch_continue" && payload.continueMessage) {
      sendPayload.continueMessage = { content: payload.continueMessage.content, agentName: payload.continueMessage.agentName };
    }
    wsClient.send(sendPayload);
    set({ agentChangePrompt: null });
    if (payload.action === "switch_continue" && payload.continueMessage) {
      set({ _pendingContinueMessage: { content: payload.continueMessage.content, agentName: payload.continueMessage.agentName }, _pendingDropdownAgent: payload.continueMessage.agentName });
    } else if (payload.action === "switch" && payload.agentName) {
      set({ _pendingDropdownAgent: payload.agentName });
    }
  },
}));
