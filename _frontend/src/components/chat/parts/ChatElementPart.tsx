import { useEffect, useMemo, useState } from "react";
import { ExternalLink } from "lucide-react";
import { SandboxedFrame } from "../markdown/SandboxedFrame";
import {
  createElementSnapshot,
  renderCustomElement,
  snapshotUrl,
  type RenderResponse,
} from "../../../features/custom-chat-elements/api";
import type { CustomElementScope } from "@shared/types/custom-chat-elements";

interface ChatElementPartProps {
  name: string;
  scope?: CustomElementScope;
  data?: unknown;
  dataFile?: string;
  /** Workspace root — required to resolve project-scoped elements server-side. */
  workspaceRoot: string;
  sessionId?: string;
  /** True while the tool call is still running — holds off the render request. */
  pending?: boolean;
}

type RenderState =
  | { status: "loading" }
  | { status: "ready"; render: RenderResponse }
  | { status: "error"; message: string };

/** Dedupes identical renders across re-mounts of the same message part. */
const renderCache = new Map<string, Promise<RenderResponse>>();

function cacheKey(name: string, body: Record<string, unknown>): string {
  return JSON.stringify([name, body]);
}

/**
 * Inline render for a completed `custom_chat_element` render call: the
 * sandboxed element page, an optional data view, and a standalone tab button.
 */
export function ChatElementPart({
  name,
  scope,
  data,
  dataFile,
  workspaceRoot,
  sessionId,
  pending,
}: ChatElementPartProps) {
  const [state, setState] = useState<RenderState>({ status: "loading" });
  const [showData, setShowData] = useState(false);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  const body = useMemo(
    () => ({ scope, data, dataFile, workspaceRoot, sessionId: sessionId ?? undefined }),
    [scope, data, dataFile, workspaceRoot, sessionId],
  );

  useEffect(() => {
    if (pending) return;
    let cancelled = false;
    setState({ status: "loading" });
    const key = cacheKey(name, body);
    let inflight = renderCache.get(key);
    if (!inflight) {
      inflight = renderCustomElement(name, body);
      renderCache.set(key, inflight);
      inflight.catch(() => renderCache.delete(key));
    }
    inflight.then(
      (render) => {
        if (!cancelled) setState({ status: "ready", render });
      },
      (err: unknown) => {
        if (!cancelled) {
          setState({ status: "error", message: err instanceof Error ? err.message : String(err) });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [name, body, pending]);

  const openStandalone = async () => {
    if (opening) return;
    setOpening(true);
    setOpenError(null);
    try {
      const { id } = await createElementSnapshot(name, body);
      window.open(snapshotUrl(id), "_blank", "noopener,noreferrer");
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : String(err));
    } finally {
      setOpening(false);
    }
  };

  const title = state.status === "ready" ? state.render.title : name;
  const version = state.status === "ready" ? state.render.version : null;

  return (
    <div
      data-custom-chat-element
      className="my-2 overflow-hidden rounded-md border border-zinc-700 bg-zinc-950"
    >
      <div className="flex items-center gap-2 border-b border-zinc-800 bg-zinc-900/60 px-2.5 py-1.5">
        <span className="truncate text-[11px] font-medium text-zinc-300">{title}</span>
        <span className="rounded bg-zinc-800/80 px-1 py-0.5 text-[9px] uppercase tracking-wide text-zinc-500">
          custom element
        </span>
        {version !== null && (
          <span className="text-[10px] text-zinc-600">v{version}</span>
        )}
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowData((v) => !v)}
            aria-pressed={showData}
            className={`rounded px-1.5 py-0.5 text-[11px] transition-colors ${
              showData ? "bg-zinc-800 text-zinc-200" : "text-zinc-500 hover:text-zinc-300"
            }`}
          >
            Data
          </button>
          <button
            type="button"
            onClick={openStandalone}
            disabled={state.status !== "ready" || opening}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-500 transition-colors hover:text-zinc-300 disabled:opacity-25"
          >
            Open
            <ExternalLink size={11} />
          </button>
        </div>
      </div>

      {state.status === "loading" && (
        <div className="px-3 py-2 text-[11px] text-zinc-600">Rendering {name}…</div>
      )}

      {state.status === "error" && (
        <div className="px-3 py-2 text-[11px] text-red-400">
          {name}: {state.message}
        </div>
      )}

      {openError && (
        <div className="border-t border-zinc-800 px-3 py-1.5 text-[11px] text-red-400">{openError}</div>
      )}

      {showData && (
        <pre className="max-h-64 overflow-auto border-b border-zinc-800 bg-zinc-950 p-3 text-[11px] leading-relaxed text-zinc-400">
          {dataFile
            ? `dataFile: ${dataFile}`
            : JSON.stringify(data ?? null, null, 2)}
        </pre>
      )}

      {state.status === "ready" && (
        <SandboxedFrame srcDoc={state.render.html} title={`${title} (custom element)`} />
      )}
    </div>
  );
}
