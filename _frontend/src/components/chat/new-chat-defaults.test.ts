import { describe, expect, test } from "bun:test";
import { resolveNewChatConfig } from "./new-chat-defaults";
import type { ConfigFile } from "../../../_shared/types";

function config(partial: Pick<ConfigFile, "defaultAgent" | "defaultProvider" | "defaultModel" | "agents">): ConfigFile {
  return partial as ConfigFile;
}

describe("resolveNewChatConfig", () => {
  test("explicit default model wins over the default agent's model", () => {
    const resolved = resolveNewChatConfig(config({
      defaultAgent: "Coding",
      defaultProvider: "OpenRouter",
      defaultModel: "Claude",
      agents: {
        Coding: { providerName: "Zen", modelName: "Big", thinking: { effort: "high" } },
      },
    }), "Coding");

    expect(resolved.agentName).toBe("Coding");
    expect(resolved.providerName).toBe("OpenRouter");
    expect(resolved.modelName).toBe("Claude");
    expect(resolved.thinkingEffort).toBe("high");
  });

  test("new chat with no pill still uses the saved default model", () => {
    const resolved = resolveNewChatConfig(config({
      defaultAgent: "Coding",
      defaultProvider: "OpenRouter",
      defaultModel: "Claude",
      agents: {
        Coding: { providerName: "Zen", modelName: "Big" },
      },
    }), null);

    expect(resolved.agentName).toBe("Coding");
    expect(resolved.modelName).toBe("Claude");
    expect(resolved.providerName).toBe("OpenRouter");
  });

  test("a non-default agent keeps its own model", () => {
    const resolved = resolveNewChatConfig(config({
      defaultAgent: "Coding",
      defaultProvider: "OpenRouter",
      defaultModel: "Claude",
      agents: {
        Coding: { providerName: "Zen", modelName: "Big" },
        Grant: { providerName: "Local", modelName: "Qwen", thinking: { effort: "low" } },
      },
    }), "Grant");

    expect(resolved.agentName).toBe("Grant");
    expect(resolved.providerName).toBe("Local");
    expect(resolved.modelName).toBe("Qwen");
    expect(resolved.thinkingEffort).toBe("low");
  });

  test("falls back to the agent model when no default model is set", () => {
    const resolved = resolveNewChatConfig(config({
      defaultAgent: "Coding",
      agents: {
        Coding: { providerName: "Zen", modelName: "Big" },
      },
    }), null);

    expect(resolved.providerName).toBe("Zen");
    expect(resolved.modelName).toBe("Big");
  });
});
