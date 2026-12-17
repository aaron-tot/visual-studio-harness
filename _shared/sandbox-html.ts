/**
 * Single source of truth for the sandboxed-HTML policy shared by the chat
 * ```html preview and custom chat elements (inline iframe + standalone tab).
 *
 * The rendered document runs with an OPAQUE ORIGIN: the frame is sandboxed with
 * `allow-scripts` and never `allow-same-origin`, and the document carries a CSP
 * that denies every network fetch. A document can therefore draw and run its
 * own JS while being unable to read the app DOM, reach the unauthenticated
 * local REST API, or exfiltrate anything.
 */

/** Sandbox tokens for preview iframes. `allow-same-origin` must never be added. */
export const SANDBOX_PREVIEW_IFRAME = "allow-scripts";

/** CSP for the standalone tab (must be delivered as an HTTP header — meta CSP ignores `sandbox`). */
export const SANDBOX_STANDALONE_HEADER_CSP = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

/** CSP for a document inside a preview iframe (the sandbox attribute covers sandboxing). */
export const SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

/** Message type posted by the preview document to report its content height. */
export const SANDBOX_HEIGHT_MESSAGE_TYPE = "vsh-sandbox-height";

export const SANDBOX_MIN_HEIGHT = 96;
export const SANDBOX_MAX_HEIGHT = 640;

export const SANDBOX_BASE_CSS = `
:root { color-scheme: dark; }
html, body { margin: 0; }
body {
  padding: 12px;
  background: #09090b;
  color: #d4d4d8;
  font: 13px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  overflow-wrap: anywhere;
}
`;

const HEIGHT_REPORTER = `<script>(function(){var last=-1;function report(){var root=document.documentElement;var body=document.body;var h=Math.max(root.scrollHeight, body?body.scrollHeight:0);if(h!==last){last=h;parent.postMessage({type:"${SANDBOX_HEIGHT_MESSAGE_TYPE}",height:h},"*");}}var ro=new ResizeObserver(report);ro.observe(document.documentElement);if(document.body){ro.observe(document.body);}window.addEventListener("load",report);window.addEventListener("resize",report);report();})();</script>`;

/**
 * Serialize a value for embedding inside an inline `<script>` block.
 * `<` is escaped so the JSON can never close the script tag; the U+2028/2029
 * line separators are escaped because they terminate JS string literals.
 */
export function escapeJsonForScript(value: unknown): string {
  return JSON.stringify(value ?? null)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export interface SandboxDocumentOptions {
  /** Script injected at the end of `<head>`, before any body markup runs. */
  headScript?: string;
}

/**
 * Build the full document rendered inside the sandbox.
 * The CSP meta is emitted before any user markup, so content cannot precede it.
 */
export function buildSandboxDocument(html: string, options: SandboxDocumentOptions = {}): string {
  const lines = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}">`,
    `<style>${SANDBOX_BASE_CSS}</style>`,
  ];
  if (options.headScript) lines.push(options.headScript);
  lines.push("</head>", "<body>", html, HEIGHT_REPORTER, "</body>", "</html>");
  return lines.join("\n");
}

/** Clamp a reported content height into the preview frame's allowed range. */
export function clampSandboxHeight(px: number): number {
  if (!Number.isFinite(px)) return SANDBOX_MIN_HEIGHT;
  return Math.min(SANDBOX_MAX_HEIGHT, Math.max(SANDBOX_MIN_HEIGHT, Math.round(px)));
}
