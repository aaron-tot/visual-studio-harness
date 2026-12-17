import type { ConfigFile, SessionConfig } from "../../../../_shared/types";

type DefaultsSource = Pick<ConfigFile, "defaultAgent" | "defaultProvider" | "defaultModel" | "agents">;

/**
 * New-chat composer config.
 * The configured default agent uses General → Defaults for new chats
 * (defaultProvider / defaultModel) when those are set. Any other agent
 * keeps its own provider and model.
 */
export function resolveNewChatConfig(
  config: DefaultsSource,
  selectedAgentId: string | null,
): SessionConfig {
  const explicitDefaults = !selectedAgentId || selectedAgentId === (config.defaultAgent ?? null);
  if (explicitDefaults) {
    const agentName = selectedAgentId ?? config.defaultAgent ?? null;
    const agent = agentName ? config.agents?.[agentName] : undefined;
    return {
      agentName,
      providerName: config.defaultProvider || agent?.providerName || "",
      modelName: config.defaultModel || agent?.modelName || "",
      thinkingEffort: agent?.thinking?.effort || "off",
    };
  }

  const agent = config.agents?.[selectedAgentId];
  return {
    agentName: selectedAgentId,
    providerName: agent?.providerName || config.defaultProvider || "",
    modelName: agent?.modelName || config.defaultModel || "",
    thinkingEffort: agent?.thinking?.effort || "off",
  };
}
