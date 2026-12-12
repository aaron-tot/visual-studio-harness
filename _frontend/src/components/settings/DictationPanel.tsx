import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Check } from "lucide-react";
import type { DictationConfig, DictationDevice, DictationModel, DictationStatus } from "@shared/types";
import { useConfigStore } from "../../stores/config";
import {
  getStatus,
  listDevices,
  listModels,
  preloadModel,
  probeEngine,
  unloadModel,
} from "../../features/dictation/api";
import { DictationAdvanced } from "./DictationAdvanced";
import { DictationStatusCard } from "./DictationStatusCard";
import { NUMBER_FIELDS, NumberInput, Row, Select, Toggle, buttonClass } from "./dictation-controls";

/**
 * Settings → Dictation.
 *
 * The engine is a child process driven entirely by this section: every field is
 * written to the config, and the backend restarts the child when a flag
 * changes. Nothing is guessed — a blank engine path or a failed probe says so
 * instead of quietly doing something else.
 */
export function DictationPanel() {
  const config = useConfigStore((s) => s.config);
  const update = useConfigStore((s) => s.update);
  const dictation = config.dictation;

  const [status, setStatus] = useState<DictationStatus | null>(null);
  const [models, setModels] = useState<DictationModel[]>([]);
  const [devices, setDevices] = useState<DictationDevice[]>([]);
  const [probe, setProbe] = useState<{ ok: boolean; text: string } | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [statusError, setStatusError] = useState("");

  const patch = useCallback(
    (changes: Partial<DictationConfig>) => {
      void update({ ...config, dictation: { ...dictation, ...changes } });
    },
    [config, dictation, update],
  );

  useEffect(() => {
    const tick = () => {
      void getStatus()
        .then((next) => {
          setStatus(next);
          setStatusError("");
        })
        .catch((failure: Error) => setStatusError(failure.message));
    };
    tick();
    const timer = setInterval(tick, 2000);
    return () => clearInterval(timer);
  }, []);

  const refreshLists = useCallback(async () => {
    try {
      setModels(await listModels());
      setDevices(await listDevices());
    } catch (failure) {
      setStatusError(String(failure));
    }
  }, []);

  const validate = useCallback(async () => {
    setProbe({ ok: false, text: "validating…" });
    try {
      const report = await probeEngine(dictation.enginePath);
      setProbe({
        ok: true,
        text: `vox ${report.version} · ${report.engine}:${report.model} · model ${
          report.modelInstalled ? "installed" : "downloads on first use"
        }`,
      });
      void refreshLists();
    } catch (failure) {
      setProbe({ ok: false, text: String(failure) });
    }
  }, [dictation.enginePath, refreshLists]);

  const hotkey = config.keybindings?.["dictation.toggle"] ?? "Alt+Shift+D";

  return (
    <div className="space-y-5 text-sm">
      <DictationStatusCard
        status={status}
        error={statusError}
        onPreload={preloadModel}
        onUnload={unloadModel}
      />

      <Row label="Enabled" hint="show the mic button in the composer">
        <Toggle checked={dictation.enabled} onChange={(enabled) => patch({ enabled })} />
      </Row>

      <Row
        label="Stop listening when I send"
        hint="off: dictation keeps listening and later speech lands in the empty composer"
      >
        <Toggle checked={dictation.stopOnSend} onChange={(stopOnSend) => patch({ stopOnSend })} />
      </Row>

      <Row
        label="Always ready"
        hint="keep the model in RAM so dictation starts instantly; off frees it after the idle window"
      >
        <Toggle checked={dictation.alwaysReady} onChange={(alwaysReady) => patch({ alwaysReady })} />
      </Row>

      {!dictation.alwaysReady && (
        <Row label="Idle exit (s)" hint="the engine process exits after this long unused">
          <NumberInput
            value={dictation.idleExitSeconds}
            step={30}
            onChange={(idleExitSeconds) => patch({ idleExitSeconds })}
          />
        </Row>
      )}

      <Row label="Hotkey" hint="starts and stops dictation exactly like the mic button; rebind it under General → Keyboard Shortcuts">
        <code className="text-xs text-zinc-300 bg-zinc-800 px-2 py-1 rounded">{hotkey}</code>
      </Row>

      <div className="space-y-2">
        <div className="text-xs text-zinc-300">Engine path</div>
        <div className="flex gap-2">
          <input
            value={dictation.enginePath}
            onChange={(event) => patch({ enginePath: event.target.value })}
            placeholder="/path/to/vox"
            className="flex-1 rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-xs text-zinc-100"
          />
          <button type="button" onClick={() => void validate()} className={buttonClass}>
            Validate
          </button>
        </div>
        {probe && (
          <div className={probe.ok ? "text-xs text-emerald-400 flex gap-1.5" : "text-xs text-red-400 flex gap-1.5"}>
            {probe.ok ? <Check size={12} /> : <AlertTriangle size={12} />}
            {probe.text}
          </div>
        )}
      </div>

      <Row label="Engine">
        <Select
          value={dictation.engine}
          options={[
            { value: "parakeet", label: "parakeet" },
            { value: "whisper", label: "whisper" },
          ]}
          onChange={(engine) => patch({ engine: engine as DictationConfig["engine"] })}
        />
      </Row>

      <Row label="Model">
        <Select
          value={dictation.model}
          options={
            models.length > 0
              ? models.map((model) => ({
                  value: model.id,
                  label: `${model.id}${model.installed ? "" : " (not installed)"}`,
                }))
              : [{ value: dictation.model, label: dictation.model }]
          }
          onChange={(model) => patch({ model })}
        />
      </Row>

      <Row label="Device">
        <Select
          value={dictation.device}
          options={[
            { value: "cuda", label: "cuda" },
            { value: "cpu", label: "cpu" },
          ]}
          onChange={(device) => patch({ device: device as DictationConfig["device"] })}
        />
      </Row>

      <Row label="Language" hint='"" autodetects'>
        <input
          value={dictation.language}
          onChange={(event) => patch({ language: event.target.value })}
          className="w-24 rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-1.5 text-xs text-zinc-100"
        />
      </Row>

      <Row label="Microphone">
        <select
          value={dictation.inputDevice}
          onChange={(event) => patch({ inputDevice: event.target.value })}
          onFocus={() => void refreshLists()}
          className="rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-1.5 text-xs text-zinc-100 max-w-[18rem]"
        >
          <option value={dictation.inputDevice}>{dictation.inputDevice}</option>
          {devices
            .filter((device) => device.name !== dictation.inputDevice)
            .map((device) => (
              <option key={device.name} value={device.name}>
                {device.label}
              </option>
            ))}
        </select>
      </Row>

      {NUMBER_FIELDS.map((field) => (
        <Row key={field.key} label={field.label} hint={field.hint}>
          <NumberInput
            value={dictation[field.key]}
            step={field.step}
            onChange={(value) => patch({ [field.key]: value } as Partial<DictationConfig>)}
          />
        </Row>
      ))}

      <button
        type="button"
        onClick={() => setAdvanced((open) => !open)}
        className="text-xs text-zinc-400 hover:text-zinc-200"
      >
        {advanced ? "Hide advanced" : "Advanced"}
      </button>

      {advanced && <DictationAdvanced dictation={dictation} patch={patch} />}
    </div>
  );
}
