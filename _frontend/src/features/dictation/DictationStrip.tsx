/**
 * DictationStrip
 *
 * The one-line status above the composer while dictation is live. The copy is
 * the session's own words, so a cold model load says "loading …" instead of
 * claiming to listen. Interim words never appear here — the engines decode whole
 * utterances, so there is nothing partial to show.
 */

import type { DictationController } from "./state";

export function DictationStrip({ controller }: { controller: DictationController }) {
  const { state, strip, speech } = controller;
  if (!strip || (state !== "starting" && state !== "listening" && state !== "decoding" && state !== "error")) {
    return null;
  }
  const dot =
    state === "error"
      ? "inline-block w-1.5 h-1.5 rounded-full bg-red-500"
      : state === "listening" && speech
        ? "inline-block w-1.5 h-1.5 rounded-full bg-red-400 animate-pulse"
        : actionDot(state);
  return (
    <div
      data-testid="dictation-strip"
      data-state={state}
      className={
        state === "error"
          ? "flex items-center gap-1.5 px-1 pb-1 text-[10px] text-red-400"
          : "flex items-center gap-1.5 px-1 pb-1 text-[10px] text-zinc-400"
      }
    >
      <span className={dot} />
      {strip}
    </div>
  );
}

function actionDot(state: DictationController["state"]): string {
  if (state === "starting" || state === "decoding") {
    return "inline-block w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse";
  }
  return "inline-block w-1.5 h-1.5 rounded-full bg-zinc-600";
}
