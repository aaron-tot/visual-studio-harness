import { z } from "zod";
import type { ToolDef, ToolResult } from "../types";
import {
  deleteElement,
  listElements,
  loadElement,
  saveElement,
} from "../../custom-chat-elements/store";
import { buildRenderDocument, createRestPathResolver } from "../../custom-chat-elements/render";

const scopeSchema = z.enum(["session", "project", "global"]);

const elementSchema = z.object({
  action: z
    .enum(["render", "save", "read", "list", "delete"])
    .describe("Operation: render | save | read | list | delete"),
  name: z.string().optional().describe("Element name (slug: lowercase letters, digits, hyphens)"),
  scope: scopeSchema
    .optional()
    .describe("Scope: project (default), session, global. Omitted on read/render/delete resolves session→project→global"),
  title: z.string().optional().describe("Human-readable title shown in the chat block (save)"),
  description: z.string().optional().describe("What the element is for — shown to the model in list (save)"),
  html: z.string().optional().describe("Element HTML + inline JS; read window.__DATA__ (save)"),
  dataSchema: z
    .record(z.unknown())
    .optional()
    .describe("Optional JSON Schema describing the data payload (save)"),
  sampleData: z.unknown().optional().describe("Optional sample payload for previews (save)"),
  data: z.unknown().optional().describe("Inline JSON payload for render (any JSON value)"),
  dataFile: z
    .string()
    .optional()
    .describe("Workspace-relative path to a JSON file to use as the payload instead of `data` (render)"),
});

function fail(title: string, message: string): ToolResult {
  return { title, output: message, metadata: { ok: false }, isError: true };
}

export const customChatElementTool: ToolDef = {
  name: "custom_chat_element",
  description:
    "Create, edit, delete, list and RENDER custom chat elements — agent-authored sandboxed HTML+JS blocks " +
    "shown inline in the chat message. Read skill:custom_chat_element first: it covers when to use an element " +
    "instead of markdown, the three scopes (project is the default), and how `data` vs `dataFile` saves tokens. " +
    "Set 'action' to pick the operation.",
  permissionDefault: "allow",
  inputSchema: elementSchema,
  execute: async (args, ctx) => {
    const base = {
      dataDir: ctx.dataDir,
      scope: args.scope,
      workspaceRoot: ctx.workspaceRoot,
      sessionId: ctx.sessionId,
    };
    const name = args.name?.trim();

    try {
      switch (args.action) {
        case "render": {
          if (!name) return fail("Invalid action", "render requires `name`.");
          const rendered = await buildRenderDocument(
            {
              ...base,
              name,
              data: args.data,
              dataFile: args.dataFile,
            },
            createRestPathResolver({
              dataDir: ctx.dataDir,
              workspaceRoot: ctx.workspaceRoot,
              sessionId: ctx.sessionId,
            }),
          );
          return {
            title: `Rendered ${name}`,
            output:
              `Rendered custom chat element "${rendered.name}" (scope: ${rendered.scope}, v${rendered.version}, ` +
              `${rendered.dataBytes} bytes of data from ${rendered.source}).`,
            metadata: {
              ok: true,
              name: rendered.name,
              scope: rendered.scope,
              version: rendered.version,
              dataBytes: rendered.dataBytes,
              source: rendered.source,
            },
          };
        }
        case "save": {
          if (!name) return fail("Invalid action", "save requires `name`.");
          if (!args.html) return fail("Invalid action", "save requires `html`.");
          const saved = await saveElement({
            ...base,
            name,
            title: args.title ?? name,
            description: args.description ?? "",
            html: args.html,
            dataSchema: args.dataSchema,
            sampleData: args.sampleData,
          });
          return {
            title: saved.created ? "Custom chat element created" : "Custom chat element updated",
            output: `${saved.created ? "Created" : "Updated"} custom chat element "${name}" in ${saved.scope} scope (v${saved.version}).`,
            metadata: { ok: true, name, scope: saved.scope, version: saved.version, created: saved.created },
          };
        }
        case "read": {
          if (!name) return fail("Invalid action", "read requires `name`.");
          const element = await loadElement({ ...base, name });
          return {
            title: `Custom chat element ${element.name}`,
            output:
              `${JSON.stringify({ ...element, html: undefined, versions: undefined }, null, 2)}\n` +
              `--- html (v${element.version}) ---\n${element.html}`,
            metadata: { ok: true, name: element.name, scope: element.scope, version: element.version },
          };
        }
        case "list": {
          const elements = await listElements(base);
          return {
            title: "Custom chat elements",
            output: elements.length
              ? elements
                  .map((e) => `- ${e.name} [${e.scope}] v${e.version} — ${e.title} — ${e.description}`)
                  .join("\n")
              : "No custom chat elements yet. Create one with action=save.",
            metadata: { ok: true, count: elements.length },
          };
        }
        case "delete": {
          if (!name) return fail("Invalid action", "delete requires `name`.");
          await deleteElement({ ...base, name });
          return {
            title: "Custom chat element deleted",
            output: `Deleted custom chat element "${name}".`,
            metadata: { ok: true, name },
          };
        }
        default:
          return fail("Invalid action", `Unknown custom_chat_element action: "${String(args.action)}".`);
      }
    } catch (err) {
      return fail("custom_chat_element failed", err instanceof Error ? err.message : String(err));
    }
  },
};

export const customChatElementActions = ["render", "save", "read", "list", "delete"] as const;
