import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { markdownComponents } from "./MarkdownComponents";

function render(markdown: string): string {
  return renderToStaticMarkup(
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
      {markdown}
    </ReactMarkdown>
  );
}

describe("markdown html fence dispatch", () => {
  test("an html fence renders the sandboxed preview", () => {
    const markup = render("```html\n<h1>probe</h1>\n```");
    expect(markup).toContain("data-html-block");
    expect(markup).toContain('sandbox="allow-scripts"');
    expect(markup).toContain("probe");
  });

  test("a non-html fence still renders a plain pre block", () => {
    const markup = render("```ts\nconst a = 1;\n```");
    expect(markup).not.toContain("data-html-block");
    expect(markup).toContain("<pre");
    expect(markup).toContain("const a = 1;");
  });

  test("inline code is untouched", () => {
    const markup = render("run `npm i` now");
    expect(markup).not.toContain("data-html-block");
    expect(markup).toContain("npm i");
  });

  test("raw html in prose stays escaped text, not markup", () => {
    const markup = render("<div onclick=\"alert(1)\">x</div>");
    expect(markup).not.toContain("data-html-block");
    expect(markup).not.toContain("<div onclick");
  });
});
