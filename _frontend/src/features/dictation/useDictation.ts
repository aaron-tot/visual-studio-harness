import { useCallback, useEffect, useRef, useState } from "react";
import type { DictationFinal, DictationSession } from "@shared/types";
import { useChatStore } from "../chat";
import { useToastStore } from "../../stores/toast";
import { getSessionDraftInput, putSessionDraftInput } from "../../lib/api";
import {
  DictationRequestError,
  beaconStop,
  getSession,
  startSession,
  stopSession,
} from "./api";
import { fitToContext, insertAtCaret, renderActions } from "./insert";

/**
 * Dictation for the chat composer.
 *
 * The engine records and decodes; this hook owns the session, polls its
 * snapshots, and inserts each final at the caret of the live textarea. Speech
 * belongs to the composer that was open when dictation started: if the user
 * switches conversation mid-dictation, the remaining text is written to that
 * conversation's draft instead of the new one.
 */

export type DictationUi = "off" | "starting" | "listening" | "decoding" | "error";

const POLL_MS = 500;
const NEW_CHAT_DRAFT_KEY = "VISUAL STUDIO HARNESS.newChatDraft";
const TEXTAREA_SELECTOR = "[data-chat-textarea]";

interface Owner {
  sessionId: string | null;
}

export interface DictationController {
  state: DictationUi;
  enabled: boolean;
  pending: number;
  speech: boolean;
  detail: string;
  error: string;
  toggle: () => void;
}

export function useDictation(enabled: boolean): DictationController {
  const sessionId = useChatStore((s) => s.sessionId);
  const [state, setState] = useState<DictationUi>("off");
  const [pending, setPending] = useState(0);
  const [speech, setSpeech] = useState(false);
  const [detail, setDetail] = useState("");
  const [error, setError] = useState("");

  const sessionRef = useRef<string | null>(null);
  const ownerRef = useRef<Owner>({ sessionId: null });
  const appliedRef = useRef(0);
  const lastTextRef = useRef("");
  const routeOnlyRef = useRef(false);
  const busyRef = useRef(false);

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

  const applyFinal = useCallback((final: DictationFinal) => {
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
    if (result.stop) setState("decoding");
  }, [routeToOwnerDraft]);

  const consume = useCallback(
    (session: DictationSession) => {
      for (let index = appliedRef.current; index < session.finals.length; index += 1) {
        applyFinal(session.finals[index]);
      }
      appliedRef.current = Math.max(appliedRef.current, session.finals.length);
      setPending(session.pending);
      setSpeech(session.speech);
      setDetail(session.detail);
    },
    [applyFinal],
  );

  const finish = useCallback((message?: string) => {
    sessionRef.current = null;
    appliedRef.current = 0;
    lastTextRef.current = "";
    routeOnlyRef.current = false;
    busyRef.current = false;
    setPending(0);
    setSpeech(false);
    setState("off");
    if (message) useToastStore.getState().notify(message);
  }, []);

  const beginStop = useCallback(async () => {
    const id = sessionRef.current;
    if (!id) {
      finish();
      return;
    }
    setState("decoding");
    try {
      const session = await stopSession(id);
      consume(session);
      finish(routeOnlyRef.current ? "dictation stopped — text kept in the previous draft" : undefined);
    } catch (failure) {
      setError(String(failure));
      setState("error");
      finish();
    }
  }, [consume, finish]);

  const start = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setError("");
    setState("starting");
    ownerRef.current = { sessionId: useChatStore.getState().sessionId };
    routeOnlyRef.current = false;
    appliedRef.current = 0;
    try {
      const session = await startSession();
      sessionRef.current = session.sessionId;
      setState("listening");
    } catch (failure) {
      busyRef.current = false;
      const message =
        failure instanceof DictationRequestError
          ? failure.status === 409 && failure.code === "session_busy"
            ? "dictation is already running in another tab"
            : failure.message
          : String(failure);
      setError(message);
      setState("error");
      useToastStore.getState().notify(message);
    }
  }, []);

  const toggle = useCallback(() => {
    if (state === "listening" || state === "starting") void beginStop();
    else if (state === "off" || state === "error") void start();
  }, [beginStop, start, state]);

  // Poll the session while dictation is live.
  useEffect(() => {
    const id = sessionRef.current;
    if (!id || state === "off" || state === "error") return;
    let cancelled = false;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const session = await getSession(id);
          if (cancelled) return;
          consume(session);
          if (session.state === "closed" || session.state === "failed") {
            finish(routeOnlyRef.current ? "dictation stopped — text kept in the previous draft" : undefined);
          } else if (session.state === "draining" && state === "listening") {
            setState("decoding");
          }
        } catch (failure) {
          if (!cancelled) {
            setError(String(failure));
            setState("error");
            finish();
          }
        }
      })();
    }, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [consume, finish, state]);

  // A conversation switch ends capture; the rest of the text goes to the owner.
  useEffect(() => {
    const owner = ownerRef.current;
    if (!sessionRef.current) return;
    if (owner.sessionId === sessionId) return;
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

  return { state, enabled, pending, speech, detail, error, toggle };
}
