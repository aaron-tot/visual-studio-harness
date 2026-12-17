import { describe, expect, test } from "bun:test";
import {
  SANDBOX_PREVIEW_IFRAME,
  SANDBOX_STANDALONE_HEADER_CSP,
  buildSandboxDocument,
  escapeJsonForScript,
} from "@shared/sandbox-html";

describe("escapeJsonForScript", () => {
  test("escapes '<' so a payload cannot close the script tag", () => {
    const out = escapeJsonForScript({ title: "</script><script>alert(1)</script>" });
    expect(out).not.toContain("</script>");
    expect(out).toContain("\\u003c/script>");
    expect(JSON.parse(out.replace(/\\u003c/g, "<"))).toEqual({
      title: "</script><script>alert(1)</script>",
    });
  });

  test("escapes the unicode line separators", () => {
    const out = escapeJsonForScript({ s: "a\u2028b\u2029c" });
    expect(out).not.toContain("\u2028");
    expect(out).not.toContain("\u2029");
  });

  test("handles null and scalars", () => {
    expect(escapeJsonForScript(null)).toBe("null");
    expect(escapeJsonForScript(42)).toBe("42");
  });
});

describe("SANDBOX_STANDALONE_HEADER_CSP", () => {
  test("sandboxes the standalone tab and denies network", () => {
    expect(SANDBOX_STANDALONE_HEADER_CSP).toContain("sandbox allow-scripts");
    expect(SANDBOX_STANDALONE_HEADER_CSP).not.toContain("allow-same-origin");
    expect(SANDBOX_STANDALONE_HEADER_CSP).toContain("default-src 'none'");
    expect(SANDBOX_STANDALONE_HEADER_CSP).not.toContain("unsafe-eval");
  });

  test("preview sandbox never grants same-origin", () => {
    expect(SANDBOX_PREVIEW_IFRAME).toBe("allow-scripts");
  });
});

describe("buildSandboxDocument with a head script", () => {
  test("places the head script before the body markup", () => {
    const doc = buildSandboxDocument("<p>body</p>", {
      headScript: "<script>window.__DATA__ = 1;</script>",
    });
    expect(doc.indexOf("window.__DATA__")).toBeLessThan(doc.indexOf("<body>"));
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf("window.__DATA__"));
  });
});
