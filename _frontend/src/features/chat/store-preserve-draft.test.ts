import { beforeAll, describe, expect, test } from "bun:test";
import type { SessionConfig } from "../../../../_shared/types";

const config: SessionConfig = {
  agentName: null,
  providerName: "prov",
  modelName: "model",
  thinkingEffort: "off",
};

type ChatStore = typeof import("./store")["useChatStore"];

let useChatStore: ChatStore;
const removedKeys: string[] = [];

beforeAll(async () => {
  const storage = new Map<string, string>();
  (globalThis as any).window ??= {
    location: { protocol: "http:", hostname: "localhost", port: "5173" },
    addEventListener() {},
    removeEventListener() {},
  };
  (globalThis as any).localStorage ??= {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => {
      removedKeys.push(k);
      storage.delete(k);
    },
  };
  ({ useChatStore } = await import("./store"));
});

function resetStaged() {
  removedKeys.length = 0;
  useChatStore.setState({
    sessionId: null,
    messages: [],
    streaming: false,
    stopping: false,
    stagedChatInput: "keep this draft",
  });
}

describe("chat store sendMessage preserveDraft", () => {
  test("default send clears the staged input and new-chat draft", () => {
    resetStaged();
    useChatStore.getState().sendMessage("hello", config);
    expect(useChatStore.getState().stagedChatInput).toBe("");
    expect(removedKeys.length).toBeGreaterThan(0);
    useChatStore.getState().doneStreaming();
  });

  test("preserveDraft send leaves stagedChatInput and draft untouched", () => {
    resetStaged();
    useChatStore.getState().sendMessage("approval", config, { preserveDraft: true });
    expect(useChatStore.getState().stagedChatInput).toBe("keep this draft");
    expect(removedKeys).toEqual([]);
    const last = useChatStore.getState().messages.at(-1);
    expect(last?.role).toBe("user");
    expect(last?.content).toBe("approval");
    useChatStore.getState().doneStreaming();
  });
});
