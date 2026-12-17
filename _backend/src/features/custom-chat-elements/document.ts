import { buildSandboxDocument, escapeJsonForScript } from "../../../../_shared/sandbox-html";
import type { CustomElementScope } from "../../../../_shared/types/custom-chat-elements";

export interface ElementDocumentInput {
  name: string;
  scope: CustomElementScope;
  version: number;
  html: string;
  data: unknown;
}

/**
 * Build the document rendered for one element instance.
 *
 * The element's own inline JS reads `window.__DATA__` (the payload) and
 * `window.__ELEMENT__` ({name, scope, version}). Both are injected in the head
 * with `<` escaped, so the payload cannot terminate the script tag.
 */
export function buildElementDocument(input: ElementDocumentInput): string {
  const meta = { name: input.name, scope: input.scope, version: input.version };
  const headScript =
    `<script>window.__DATA__ = ${escapeJsonForScript(input.data)};` +
    `window.__ELEMENT__ = ${escapeJsonForScript(meta)};</script>`;
  return buildSandboxDocument(input.html, { headScript });
}
