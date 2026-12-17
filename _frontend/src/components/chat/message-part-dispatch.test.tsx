import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { MessagePartType } from "@shared/types";

// The chat store imports the ws client (reads `window`) and hydrates from
// localStorage at module load. Stub both, import, then restore so this file
// does not leak globals into other test files.
const g = globalThis as {
  window?: unknown;
  localStorage?: unknown;
};
const previousWindow = g.window;
const previousStorage = g.localStorage;
const memoryStorage = new Map<string, string>();
g.window = {
  location: { protocol: "http:" },
  addEventListener() {},
  removeEventListener() {},
};
g.localStorage = {
  getItem: (key: string) => memoryStorage.get(key) ?? null,
  setItem: (key: string, value: string) => void memoryStorage.set(key, value),
  removeItem: (key: string) => void memoryStorage.delete(key),
  clear: () => memoryStorage.clear(),
};

const { MessagePart } = await import("./MessagePart");

if (previousWindow === undefined) delete g.window;
else g.window = previousWindow;
if (previousStorage === undefined) delete g.localStorage;
else g.localStorage = previousStorage;

function toolPart(args: unknown, extra: Record<string, unknown> = {}): MessagePartType {
  return {
    type: "tool",
    toolCallId: "call-1",
    toolName: "custom_chat_element",
    status: "completed",
    args,
    ...extra,
  } as MessagePartType;
}

describe("MessagePart dispatch for custom_chat_element", () => {
  test("a completed render part renders the element block, not a tool card", () => {
    const markup = renderToStaticMarkup(
      <MessagePart part={toolPart({ action: "render", name: "report", data: { a: 1 } })} />,
    );
    expect(markup).toContain("data-custom-chat-element");
    expect(markup).toContain("custom element");
  });

  test("a running render part shows the placeholder, not a tool card", () => {
    const markup = renderToStaticMarkup(
      <MessagePart
        part={toolPart({ action: "render", name: "report" }, { status: "running" })}
      />,
    );
    expect(markup).toContain("data-custom-chat-element");
    expect(markup).toContain("Rendering report");
  });

  test("a failed render keeps the visible tool card", () => {
    const markup = renderToStaticMarkup(
      <MessagePart
        part={toolPart(
          { action: "render", name: "report" },
          { status: "error", error: "schema violation" },
        )}
      />,
    );
    expect(markup).not.toContain("data-custom-chat-element");
  });

  test("non-render actions keep the normal tool card", () => {
    for (const action of ["save", "read", "list", "delete"]) {
      const markup = renderToStaticMarkup(
        <MessagePart part={toolPart({ action, name: "report" })} />,
      );
      expect(markup).not.toContain("data-custom-chat-element");
    }
  });
});
