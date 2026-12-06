/**
 * Settings → Dictation → Advanced: the engine values most people never touch.
 * Collapsed by default so the panel stays about model, microphone and latency.
 */

import type { DictationConfig } from "@shared/types";
import { NumberInput, Row, Select, Toggle } from "./dictation-controls";

interface Props {
  dictation: DictationConfig;
  patch: (changes: Partial<DictationConfig>) => void;
}

export function DictationAdvanced({ dictation, patch }: Props) {
  return (
    <div className="space-y-4 border-l border-zinc-800 pl-3">
      <Row label="Port" hint="loopback port the engine binds">
        <NumberInput value={dictation.port} step={1} onChange={(port) => patch({ port })} />
      </Row>
      <Row label="Cache dir" hint="models and the engine log">
        <input
          value={dictation.cacheDir}
          onChange={(event) => patch({ cacheDir: event.target.value })}
          className="w-64 rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-1.5 text-xs text-zinc-100"
        />
      </Row>
      <Row label="Quantization">
        <Select
          value={dictation.quantization}
          options={[
            { value: "int8", label: "int8" },
            { value: "fp32", label: "fp32" },
          ]}
          onChange={(quantization) => patch({ quantization: quantization as DictationConfig["quantization"] })}
        />
      </Row>
      <Row label="Voice commands" hint="spoken punctuation, new lines, delete-that">
        <Toggle checked={dictation.voiceCommands} onChange={(voiceCommands) => patch({ voiceCommands })} />
      </Row>
    </div>
  );
}
