import { stat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { streamText } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { loadConfig } from "../../storage/config";
import { identityHeaders } from "../../llm/identity";
import { compactionLog } from "../chat/compaction-log";
import type { ProviderConfig as Provider } from "../../../../_shared/types/config";

const DEFAULT_SUMMARIZATION_PROMPT = [
  "You are a meticulous summarizer. Read the user and agent turns below and produce a concise, faithful",
  "summary that preserves key decisions, findings, and open questions. Keep it tight and skimmable.",
].join(" ");

// Split a stored "Provider/Model" string into { providerName, modelName }.
export const splitModelRef = (ref?: string | null): { providerName: string; modelName: string } | null => {
  if (!ref) return null;
  const idx = ref.indexOf("/");
  if (idx <= 0 || idx === ref.length - 1) return null;
  return { providerName: ref.slice(0, idx), modelName: ref.slice(idx + 1) };
};

// Try to read a summarization prompt. The value is either a file path (the
// stored promptPath) or inline content (when the user edits it in the test
// modal). If a file exists at the path, read its contents; otherwise treat
// the value as inline prompt content.
export async function readSummarizationPrompt(promptRef?: string | null): Promise<string | null> {
  if (!promptRef) return null;
  try {
    const info = await stat(promptRef);
    const target = info.isDirectory() ? join(promptRef, "prompt.md") : promptRef;
    const raw = await readFile(target, "utf-8");
    return raw.trim() || null;
  } catch {
    // Not a readable file path → treat as inline prompt content.
    const inline = promptRef.trim();
    return inline || null;
  }
}

export interface SummarizerModel {
  provider: Provider;
  model: Provider["models"][0];
}

export interface SummarizerResult {
  text: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    reasoningTokens?: number;
  } | null;
  /** Reasoning/thinking deltas emitted while the summary was generated. */
  reasoning: string[];
}

export async function runSummarizer(
  dataDir: string,
  opts: {
    promptMd?: string | null;
    modelRef?: string | null;
    fallbackModelRef?: string | null;
    messages: { role: "user" | "assistant"; content: string }[];
    sessionId?: string;
    workspaceRoot?: string;
    /** Called per text/reasoning delta (for live persistence/broadcast). */
    onStream?: (delta: { type: "text" | "reasoning"; text: string }) => void;
  }
): Promise<SummarizerResult> {
  const config = await loadConfig(dataDir);
  const providers = config.providers ?? [];

  const modelRef = splitModelRef(opts.modelRef);
  const fallbackRef = splitModelRef(opts.fallbackModelRef);
  const promptContent = (await readSummarizationPrompt(opts.promptMd)) ?? DEFAULT_SUMMARIZATION_PROMPT;

  // Strict resolution: a stored ref names ONE provider/model. Substituting the
  // first enabled provider/model when the name does not match would silently
  // summarize with a model the user never selected — fail loudly instead.
  const resolveRef = (ref: { providerName: string; modelName: string } | null): SummarizerModel | null => {
    if (!ref) return null;
    const refLabel = `"${ref.providerName}/${ref.modelName}"`;
    const provider = providers.find((p) => p.displayName === ref.providerName);
    if (!provider) {
      throw new Error(`summarizer: provider not configured for ref ${refLabel}`);
    }
    if (provider.enabled === false) {
      throw new Error(`summarizer: provider is disabled for ref ${refLabel}`);
    }
    const model = provider.models.find((m) => m.displayName === ref.modelName);
    if (!model) {
      throw new Error(`summarizer: model not configured on provider for ref ${refLabel}`);
    }
    if (model.enabled === false) {
      throw new Error(`summarizer: model is disabled for ref ${refLabel}`);
    }
    return { provider, model };
  };

  const primary = resolveRef(modelRef);
  const fallback = resolveRef(fallbackRef);
  if (!primary) {
    throw new Error("No summarization model configured");
  }

  const instructions = promptContent + "\n\n" +
    "You are summarizing a past conversation. You have no tools. Output only a plain-text summary.";

  const makeSdkProvider = (p: Provider) => {
    if (p.displayName === "Test") return null;
    return createOpenAICompatible({
      baseURL: p.baseUrl,
      apiKey: p.apiKey || "no-key",
      // Same identity contract as chat turns (stream-llm): the conversation id
      // must reach the provider or OpenCode Go/Zen answer 400 MissingSessionID.
      // provider.headers wins, matching the chat path.
      headers: {
        ...identityHeaders({ sessionId: opts.sessionId }),
        ...(p.headers ?? {}),
      },
      name: p.displayName,
    });
  };

  const streamFrom = async (prov: Provider, mdl: Provider["models"][0]): Promise<{ text: string; usage: SummarizerResult["usage"]; reasoning: string[] }> => {
    const sdk = makeSdkProvider(prov);
    if (!sdk) {
      return { text: "[Test model — no streaming preview applicable]", usage: null, reasoning: [] };
    }

    let fullText = "";
    let finalUsage: SummarizerResult["usage"] = null;
    const reasoning: string[] = [];

    compactionLog("summarizer: request", {
      provider: prov.displayName,
      model: mdl.modelName,
      messages: opts.messages.length,
      chars: opts.messages.reduce((sum, m) => sum + m.content.length, 0),
      session: opts.sessionId ?? null,
    });

    const result = streamText({
      model: sdk(mdl.modelName),
      instructions,
      messages: opts.messages,
      maxRetries: 0,
    });

    for await (const event of result.fullStream) {
      if (event.type === "text-delta") {
        const text = "text" in event ? (event as { text?: string }).text : "";
        if (text) {
          fullText += text;
          opts.onStream?.({ type: "text", text });
        }
      } else if (event.type === "reasoning-delta") {
        // AI SDK v7 reasoning deltas carry `text`.
        const delta = (event as { text?: string }).text ?? "";
        if (delta) {
          reasoning.push(delta);
          opts.onStream?.({ type: "reasoning", text: delta });
        }
      } else if (event.type === "error") {
        const err = "error" in event ? (event as { error?: unknown }).error : undefined;
        throw err instanceof Error ? err : new Error(String(err));
      } else if (event.type === "finish") {
        finalUsage = event.totalUsage
          ? {
              inputTokens: event.totalUsage.inputTokens ?? 0,
              outputTokens: event.totalUsage.outputTokens ?? 0,
              totalTokens: event.totalUsage.totalTokens ?? 0,
              reasoningTokens: (event.totalUsage as { reasoningTokens?: number }).reasoningTokens,
            }
          : null;
      }
    }

    compactionLog("summarizer: done", {
      provider: prov.displayName,
      model: mdl.modelName,
      chars: fullText.length,
      inputTokens: finalUsage?.inputTokens ?? null,
      outputTokens: finalUsage?.outputTokens ?? null,
      reasoningChars: reasoning.join("").length,
    });
    return { text: fullText, usage: finalUsage, reasoning };
  };

  try {
    return await streamFrom(primary.provider, primary.model);
  } catch (primaryErr) {
    compactionLog("summarizer: FAILED", {
      provider: primary.provider.displayName,
      model: primary.model.modelName,
      error: primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
      fallbackModelRef: opts.fallbackModelRef ?? null,
    });
    if (fallback) {
      const fbSdk = makeSdkProvider(fallback.provider);
      if (fbSdk) {
        console.warn(`[summarizer] Primary model failed, falling back: ${primaryErr instanceof Error ? primaryErr.message : String(primaryErr)}`);
        return await streamFrom(fallback.provider, fallback.model);
      }
      throw primaryErr;
    }
    throw primaryErr;
  }
}

export function buildSummarizationMessages(
  priorSummary: string | null,
  turns: { role: "user" | "assistant"; content: string }[]
): { role: "user" | "assistant"; content: string }[] {
  const messages: { role: "user" | "assistant"; content: string }[] = [];
  if (priorSummary) {
    messages.push({ role: "user", content: `Previous summary:\n${priorSummary}` });
  }
  messages.push(...turns);
  return messages;
}
