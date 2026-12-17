import { describe, expect, test } from "bun:test";
import { extractHtmlFence } from "./html-fence";

function preWithCode(className: string[], value = "<div>hi</div>") {
  return {
    type: "element",
    tagName: "pre",
    properties: {},
    children: [
      {
        type: "element",
        tagName: "code",
        properties: { className },
        children: [{ type: "text", value }],
      },
    ],
  };
}

describe("extractHtmlFence", () => {
  test("extracts the fence text for language-html", () => {
    expect(extractHtmlFence(preWithCode(["language-html"]))).toBe("<div>hi</div>");
  });

  test("accepts the htm alias", () => {
    expect(extractHtmlFence(preWithCode(["language-htm"], "<p>x</p>"))).toBe("<p>x</p>");
  });

  test("returns null for other languages", () => {
    expect(extractHtmlFence(preWithCode(["language-ts"], "const a = 1;"))).toBeNull();
  });

  test("returns null when the fence has no language class", () => {
    expect(extractHtmlFence(preWithCode([]))).toBeNull();
  });

  test("returns null when there is no code child", () => {
    expect(extractHtmlFence({ type: "element", tagName: "pre", children: [] })).toBeNull();
  });

  test("concatenates nested text children", () => {
    const node = {
      type: "element",
      tagName: "pre",
      properties: {},
      children: [
        {
          type: "element",
          tagName: "code",
          properties: { className: ["language-html"] },
          children: [
            { type: "text", value: "<div>" },
            { type: "text", value: "hi</div>" },
          ],
        },
      ],
    };
    expect(extractHtmlFence(node)).toBe("<div>hi</div>");
  });

  test("tolerates garbage input", () => {
    expect(extractHtmlFence(null)).toBeNull();
    expect(extractHtmlFence(undefined)).toBeNull();
    expect(extractHtmlFence("nope")).toBeNull();
    expect(extractHtmlFence({ type: "element", tagName: "pre" })).toBeNull();
  });
});
