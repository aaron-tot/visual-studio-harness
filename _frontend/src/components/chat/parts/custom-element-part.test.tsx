import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatElementPart } from "./ChatElementPart";

describe("ChatElementPart", () => {
  test("renders the header immediately and holds the iframe while pending", () => {
    const markup = renderToStaticMarkup(
      <ChatElementPart name="daily-report" workspaceRoot="/ws" pending />,
    );
    expect(markup).toContain("data-custom-chat-element");
    expect(markup).toContain("custom element");
    expect(markup).toContain("daily-report");
    expect(markup).toContain("Rendering daily-report");
    expect(markup).not.toContain("<iframe");
  });

  test("offers Data and Open controls", () => {
    const markup = renderToStaticMarkup(<ChatElementPart name="daily-report" workspaceRoot="/ws" pending />);
    expect(markup).toContain("Data");
    expect(markup).toContain("Open");
  });

  test("keeps the data block collapsed by default", () => {
    const markup = renderToStaticMarkup(
      <ChatElementPart name="daily-report" workspaceRoot="/ws" data={{ payload: "not shown" }} pending />,
    );
    expect(markup).not.toContain("not shown");
  });
});
