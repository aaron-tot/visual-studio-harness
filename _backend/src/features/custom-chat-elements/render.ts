import { classifyPath } from "../tools/sandbox";
import { EXTERNAL_DIRECTORY_PREFIX } from "../tools/path-access";
import { resolveToolPermission } from "../tools/perms/resolve";
import { loadElement } from "./store";
import { resolvePayload } from "./payload";
import { validateAgainstSchema } from "./schema-validate";
import { buildElementDocument } from "./document";
import type { CustomElementScope } from "../../../../_shared/types/custom-chat-elements";

export class RenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RenderError";
  }
}

export interface RenderRequest {
  dataDir: string;
  name: string;
  scope?: CustomElementScope;
  workspaceRoot?: string;
  sessionId?: string;
  data?: unknown;
  dataFile?: string;
  /** Settings preview: render the markup as-is, skipping dataSchema validation. */
  preview?: boolean;
}

export type PathResolver = (userPath: string) => Promise<string>;

export interface RenderResult {
  name: string;
  title: string;
  scope: CustomElementScope;
  version: number;
  html: string;
  source: "inline" | "file";
  dataBytes: number;
}

/**
 * Non-interactive path guard for the REST render/snapshot endpoints: same
 * policy as the tool's resolveAccessiblePath, except an "ask" verdict is
 * refused instead of prompting (there is no UI in a route handler).
 */
export function createRestPathResolver(params: {
  dataDir: string;
  workspaceRoot?: string;
  sessionId?: string;
  toolName?: string;
}): PathResolver {
  const toolName = params.toolName ?? "custom_chat_element";
  return async (userPath: string) => {
    if (!params.workspaceRoot) {
      throw new Error("No workspace root: only workspace-relative dataFile paths are allowed.");
    }
    const classified = classifyPath(params.workspaceRoot, userPath);
    if (!classified.outsideWorkspace) return classified.abs;

    const mode = await resolveToolPermission(EXTERNAL_DIRECTORY_PREFIX + toolName, {
      dataDir: params.dataDir,
      sessionId: params.sessionId,
      workspaceRoot: params.workspaceRoot,
    });
    if (mode === "allow") return classified.abs;
    if (mode === "deny") {
      throw new Error(`external_directory:${toolName} is denied — cannot read "${userPath}".`);
    }
    throw new Error(
      `external_directory:${toolName} requires interactive permission approval — move the data file inside the workspace or render with inline data.`,
    );
  };
}

/**
 * Validate the payload against the element's dataSchema and build the document
 * that renders it. Shared by the chat render endpoint, the snapshot endpoint
 * and the custom_chat_element tool.
 */
export async function buildRenderDocument(
  request: RenderRequest,
  resolvePath: PathResolver,
): Promise<RenderResult> {
  const element = await loadElement({
    dataDir: request.dataDir,
    scope: request.scope,
    workspaceRoot: request.workspaceRoot,
    sessionId: request.sessionId,
    name: request.name,
  });

  const payload = await resolvePayload(
    { data: request.data, dataFile: request.dataFile },
    resolvePath,
  );

  const validation = request.preview
    ? { ok: true, errors: [] }
    : validateAgainstSchema(element.dataSchema, payload.value);
  if (!validation.ok) {
    const details = validation.errors
      .map((error) => `- ${error.path}: ${error.message}`)
      .join("\n");
    throw new RenderError(
      `Data does not match element "${element.name}" dataSchema (v${element.version}):\n` +
        `${details}\nSchema: ${JSON.stringify(element.dataSchema)}`,
    );
  }

  return {
    name: element.name,
    title: element.title,
    scope: element.scope,
    version: element.version,
    html: buildElementDocument({
      name: element.name,
      scope: element.scope,
      version: element.version,
      html: element.html,
      data: payload.value,
    }),
    source: payload.source,
    dataBytes: payload.bytes,
  };
}
