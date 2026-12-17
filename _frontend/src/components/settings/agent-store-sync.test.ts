import { describe, expect, test } from "bun:test";
import { renamedAgentConfig } from "./agent-store-sync";
import type { ConfigFile } from "../../../../_shared/types";

describe("renamedAgentConfig", () => {
  test("moves settings and follows a renamed default agent", () => {
    const current = {
      providers: [],
      defaultAgent: "Old",
      agents: { Old: { modelName: "Claude" }, Other: { modelName: "Qwen" } },
    } as ConfigFile;

    const next = renamedAgentConfig(current, "Old", "New", { modelName: "Claude" });

    expect(next.agents?.Old).toBeUndefined();
    expect(next.agents?.New?.modelName).toBe("Claude");
    expect(next.agents?.Other?.modelName).toBe("Qwen");
    expect(next.defaultAgent).toBe("New");
  });
});
