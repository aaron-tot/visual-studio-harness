import { useCallback, useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { SandboxedFrame } from "../chat/markdown/SandboxedFrame";
import {
  clearElementRenderCache,
  getCustomElement,
  renderCustomElement,
  restoreCustomElement,
  saveCustomElement,
} from "../../features/custom-chat-elements/api";
import type {
  CustomElementDetail,
  CustomElementScope,
} from "@shared/types/custom-chat-elements";

interface Props {
  name: string;
  scope: CustomElementScope;
  workspaceRoot: string;
  sessionId?: string;
  onSaved: () => void;
}

function schemaToText(schema: Record<string, unknown> | undefined): string {
  return schema ? JSON.stringify(schema, null, 2) : "";
}

export function CustomElementEditor({ name, scope, workspaceRoot, sessionId, onSaved }: Props) {
  const [detail, setDetail] = useState<CustomElementDetail | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [schemaText, setSchemaText] = useState("");
  const [html, setHtml] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setError(null);
      const next = await getCustomElement(name, { scope, workspaceRoot, sessionId });
      setDetail(next);
      setTitle(next.title);
      setDescription(next.description);
      setSchemaText(schemaToText(next.dataSchema));
      setHtml(next.html);
      setPreview(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [name, scope, workspaceRoot, sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  const onSave = async () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      let dataSchema: Record<string, unknown> | undefined;
      if (schemaText.trim()) {
        try {
          dataSchema = JSON.parse(schemaText) as Record<string, unknown>;
        } catch (err) {
          throw new Error(`dataSchema is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const saved = await saveCustomElement({
        name,
        scope,
        workspaceRoot,
        sessionId,
        title: title.trim() || name,
        description,
        html,
        dataSchema,
        sampleData: detail?.sampleData,
      });
      clearElementRenderCache();
      setMessage(`Saved v${saved.version}`);
      await load();
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const onPreview = async () => {
    setError(null);
    try {
      const rendered = await renderCustomElement(name, {
        scope,
        workspaceRoot,
        sessionId,
        data: detail?.sampleData ?? {},
        preview: true,
      });
      setPreview(rendered.html);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const onRestore = async (version: number) => {
    setError(null);
    try {
      await restoreCustomElement(name, version, { scope, workspaceRoot, sessionId });
      clearElementRenderCache();
      setMessage(`Restored v${version} as a new version`);
      await load();
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  if (!detail && !error) {
    return <div className="p-4 text-sm text-zinc-500">Loading…</div>;
  }

  return (
    <div className="flex-1 p-4 overflow-y-auto space-y-4">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-medium text-zinc-100">{name}</h2>
        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] uppercase text-zinc-500">
          {scope}
        </span>
        {detail && <span className="text-[11px] text-zinc-600">v{detail.version}</span>}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] uppercase tracking-wide text-zinc-500">Title</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-200"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[11px] uppercase tracking-wide text-zinc-500">Description</span>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-200"
          />
        </label>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-[11px] uppercase tracking-wide text-zinc-500">dataSchema (JSON, optional)</span>
        <textarea
          value={schemaText}
          onChange={(e) => setSchemaText(e.target.value)}
          rows={5}
          spellCheck={false}
          className="rounded border border-zinc-700 bg-zinc-900 p-2 font-mono text-[12px] text-zinc-300"
        />
      </label>

      <label className="flex flex-col gap-1">
        <span className="text-[11px] uppercase tracking-wide text-zinc-500">HTML</span>
        <textarea
          value={html}
          onChange={(e) => setHtml(e.target.value)}
          rows={14}
          spellCheck={false}
          className="rounded border border-zinc-700 bg-zinc-900 p-2 font-mono text-[12px] text-zinc-300"
        />
      </label>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onSave}
          disabled={saving}
          className="rounded border border-zinc-700 px-3 py-1 text-xs text-zinc-300 hover:border-zinc-600 hover:text-zinc-100 disabled:opacity-25"
        >
          {saving ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          onClick={onPreview}
          className="rounded border border-zinc-700 px-3 py-1 text-xs text-zinc-400 hover:border-zinc-600 hover:text-zinc-200"
        >
          Preview
        </button>
        {message && <span className="text-[11px] text-emerald-400">{message}</span>}
        {error && <span className="text-[11px] text-red-400">{error}</span>}
      </div>

      {preview && (
        <div className="overflow-hidden rounded-md border border-zinc-700">
          <SandboxedFrame srcDoc={preview} title={`${name} preview`} />
        </div>
      )}

      {detail && detail.versions.length > 0 && (
        <div className="border-t border-zinc-800 pt-3">
          <h3 className="mb-2 text-[11px] uppercase tracking-wide text-zinc-500">Versions</h3>
          <div className="space-y-1">
            {detail.versions.map((version) => (
              <div key={version.version} className="flex items-center gap-2 text-[11px] text-zinc-500">
                <span className="w-8 text-zinc-400">v{version.version}</span>
                <span className="truncate">{version.title}</span>
                <span className="text-zinc-600">{version.savedAt.slice(0, 19).replace("T", " ")}</span>
                <button
                  type="button"
                  onClick={() => onRestore(version.version)}
                  className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-500 hover:text-zinc-200"
                >
                  <RotateCcw size={11} />
                  Restore
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
