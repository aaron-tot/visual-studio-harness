import { useEffect, useMemo, useState, useCallback } from "react";
import { Plus, FileText, X, AlertTriangle, Search, Filter, FlaskConical } from "lucide-react";
import { ModelDropdown } from "../chat/ModelDropdown";
import { getMdsScopePaths, type ScopeItem } from "../../lib/api";
import { useSessionStore } from "../../stores/sessions";
import type { PlanScope } from "../../features/info-panel/types";
import { SummarizationTestModal } from "./SummarizationTestModal";

interface SummarizationCardProps {
  sessionId?: string;
  workspaceRoot?: string;
  model?: string;
  fallbackModel?: string;
  promptMd?: string;
  includePriorSummary?: boolean;
  includeLatestUserMessage?: boolean;
  safetyMargin?: number;
  priorTurns?: number;
  onModel: (model: string | null) => void;
  onFallbackModel: (model: string | null) => void;
  onPromptMd: (path: string | null) => void;
  onIncludePriorSummary: (value: boolean) => void;
  onIncludeLatestUserMessage: (value: boolean) => void;
  onSafetyMargin: (value: number) => void;
  onPriorTurns: (value: number) => void;
}

export function SummarizationCard({
  sessionId,
  workspaceRoot,
  model,
  fallbackModel,
  promptMd,
  includePriorSummary,
  includeLatestUserMessage,
  safetyMargin,
  priorTurns,
  onModel,
  onFallbackModel,
  onPromptMd,
  onIncludePriorSummary,
  onIncludeLatestUserMessage,
  onSafetyMargin,
  onPriorTurns,
}: SummarizationCardProps) {
  const [showPromptPicker, setShowPromptPicker] = useState(false);
  const [promptSearch, setPromptSearch] = useState("");
  const [showTagFilter, setShowTagFilter] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [showFallback, setShowFallback] = useState(!!fallbackModel);
  const [showTest, setShowTest] = useState(false);
  const [scopeItems, setScopeItems] = useState<ScopeItem[]>([]);
  const scopeIndex = useMemo(() => {
    const idx: Record<string, boolean> = {};
    for (const item of scopeItems) {
      idx[item.promptPath] = true;
    }
    return idx;
  }, [scopeItems]);

  const activeSessionId = useSessionStore((s) => s.activeId ?? s.sessions[0]?.id);
  const effSession = sessionId ?? activeSessionId;

  // Fetch scope-paths lazily — only when the user opens the prompt picker,
  // never on panel mount (that would walk MDS trees + hydrate the session).
  const loadScopeItems = useCallback(async () => {
    if (!effSession) return;
    try {
      const result = await getMdsScopePaths({ sessionId: effSession, workspaceRoot });
      const all: ScopeItem[] = [];
      for (const [, scope] of Object.entries(result.scopes) as [PlanScope, { available: boolean; items: ScopeItem[] }][]) {
        if (scope.available) all.push(...scope.items);
      }
      setScopeItems(all);
    } catch { /* keep whatever we have */ }
  }, [effSession, workspaceRoot]);

  const togglePromptPicker = () => {
    setShowPromptPicker((v) => {
      const next = !v;
      if (next) void loadScopeItems();
      return next;
    });
  };

  // Auto-correct stale promptMd path after MDS DnD (item moved → path no longer valid)
  useEffect(() => {
    if (!promptMd || scopeItems.length === 0 || scopeIndex[promptMd]) return;
    const segments = promptMd.split("/").filter(Boolean);
    if (segments.length < 2) return;
    const last = segments[segments.length - 1];
    const name = last.endsWith(".md") ? last.slice(0, -3) : segments[segments.length - 2];
    if (!name) return;
    const match = scopeItems.find((i) => i.relPath === name || i.relPath.endsWith("/" + name));
    if (match && match.promptPath !== promptMd) {
      onPromptMd(match.promptPath);
    }
  }, [scopeItems]);

  const allTags = useMemo(
    () => [...new Set(scopeItems.flatMap((i) => i.tags))].sort(),
    [scopeItems],
  );

  const q = promptSearch.trim().toLowerCase();
  const filtered = scopeItems.filter((i) => {
    if (q && !i.relPath.toLowerCase().includes(q) && !i.tags.join(" ").toLowerCase().includes(q)) return false;
    if (activeTags.length > 0 && !activeTags.every((t) => i.tags.includes(t))) return false;
    return true;
  });

  const applyTags = (text: string) => {
    const tags = text
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    setActiveTags((prev) => [...new Set([...prev, ...tags])]);
    setTagInput("");
  };

  const attachPrompt = (path: string) => {
    onPromptMd(path);
    setShowPromptPicker(false);
    setPromptSearch("");
    setActiveTags([]);
    setTagInput("");
  };

  return (
    <div className="border-t border-zinc-800 pt-4">
      <h3 className="text-sm font-medium text-zinc-100 mb-1">Summarization</h3>
      <p className="text-xs text-zinc-500 mb-3">
        Optionally pick a model used to summarize old turns for context, and a fallback model
        in case the primary is unavailable.
      </p>

      <div className="mb-3">
        <button
          onClick={() => setShowTest(true)}
          className="flex items-center gap-1.5 rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-400 hover:text-zinc-200 hover:border-zinc-500"
          title="Preview how a summary would turn out with these settings"
        >
          <FlaskConical className="h-3 w-3" />
          Test summarization
        </button>
      </div>

      <div className="space-y-3">
        {/* Primary model selector */}
        <div className="flex items-center gap-2">
          <span className="text-xs text-zinc-400 w-24">Model</span>
          <ModelDropdown
            providerName={model ? model.split("/")[0] ?? "" : ""}
            modelName={model ? model.split("/").slice(1).join("/") || model : ""}
            onSelect={(provider, m) => onModel(`${provider}/${m}`)}
            triggerClassName="w-full justify-between"
          />
          {model && (
            <button
              onClick={() => onModel(null)}
              className="shrink-0 p-1 text-zinc-500 hover:text-red-400"
              title="Clear model"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Fallback model selector */}
        {showFallback ? (
          <div className="flex items-center gap-2">
            <span className="text-xs text-zinc-400 w-24">Fallback</span>
            <ModelDropdown
              providerName={fallbackModel ? fallbackModel.split("/")[0] ?? "" : ""}
              modelName={fallbackModel ? fallbackModel.split("/").slice(1).join("/") || fallbackModel : ""}
              onSelect={(provider, m) => { onFallbackModel(`${provider}/${m}`); setShowFallback(false); }}
              triggerClassName="w-full justify-between"
            />
            <button
              onClick={() => { onFallbackModel(null); setShowFallback(false); }}
              className="shrink-0 p-1 text-zinc-500 hover:text-red-400"
              title="Remove fallback"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <span className="text-xs text-zinc-400 w-24">Fallback</span>
            <button
              onClick={() => setShowFallback(true)}
              className="flex items-center gap-1.5 rounded border border-dashed border-zinc-700 px-2 py-1 text-xs text-zinc-500 hover:text-zinc-200 hover:border-zinc-500"
              title="Add a fallback model to use if the primary fails"
            >
              <Plus className="h-3 w-3" />
              Add fallback model
            </button>
          </div>
        )}

        {/* Summarization prompt MD */}
        <div className="rounded-md border border-zinc-800 bg-zinc-900/50 p-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {promptMd ? (
                <FileText className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-zinc-600" />
              )}
              <div className="min-w-0">
                <p className="text-xs font-medium text-zinc-300">Summarization prompt</p>
                <p className="truncate text-[11px] text-zinc-500">
                  {promptMd ?? "No prompt file attached — uses the default summary prompt"}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {promptMd && (
                <button
                  onClick={() => onPromptMd(null)}
                  className="p-1 text-zinc-500 hover:text-red-400"
                  title="Remove prompt file"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                onClick={togglePromptPicker}
                className="rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200"
              >
                {promptMd ? "Change" : "Attach MD"}
              </button>
            </div>
          </div>

          {showPromptPicker && (
            <div className="mt-2 rounded-md border border-zinc-700 bg-zinc-950 p-2 space-y-2">
              <div className="flex items-center gap-1.5 rounded-md bg-zinc-800 px-2 py-1">
                <Search size={12} className="text-zinc-500 shrink-0" />
                <input
                  type="text"
                  value={promptSearch}
                  onChange={(e) => setPromptSearch(e.target.value)}
                  placeholder="Search prompt files..."
                  className="bg-transparent text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none w-full"
                />
                <button
                  onClick={() => setShowTagFilter((v) => !v)}
                  className={`shrink-0 p-0.5 rounded transition-colors ${activeTags.length > 0 ? "text-blue-400" : "text-zinc-500 hover:text-zinc-300"}`}
                  title={activeTags.length > 0 ? `Filtering by ${activeTags.join(", ")}` : "Filter by tags"}
                >
                  <Filter size={13} />
                </button>
              </div>

              {showTagFilter && (
                <div className="space-y-2">
                  {/* Active tag chips (removable) */}
                  {activeTags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {activeTags.map((t) => (
                        <span key={t} className="flex items-center gap-1 rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] text-blue-300">
                          {t}
                          <button
                            onClick={() => setActiveTags((prev) => prev.filter((x) => x !== t))}
                            className="text-blue-400 hover:text-red-400"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </span>
                      ))}
                      <button
                        onClick={() => setActiveTags([])}
                        className="rounded-full px-2 py-0.5 text-[11px] text-zinc-500 hover:text-zinc-300"
                      >
                        Clear all
                      </button>
                    </div>
                  )}

                  {/* Tag selector from existing MD tags */}
                  {allTags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {allTags.map((t) => (
                        <button
                          key={t}
                          onClick={() =>
                            setActiveTags((prev) =>
                              prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t],
                            )
                          }
                          className={`rounded-full px-2 py-0.5 text-[11px] transition-colors ${
                            activeTags.includes(t)
                              ? "bg-blue-600 text-white"
                              : "bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200"
                          }`}
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Comma-separated tag entry */}
                  <div className="flex items-center gap-1.5 rounded-md bg-zinc-800 px-2 py-1">
                    <input
                      type="text"
                      value={tagInput}
                      onChange={(e) => setTagInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          applyTags(tagInput);
                        } else if (e.key === ",") {
                          applyTags(tagInput);
                        }
                      }}
                      placeholder="Add custom tags, comma separated…"
                      className="bg-transparent text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none w-full"
                    />
                    <button
                      onClick={() => applyTags(tagInput)}
                      className="shrink-0 text-zinc-400 hover:text-zinc-200"
                      title="Add tags"
                    >
                      <Plus size={13} />
                    </button>
                  </div>
                </div>
              )}

              <div className="max-h-40 overflow-y-auto space-y-1">
                {filtered.length === 0 ? (
                  <p className="text-xs text-zinc-500">No markdown files match</p>
                ) : (
                  filtered.map((i) => (
                    <button
                      key={i.promptPath}
                      onClick={() => attachPrompt(i.promptPath)}
                      className="w-full rounded px-2 py-1 text-left text-xs text-zinc-300 hover:bg-zinc-800"
                    >
                      <span className="block truncate">{i.relPath}</span>
                      {i.tags.length > 0 && (
                        <span className="block text-[10px] text-zinc-600">
                          {i.tags.join(", ")}
                        </span>
                      )}
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {/* Include previous summary turn */}
        <label className="flex items-start gap-3 cursor-pointer group">
          <input
            type="checkbox"
            checked={includePriorSummary ?? true}
            onChange={(e) => onIncludePriorSummary(e.target.checked)}
            className="mt-0.5 rounded border-zinc-600 bg-zinc-800 text-blue-500 focus:ring-blue-500/30"
          />
          <div>
            <div className="text-sm text-zinc-200 group-hover:text-zinc-100">
              Include previous summary turn
            </div>
            <div className="text-xs text-zinc-500 mt-0.5">
              When generating a new summary, feed in the most recent earlier summary
              so the new summary is written in context of what came before.
            </div>
          </div>
        </label>

        {/* Include the message that triggered auto-compaction */}
        <label className="flex items-start gap-3 cursor-pointer group">
          <input
            type="checkbox"
            checked={includeLatestUserMessage ?? true}
            onChange={(e) => onIncludeLatestUserMessage(e.target.checked)}
            className="mt-0.5 rounded border-zinc-600 bg-zinc-800 text-blue-500 focus:ring-blue-500/30"
          />
          <div>
            <div className="text-sm text-zinc-200 group-hover:text-zinc-100">
              Include latest user message
            </div>
            <div className="text-xs text-zinc-500 mt-0.5">
              When auto compaction fires, also send the message that triggered it to the
              summarizer (appended last, marked as the upcoming message). It is never
              summarized — it just tells the summarizer which parts of the history matter now.
              The triggering message is still sent to the agent as normal.
            </div>
          </div>
        </label>

        {/* Context headroom (safety margin) for chunked summaries */}
        <label className="flex items-center gap-3">
          <span className="text-xs text-zinc-400 w-24 shrink-0">Headroom</span>
          <div className="flex items-center gap-2 flex-1">
            <input
              type="number"
              min={0}
              max={0.9}
              step={0.05}
              value={safetyMargin ?? 0.2}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                if (!isNaN(v)) onSafetyMargin(Math.min(0.9, Math.max(0, v)));
              }}
              className="w-20 px-2 py-1 rounded bg-zinc-800 border border-zinc-600 text-xs text-zinc-200"
            />
            <span className="text-[11px] text-zinc-500">
              Fraction of the summarizer&apos;s context reserved as headroom. The summarizer input per chunk is kept under
              maxContext × (1 − this). Default 20%.
            </span>
          </div>
        </label>

        {/* Preceding raw turns fed in addition to the prior summary */}
        <label className="flex items-center gap-3">
          <span className="text-xs text-zinc-400 w-24 shrink-0">Prior turns</span>
          <div className="flex items-center gap-2 flex-1">
            <input
              type="number"
              min={0}
              step={1}
              value={priorTurns ?? 0}
              onChange={(e) => {
                const v = parseInt(e.target.value, 10);
                if (!isNaN(v)) onPriorTurns(Math.max(0, v));
              }}
              className="w-20 px-2 py-1 rounded bg-zinc-800 border border-zinc-600 text-xs text-zinc-200"
            />
            <span className="text-[11px] text-zinc-500">
              How many raw, unsummarized turns immediately before the summary range to feed in, in addition to the
              previous summary text (0 = only the prior summary). Keeps recent history alongside older context.
            </span>
          </div>
        </label>
      </div>

      {showTest && (
        <SummarizationTestModal
          sessionId={sessionId}
          workspaceRoot={workspaceRoot}
          model={model}
          fallbackModel={fallbackModel}
          promptMd={promptMd}
          onClose={() => setShowTest(false)}
        />
      )}
    </div>
  );
}
