/**
 * Custom chat elements — agent-authored, sandboxed HTML+JS blocks rendered
 * inline in chat. Shared DTOs + limits (backend store, REST, frontend UI).
 */

export type CustomElementScope = "session" | "project" | "global";

/** Project/workspace scope is the normal home for an element. */
export const CUSTOM_ELEMENT_DEFAULT_SCOPE: CustomElementScope = "project";

/** Directory name inside dataDir (global/session) and .agentHarness (project). */
export const CUSTOM_ELEMENT_DIR_NAME = "custom-chat-elements";

export const CUSTOM_ELEMENT_FILENAMES = {
  meta: "element.json",
  html: "element.html",
  historyDir: "history",
} as const;

export const CUSTOM_ELEMENT_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const CUSTOM_ELEMENT_HTML_MAX_BYTES = 256 * 1024;
export const CUSTOM_ELEMENT_DATA_MAX_BYTES = 256 * 1024;
export const CUSTOM_ELEMENT_SCHEMA_MAX_BYTES = 32 * 1024;

/** Previous versions kept per element (older ones are pruned). */
export const CUSTOM_ELEMENT_HISTORY_MAX = 20;

export const CUSTOM_ELEMENT_SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const CUSTOM_ELEMENT_SNAPSHOT_MAX = 200;

export interface CustomElementMeta {
  name: string;
  title: string;
  description: string;
  version: number;
  dataSchema?: Record<string, unknown>;
  sampleData?: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface CustomElementEntry extends CustomElementMeta {
  scope: CustomElementScope;
  path: string;
}

export interface CustomElementVersionInfo {
  version: number;
  savedAt: string;
  title: string;
}

export interface CustomElementDetail extends CustomElementEntry {
  html: string;
  versions: CustomElementVersionInfo[];
}

export interface CustomElementVersion extends CustomElementVersionInfo {
  html: string;
  description: string;
  dataSchema?: Record<string, unknown>;
  sampleData?: unknown;
}

/** Frozen render for a standalone tab: the document as it was rendered. */
export interface CustomElementSnapshot {
  id: string;
  name: string;
  scope: CustomElementScope;
  version: number;
  html: string;
  createdAt: string;
}
