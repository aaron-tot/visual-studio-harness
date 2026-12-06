/**
 * DictateButton
 *
 * The microphone control beside send/stop. One button, five states: it starts
 * and stops capture, shows what the engine is doing, and is the only way a
 * failed engine becomes visible in the composer.
 */

import { AlertTriangle, Loader2, Mic } from "lucide-react";
import { cn } from "../../../lib/utils";
import type { DictationController } from "../../../features/dictation/useDictation";

interface DictateButtonProps {
  controller: DictationController;
  /** Larger style for the empty-state composer. */
  large?: boolean;
  className?: string;
}

export function DictateButton({ controller, large = false, className }: DictateButtonProps) {
  const { state, pending, speech, detail, error, toggle } = controller;
  const busy = state === "starting" || state === "decoding";
  const label = describe(state, pending, speech, detail, error);
  const size = large ? "py-3 px-4" : "px-3 py-2";

  return (
    <button
      type="button"
      data-testid="dictate"
      data-state={state}
      title={label}
      aria-label={label}
      aria-pressed={state === "listening"}
      onClick={toggle}
      className={cn(
        "shrink-0 rounded-lg text-sm flex items-center gap-1.5 transition-colors border",
        size,
        tone(state),
        className,
      )}
    >
      {state === "starting" ? (
        <Loader2 size={14} className="animate-spin" />
      ) : state === "error" ? (
        <AlertTriangle size={14} />
      ) : state === "listening" ? (
        <Mic size={14} className={speech ? "animate-pulse" : undefined} />
      ) : (
        <Mic size={14} />
      )}
      {pending > 0 && <span className="text-[10px] tabular-nums opacity-80">{pending}</span>}
    </button>
  );
}

function describe(
  state: DictationController["state"],
  pending: number,
  speech: boolean,
  detail: string,
  error: string,
): string {
  switch (state) {
    case "starting":
      return "starting dictation…";
    case "listening":
      return speech ? "listening — speak" : "listening — click to stop";
    case "decoding":
      return pending > 0 ? `transcribing ${pending} utterance(s)` : "transcribing…";
    case "error":
      return error || "dictation failed — click to retry";
    default:
      return detail ? `dictate (${detail})` : "dictate";
  }
}

function tone(state: DictationController["state"]): string {
  switch (state) {
    case "listening":
      return "border-red-500/60 bg-red-600/20 text-red-300 hover:bg-red-600/30";
    case "decoding":
    case "starting":
      return "border-amber-500/50 bg-amber-500/10 text-amber-300";
    case "error":
      return "border-red-500/70 bg-red-600/10 text-red-400 hover:bg-red-600/20";
    default:
      return "border-zinc-700 bg-zinc-800 text-zinc-300 hover:bg-zinc-700 hover:text-white";
  }
}
