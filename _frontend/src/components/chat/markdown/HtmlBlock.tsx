import { useMemo, useState } from "react";
import { buildSrcDoc } from "./html-preview-srcdoc";
import { SandboxedFrame } from "./SandboxedFrame";

type Mode = "preview" | "code";

interface HtmlBlockProps {
  html: string;
}

const MODES: { id: Mode; label: string }[] = [
  { id: "preview", label: "Preview" },
  { id: "code", label: "Code" },
];

/**
 * Inline live preview for a ```html fence: a sandboxed, opaque-origin iframe
 * that reports its content height, with a toggle back to the raw source.
 */
export function HtmlBlock({ html }: HtmlBlockProps) {
  const [mode, setMode] = useState<Mode>("preview");
  const srcDoc = useMemo(() => buildSrcDoc(html), [html]);

  return (
    <div
      data-html-block
      className="my-2 overflow-hidden rounded-md border border-zinc-700 bg-zinc-950"
    >
      <div className="flex items-center gap-2 border-b border-zinc-800 bg-zinc-900/60 px-2.5 py-1.5">
        <span className="text-[11px] font-medium uppercase tracking-wide text-zinc-500">
          HTML preview
        </span>
        <div className="ml-auto flex items-center gap-1">
          {MODES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => setMode(entry.id)}
              aria-pressed={mode === entry.id}
              className={`rounded px-1.5 py-0.5 text-[11px] transition-colors ${
                mode === entry.id
                  ? "bg-zinc-800 text-zinc-200"
                  : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>

      {mode === "preview" ? (
        <SandboxedFrame srcDoc={srcDoc} title="HTML preview" />
      ) : (
        <pre className="my-0 overflow-x-auto border-0 bg-zinc-950 p-3 text-[12px] leading-relaxed">
          <code className="font-mono text-zinc-200">{html}</code>
        </pre>
      )}
    </div>
  );
}
