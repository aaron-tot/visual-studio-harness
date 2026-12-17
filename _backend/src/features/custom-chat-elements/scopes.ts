import { join, resolve } from "node:path";
import { existsSync } from "node:fs";
import {
  CUSTOM_ELEMENT_DIR_NAME,
  type CustomElementScope,
} from "../../../../_shared/types/custom-chat-elements";

/**
 * Scope directories for custom chat elements.
 * Mirrors audits/notes: project lives in the workspace, session in the data
 * dir under the session, global in the data dir root.
 */
export function resolveElementsDir(
  dataDir: string,
  scope: CustomElementScope | undefined,
  workspaceRoot?: string,
  sessionId?: string,
): string | null {
  switch (scope) {
    case "project":
      if (!workspaceRoot) return null;
      return join(resolve(workspaceRoot), ".agentHarness", CUSTOM_ELEMENT_DIR_NAME);
    case "session":
      if (!sessionId) return null;
      return join(dataDir, "session", sessionId, CUSTOM_ELEMENT_DIR_NAME);
    default:
      return join(dataDir, CUSTOM_ELEMENT_DIR_NAME);
  }
}

/** Scope search order used whenever the caller does not pin a scope. */
export function scopeSearchOrder(
  workspaceRoot?: string,
  sessionId?: string,
): CustomElementScope[] {
  const scopes: CustomElementScope[] = [];
  if (sessionId) scopes.push("session");
  if (workspaceRoot) scopes.push("project");
  scopes.push("global");
  return scopes;
}

/** All scope directories for a data dir / workspace / session combination. */
export function allElementsDirs(
  dataDir: string,
  workspaceRoot?: string,
  sessionId?: string,
): { scope: CustomElementScope; dir: string }[] {
  return scopeSearchOrder(workspaceRoot, sessionId)
    .map((scope) => ({ scope, dir: resolveElementsDir(dataDir, scope, workspaceRoot, sessionId) }))
    .filter((entry): entry is { scope: CustomElementScope; dir: string } => entry.dir !== null);
}

/** Resolve the scope an element currently lives in (session → project → global). */
export function findElementScope(
  name: string,
  dataDir: string,
  workspaceRoot?: string,
  sessionId?: string,
): CustomElementScope | null {
  for (const { scope, dir } of allElementsDirs(dataDir, workspaceRoot, sessionId)) {
    if (existsSync(join(dir, name))) return scope;
  }
  return null;
}
