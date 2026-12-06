/**
 * Live engine state for Settings → Dictation: what the child is doing, its pid,
 * the last two latencies, and the reason when it is not healthy.
 */

import { useState } from "react";
import { AlertTriangle, Loader2, RefreshCw, X } from "lucide-react";
import type { DictationStatus } from "@shared/types";
import { buttonClass } from "./dictation-controls";

export function DictationStatusCard({
  status,
  error,
  onPreload,
  onUnload,
}: {
  status: DictationStatus | null;
  error: string;
  onPreload: () => Promise<unknown>;
  onUnload: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const run = (action: () => Promise<unknown>) => {
    setBusy(true);
    void action()
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 space-y-1.5">
      <div className="flex items-center gap-2 text-xs">
        <span className={status?.state === "failed" ? "text-red-400" : "text-zinc-300"}>
          {status ? `${status.state}${status.modelLoaded ? " · model loaded" : ""}` : "checking engine…"}
        </span>
        {status?.pid && <span className="text-zinc-600">pid {status.pid}</span>}
        <div className="ml-auto flex gap-2">
          <button type="button" disabled={busy} onClick={() => run(onPreload)} className={buttonClass}>
            {busy ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />} Load model
          </button>
          <button type="button" disabled={busy} onClick={() => run(onUnload)} className={buttonClass}>
            <X size={11} /> Unload
          </button>
        </div>
      </div>
      {status?.detail && <div className="text-[11px] text-zinc-500">{status.detail}</div>}
      {status && (status.timing.startMs !== null || status.timing.finalMs !== null) && (
        <div className="text-[11px] text-zinc-600">
          last start {status.timing.startMs ?? "—"} ms · last final {status.timing.finalMs ?? "—"} ms
        </div>
      )}
      {(status?.error || error) && (
        <div className="text-[11px] text-red-400 flex gap-1.5">
          <AlertTriangle size={12} /> {status?.error || error}
        </div>
      )}
    </div>
  );
}
