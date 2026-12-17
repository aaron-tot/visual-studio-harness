import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { useChatStore } from "../../stores/chat";
import { CustomElementEditor } from "./CustomElementEditor";
import {
  clearElementRenderCache,
  deleteCustomElement,
  listCustomElements,
  saveCustomElement,
} from "../../features/custom-chat-elements/api";
import type {
  CustomElementEntry,
  CustomElementScope,
} from "@shared/types/custom-chat-elements";

interface Props {
  sessionId?: string;
}

const STARTER_HTML = `<style>
  .card { border: 1px solid #3f3f46; border-radius: 8px; padding: 12px; }
  h2 { margin: 0 0 8px; font-size: 14px; color: #e4e4e7; }
</style>
<div class="card">
  <h2 id="title"></h2>
  <div id="body"></div>
</div>
<script>
  const d = window.__DATA__ || {};
  document.getElementById('title').textContent = d.title || window.__ELEMENT__.name;
  document.getElementById('body').textContent = d.text || '';
</script>`;

const SCOPE_LABEL: Record<CustomElementScope, string> = {
  project: "workspace",
  session: "session",
  global: "global",
};

export function CustomElementsPanel({ sessionId }: Props) {
  const workspaceRoot = useChatStore((s) => s.workspaceRoot);
  const [elements, setElements] = useState<CustomElementEntry[]>([]);
  const [selected, setSelected] = useState<{ name: string; scope: CustomElementScope } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      setElements(await listCustomElements({ workspaceRoot, sessionId }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [workspaceRoot, sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  const onCreate = async () => {
    const name = window.prompt("Element name (lowercase, digits, hyphens):")?.trim();
    if (!name) return;
    try {
      setError(null);
      await saveCustomElement({
        name,
        scope: "project",
        workspaceRoot,
        sessionId,
        title: name,
        description: "",
        html: STARTER_HTML,
      });
      clearElementRenderCache();
      await load();
      setSelected({ name, scope: "project" });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const onDelete = async (entry: CustomElementEntry) => {
    if (!window.confirm(`Delete custom element "${entry.name}" (${SCOPE_LABEL[entry.scope]})?`)) return;
    try {
      setError(null);
      await deleteCustomElement(entry.name, {
        scope: entry.scope,
        workspaceRoot,
        sessionId,
      });
      clearElementRenderCache();
      if (selected?.name === entry.name) setSelected(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="h-full flex overflow-hidden">
      <div className="w-64 border-r border-zinc-800 flex flex-col overflow-clip">
        <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2">
          <span className="text-[11px] uppercase tracking-wide text-zinc-500">Custom chat elements</span>
          <button
            type="button"
            onClick={onCreate}
            title="New element"
            className="rounded p-1 text-zinc-500 hover:text-zinc-200"
          >
            <Plus size={14} />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">
          {elements.length === 0 && (
            <p className="px-1 py-2 text-[11px] text-zinc-600">
              No custom chat elements yet. Agents create them with the custom_chat_element tool.
            </p>
          )}
          {elements.map((entry) => {
            const active = selected?.name === entry.name && selected.scope === entry.scope;
            return (
              <div
                key={`${entry.scope}:${entry.name}`}
                className={`group flex items-center gap-2 rounded px-2 py-1 text-xs ${
                  active ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800/50"
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelected({ name: entry.name, scope: entry.scope })}
                  className="flex-1 min-w-0 text-left"
                >
                  <span className="block truncate">{entry.name}</span>
                  <span className="block truncate text-[10px] text-zinc-600">
                    {SCOPE_LABEL[entry.scope]} · v{entry.version}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(entry)}
                  title="Delete element"
                  className="rounded p-1 text-zinc-600 opacity-0 group-hover:opacity-100 hover:text-red-400"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {selected ? (
        <CustomElementEditor
          key={`${selected.scope}:${selected.name}`}
          name={selected.name}
          scope={selected.scope}
          workspaceRoot={workspaceRoot}
          sessionId={sessionId}
          onSaved={() => void load()}
        />
      ) : (
        <div className="flex-1 p-4 text-sm text-zinc-500">
          {error ?? "Select an element to view or edit it."}
        </div>
      )}
    </div>
  );
}
