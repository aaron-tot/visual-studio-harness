import { describe, expect, test } from "bun:test";
import {
  HTML_PREVIEW_CSP,
  HTML_PREVIEW_MAX_HEIGHT,
  HTML_PREVIEW_MESSAGE_TYPE,
  HTML_PREVIEW_MIN_HEIGHT,
  HTML_PREVIEW_SANDBOX,
  buildSrcDoc,
  clampHeight,
} from "./html-preview-srcdoc";

const USER_HTML = "<h1 id=\"probe\">hello</h1><script>document.title='x'</script>";

describe("HTML_PREVIEW_SANDBOX", () => {
  test("grants scripts but never same-origin", () => {
    const tokens = HTML_PREVIEW_SANDBOX.split(/\s+/);
    expect(tokens).toContain("allow-scripts");
    expect(tokens).not.toContain("allow-same-origin");
    expect(tokens).not.toContain("allow-top-navigation");
    expect(tokens).not.toContain("allow-popups");
    expect(tokens).not.toContain("allow-forms");
  });
});

describe("HTML_PREVIEW_CSP", () => {
  test("denies everything by default and allows only inline script/style plus local media", () => {
    expect(HTML_PREVIEW_CSP).toContain("default-src 'none'");
    expect(HTML_PREVIEW_CSP).toContain("script-src 'unsafe-inline'");
    expect(HTML_PREVIEW_CSP).toContain("style-src 'unsafe-inline'");
    expect(HTML_PREVIEW_CSP).toContain("form-action 'none'");
    expect(HTML_PREVIEW_CSP).toContain("base-uri 'none'");
    expect(HTML_PREVIEW_CSP).not.toContain("unsafe-eval");
    expect(HTML_PREVIEW_CSP).not.toContain("http");
  });
});

describe("buildSrcDoc", () => {
  const doc = buildSrcDoc(USER_HTML);

  test("places the CSP meta before any user markup", () => {
    const cspIndex = doc.indexOf("Content-Security-Policy");
    const userIndex = doc.indexOf("probe");
    expect(cspIndex).toBeGreaterThan(-1);
    expect(userIndex).toBeGreaterThan(-1);
    expect(cspIndex).toBeLessThan(userIndex);
  });

  test("embeds the user html verbatim", () => {
    expect(doc).toContain(USER_HTML);
  });

  test("appends the height reporter with the agreed message type", () => {
    expect(doc).toContain(HTML_PREVIEW_MESSAGE_TYPE);
    expect(doc).toContain("parent.postMessage");
    expect(doc.indexOf("parent.postMessage")).toBeGreaterThan(doc.indexOf("probe"));
  });

  test("applies dark base styles inside the frame", () => {
    expect(doc).toContain("color-scheme: dark");
    expect(doc).toContain("background: #09090b");
  });
});

describe("clampHeight", () => {
  test("clamps into the allowed range", () => {
    expect(clampHeight(0)).toBe(HTML_PREVIEW_MIN_HEIGHT);
    expect(clampHeight(-500)).toBe(HTML_PREVIEW_MIN_HEIGHT);
    expect(clampHeight(10_000)).toBe(HTML_PREVIEW_MAX_HEIGHT);
    expect(clampHeight(220.6)).toBe(221);
  });

  test("falls back to the minimum for non-finite input", () => {
    expect(clampHeight(Number.NaN)).toBe(HTML_PREVIEW_MIN_HEIGHT);
    expect(clampHeight(Number.POSITIVE_INFINITY)).toBe(HTML_PREVIEW_MIN_HEIGHT);
  });
});
