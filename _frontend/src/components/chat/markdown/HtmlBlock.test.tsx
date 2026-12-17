import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { HtmlBlock } from "./HtmlBlock";

const markup = renderToStaticMarkup(<HtmlBlock html="<h1>probe</h1>" />);

describe("HtmlBlock", () => {
  test("renders a sandboxed iframe without same-origin", () => {
    expect(markup).toContain("<iframe");
    expect(markup).toContain('sandbox="allow-scripts"');
    expect(markup).not.toContain("allow-same-origin");
  });

  test("ships the CSP meta inside the srcdoc", () => {
    expect(markup).toContain("Content-Security-Policy");
    expect(markup).toContain("default-src");
    expect(markup).toContain("&#x27;none&#x27;");
  });

  test("embeds the fence html in the srcdoc", () => {
    expect(markup).toContain("probe");
  });

  test("offers Preview and Code modes", () => {
    expect(markup).toContain("Preview");
    expect(markup).toContain("Code");
  });

  test("renders inside the message flow, not a dialog or portal", () => {
    expect(markup).toContain("data-html-block");
    expect(markup).not.toContain("role=\"dialog\"");
  });
});
