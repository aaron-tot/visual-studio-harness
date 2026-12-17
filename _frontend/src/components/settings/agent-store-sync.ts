import type { AgentSettings, ConfigFile } from "../../../../_shared/types";

export function defaultAgentSettings(): AgentSettings {
  return { skillMds: [] };
}

export function applySavedAgent(
  getConfig: () => ConfigFile,
  setConfig: (config: ConfigFile) => void,
  key: string,
  settings: AgentSettings,
) {
  setConfig(withAgentSettings(getConfig(), key, settings));
}

export async function applyRenamedAgent(
  getConfig: () => ConfigFile,
  setConfig: (config: ConfigFile) => void,
  update: (config: ConfigFile) => Promise<void>,
  oldKey: string,
  newKey: string,
  settings: AgentSettings,
) {
  const current = getConfig();
  const next = renamedAgentConfig(current, oldKey, newKey, settings);
  if (next.defaultAgent !== current.defaultAgent) {
    await update(next);
  } else {
    setConfig(next);
  }
}

export function withAgentSettings(current: ConfigFile, key: string, settings: AgentSettings): ConfigFile {
  return {
    ...current,
    agents: { ...current.agents, [key]: settings },
  };
}

export function renamedAgentConfig(
  current: ConfigFile,
  oldKey: string,
  newKey: string,
  settings: AgentSettings,
): ConfigFile {
  const agents = { ...current.agents };
  delete agents[oldKey];
  agents[newKey] = settings;
  return {
    ...current,
    agents,
    defaultAgent: current.defaultAgent === oldKey ? newKey : current.defaultAgent,
  };
}
