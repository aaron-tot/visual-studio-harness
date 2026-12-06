/**
 * DictationStrip
 *
 * The one-line state readout above the composer while dictation is live. It
 * reports what the engine is doing (hearing you, transcribing N utterances) —
 * never interim words: the engines decode whole utterances, so there is nothing
 * partial to show.
 */

import type { DictationController } from "./useDictation";

export function DictationStrip({ controller }: { controller: DictationController }) {
  const { state, pending, speech } = controller;
  if (state !== "listening" && state !== "decoding") return null;
  return (
    <div data-testid="dictation-strip" className="flex items-center gap-1.5 px-1 pb-1 text-[10px] text-zinc-400">
      <span
        className={
          speech
            ? "inline-block w-1.5 h-1.5 rounded-full bg-red-400 animate-pulse"
            : "inline-block w-1.5 h-1.5 rounded-full bg-zinc-600"
        }
      />
      {state === "listening"
        ? speech
          ? "hearing you…"
          : "listening — speak, or click the mic to stop"
        : pending > 0
          ? `transcribing ${pending} utterance${pending === 1 ? "" : "s"}…`
          : "transcribing…"}
    </div>
  );
}
