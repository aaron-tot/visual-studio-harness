import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DictationFinal, DictationSession } from "@shared/types";
import { useChatStore } from "../chat";
import { useToastStore } from "../../stores/toast";
import { getSessionDraftInput, putSessionDraftInput } from "../../lib/api";
import { DictationRequestError, beaconStop, getSession, startSession, stopSession } from "./api";
import { fitToContext, insertAtCaret, renderActions } from "./insert";
import { IDLE_TITLE, describeSession, type DictationController, type DictationUi } from "./state";

/**
 * Dictation for the chat composer.
 *
 * The engine records and decodes; this hook owns the session, polls its
 * snapshots, and inserts each final at the caret of the live textarea. The UI
 * state is always derived from the last snapshot: a cold model load reports
 * `starting` until capture is genuinely open, so the composer never claims to
 * be listening while it is still loading.
 *
 * Speech belongs to the composer that was open when dictation started: if the
 * user switches conversation mid-dictation, the remaining text is written to
 * that conversation's draft instead of the new one.
 */

export type { DictationController, DictationUi };

const POLL_MS = 500;
const NEW_CHAT_DRAFT_KEY = "VISUAL STUDIO HARNESS.newChatDraft";
const TEXTAREA_SELECTOR = "[data-chat-textarea]";

interface Owner {
  sessionId: string | null;
}

export function useDictation(enabled: boolean): DictationController {
  const sessionId = useChatStore((s) => s.sessionId);
  const [session, setSession] = useState<DictationSession | null>(null);
  const [failure, setFailure] = useState("");

  const sessionRef = useRef<string | null>(null);
  const ownerRef = useRef<Owner>({ sessionId: null });
  const appliedRef = useRef(0);
  const lastTextRef = useRef("");
  const routeOnlyRef = useRef(false);
  const busyRef = useRef(false);

  const view = useMemo(() => describeSession(session), [session]);
  const state: DictationUi = failure ? "error" : view.ui;

  const routeToOwnerDraft = useCallback(async (finals: DictationFinal[]) => {
    const text = finals.map((final) => renderActions(final.actions).text).join("").trim();
    if (!text) return;
    const owner = ownerRef.current;
    if (owner.sessionId) {
      const { draft } = await getSessionDraftInput(owner.sessionId);
      await putSessionDraftInput(owner.sessionId, fitToContext(draft ?? "", text));
    } else {
      const draft = localStorage.getItem(NEW_CHAT_DRAFT_KEY) ?? "";
      localStorage.setItem(NEW_CHAT_DRAFT_KEY, fitToContext(draft, text));
    }
  }, []);

  const applyFinal = useCallback(
    (final: DictationFinal) => {
      const chat = useChatStore.getState();
      if (routeOnlyRef.current || chat.sessionId !== ownerRef.current.sessionId) {
        void routeToOwnerDraft([final]);
        return;
      }
      const element = document.querySelector<HTMLTextAreaElement>(TEXTAREA_SELECTOR);
      if (!element) {
        void routeToOwnerDraft([final]);
        return;
      }
      const caret = element.selectionStart ?? element.value.length;
      const result = insertAtCaret(element.value, caret, final.actions, lastTextRef.current);
      lastTextRef.current = result.inserted;
      chat.stageChatInput(result.value);
      requestAnimationFrame(() => {
        if (!element.isConnected) return;
        element.focus();
        element.setSelectionRange(result.caret, result.caret);
      });
    },
    [routeToOwnerDraft],
  );

  const consume = useCallback(
    (next: DictationSession) => {
      for (let index = appliedRef.current; index < next.finals.length; index += 1) {
        applyFinal(next.finals[index]);
      }
      appliedRef.current = Math.max(appliedRef.current, next.finals.length);
      setSession(next);
    },
    [applyFinal],
  );

  const finish = useCallback((message?: string) => {
    sessionRef.current = null;
    appliedRef.current = 0;
    lastTextRef.current = "";
    routeOnlyRef.current = false;
    busyRef.current = false;
    setSession(null);
    if (message) useToastStore.getState().notify(message);
  }, []);

  const poll = useCallback(
    async (id: string) => {
      try {
        const next = await getSession(id);
        if (sessionRef.current !== id) return;
        consume(next);
        if (next.state === "closed" || next.state === "failed") {
          finish(routeOnlyRef.current ? "dictation stopped — text kept in the previous draft" : undefined);
        }
      } catch (error) {
        setFailure(String(error));
        finish();
      }
    },
    [consume, finish],
  );

  const beginStop = useCallback(async () => {
    const id = sessionRef.current;
    if (!id) {
      finish();
      return;
    }
    try {
      const stopped = await stopSession(id);
      if (sessionRef.current === id) consume(stopped);
      finish(routeOnlyRef.current ? "dictation stopped — text kept in the previous draft" : undefined);
    } catch (error) {
      setFailure(String(error));
      finish();
    }
  }, [consume, finish]);

  const start = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setFailure("");
    ownerRef.current = { sessionId: useChatStore.getState().sessionId };
    routeOnlyRef.current = false;
    appliedRef.current = 0;
    try {
      const started = await startSession();
      sessionRef.current = started.sessionId;
      setSession(started);
      void poll(started.sessionId);
    } catch (error) {
      busyRef.current = false;
      const message =
        error instanceof DictationRequestError
          ? error.status === 409 && error.code === "session_busy"
            ? "dictation is already running in another tab"
            : error.message
          : String(error);
      setFailure(message);
      useToastStore.getState().notify(message);
    }
  }, [poll]);

  const toggle = useCallback(() => {
    if (state === "listening" || state === "starting" || state === "decoding") void beginStop();
    else void start();
  }, [beginStop, start, state]);

  // Poll while a session exists.
  useEffect(() => {
    const id = sessionRef.current;
    if (!id) return;
    const timer = setInterval(() => void poll(id), POLL_MS);
    return () => clearInterval(timer);
  }, [poll, session?.sessionId, session?.state, state]);

  // A conversation switch ends capture; the rest of the text goes to the owner.
  useEffect(() => {
    if (!sessionRef.current) return;
    if (ownerRef.current.sessionId === sessionId) return;
    routeOnlyRef.current = true;
    void beginStop();
  }, [sessionId, beginStop]);

  useEffect(() => {
    if (!enabled && sessionRef.current) void beginStop();
  }, [enabled, beginStop]);

  useEffect(() => {
    const unload = () => {
      const id = sessionRef.current;
      if (id) beaconStop(id);
    };
    window.addEventListener("beforeunload", unload);
    return () => {
      window.removeEventListener("beforeunload", unload);
      unload();
    };
  }, []);

  return {
    state,
    enabled,
    pending: session?.pending ?? 0,
    speech: session?.speech ?? false,
    detail: session?.detail ?? "",
    error: failure || session?.error || "",
    strip: state === "error" ? failure || session?.error || null : view.strip,
    title: state === "error" ? (failure ? `${failure} — click to retry` : view.title) : view.title,
    toggle,
    stop: () => void beginStop(),
  };
}
