/**
 * Small form primitives shared by the dictation settings sections.
 */

import type { ReactNode } from "react";

export const buttonClass = "text-xs px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 flex items-center gap-1";

export function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <div className="text-xs text-zinc-300">{label}</div>
        {hint && <div className="text-[11px] text-zinc-600">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

export function Toggle({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={checked ? "w-9 h-5 rounded-full bg-emerald-600 relative" : "w-9 h-5 rounded-full bg-zinc-700 relative"}
    >
      <span
        className={checked ? "absolute top-0.5 left-4.5 w-4 h-4 rounded-full bg-white" : "absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-zinc-300"}
      />
    </button>
  );
}

export function NumberInput({ value, step, onChange }: { value: number; step: number; onChange: (value: number) => void }) {
  return (
    <input
      type="number"
      value={value}
      step={step}
      onChange={(event) => {
        const parsed = Number(event.target.value);
        if (!Number.isNaN(parsed)) onChange(parsed);
      }}
      className="w-24 rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-1.5 text-xs text-zinc-100"
    />
  );
}

export function Select({
  value,
  options,
  onChange,
}: {
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <select
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-1.5 text-xs text-zinc-100"
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

export type NumericKey =
  | "decodeWorkers"
  | "silenceTimeoutS"
  | "minUtteranceS"
  | "maxUtteranceS"
  | "rmsThreshold"
  | "noiseGateFactor"
  | "noiseWindowS"
  | "port"
  | "beamSize"
  | "sampleRate"
  | "channels"
  | "blocksize"
  | "idleExitSeconds"
  | "vadBatchSize"
  | "vadThreshold"
  | "vadMinSilenceMs"
  | "vadSpeechPadMs"
  | "vadMaxSpeechS";

export const NUMBER_FIELDS: { key: NumericKey; label: string; step: number; hint: string }[] = [
  { key: "decodeWorkers", label: "Decode workers", step: 1, hint: "utterances transcribed at once" },
  { key: "silenceTimeoutS", label: "Silence timeout (s)", step: 0.05, hint: "pause that ends an utterance" },
  { key: "minUtteranceS", label: "Min utterance (s)", step: 0.05, hint: "shorter clips are dropped" },
  { key: "maxUtteranceS", label: "Max utterance (s)", step: 1, hint: "forced cut for long speech" },
  { key: "rmsThreshold", label: "RMS threshold", step: 0.001, hint: "speech gate floor" },
  { key: "noiseGateFactor", label: "Noise gate factor", step: 0.1, hint: "gate above the noise floor" },
  { key: "noiseWindowS", label: "Noise window (s)", step: 0.5, hint: "how fast the floor adapts" },
];
