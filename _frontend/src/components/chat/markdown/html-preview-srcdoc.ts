/**
 * Frontend-facing names for the shared sandboxed-HTML policy.
 * The policy itself lives in `_shared/sandbox-html.ts` so the backend
 * standalone route and the in-chat iframe cannot drift apart.
 */
export {
  SANDBOX_PREVIEW_IFRAME as HTML_PREVIEW_SANDBOX,
  SANDBOX_CSP as HTML_PREVIEW_CSP,
  SANDBOX_HEIGHT_MESSAGE_TYPE as HTML_PREVIEW_MESSAGE_TYPE,
  SANDBOX_MIN_HEIGHT as HTML_PREVIEW_MIN_HEIGHT,
  SANDBOX_MAX_HEIGHT as HTML_PREVIEW_MAX_HEIGHT,
  buildSandboxDocument as buildSrcDoc,
  clampSandboxHeight as clampHeight,
} from "../../../../../_shared/sandbox-html";
