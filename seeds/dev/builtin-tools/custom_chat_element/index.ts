/**
 * Builtin `custom_chat_element` tool — folder entry.
 *
 * Consolidated dispatcher: render | save | read | list | delete.
 * All storage / rendering work happens in ctx.services.customChatElements, so
 * this file stays a thin argument-mapping layer.
 */

type Scope = "session" | "project" | "global";

function fail(title: string, message: string) {
  return { title, output: message, metadata: { ok: false }, isError: true };
}

async function actionRender(args: any, ctx: any) {
  if (!args.name) return fail("Invalid action", "render requires `name`.");
  const svc = ctx.services.customChatElements;
  const rendered = await svc.render(
    {
      name: args.name,
      scope: args.scope as Scope | undefined,
      workspaceRoot: ctx.workspaceRoot,
      sessionId: ctx.sessionId,
      data: args.data,
      dataFile: args.dataFile,
    },
    (userPath: string) => ctx.resolveAccessiblePath(userPath),
  );
  return {
    title: `Rendered ${rendered.name}`,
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

async function actionSave(args: any, ctx: any) {
  if (!args.name) return fail("Invalid action", "save requires `name`.");
  if (!args.html) return fail("Invalid action", "save requires `html`.");
  const svc = ctx.services.customChatElements;
  const saved = await svc.save({
    name: args.name,
    scope: args.scope as Scope | undefined,
    workspaceRoot: ctx.workspaceRoot,
    sessionId: ctx.sessionId,
    title: args.title ?? args.name,
    description: args.description ?? "",
    html: args.html,
    dataSchema: args.dataSchema,
    sampleData: args.sampleData,
  });
  return {
    title: saved.created ? "Custom chat element created" : "Custom chat element updated",
    output: `${saved.created ? "Created" : "Updated"} custom chat element "${args.name}" in ${saved.scope} scope (v${saved.version}).`,
    metadata: { ok: true, name: args.name, scope: saved.scope, version: saved.version, created: saved.created },
  };
}

async function actionRead(args: any, ctx: any) {
  if (!args.name) return fail("Invalid action", "read requires `name`.");
  const svc = ctx.services.customChatElements;
  const element = await svc.load(args.name, args.scope as Scope | undefined, ctx.workspaceRoot, ctx.sessionId);
  return {
    title: `Custom chat element ${element.name}`,
    output:
      `${JSON.stringify({ ...element, html: undefined, versions: undefined }, null, 2)}\n` +
      `--- html (v${element.version}) ---\n${element.html}`,
    metadata: { ok: true, name: element.name, scope: element.scope, version: element.version },
  };
}

async function actionList(args: any, ctx: any) {
  const svc = ctx.services.customChatElements;
  const elements = await svc.list(args.scope as Scope | undefined, ctx.workspaceRoot, ctx.sessionId);
  return {
    title: "Custom chat elements",
    output: elements.length
      ? elements
          .map((e: any) => `- ${e.name} [${e.scope}] v${e.version} — ${e.title} — ${e.description}`)
          .join("\n")
      : "No custom chat elements yet. Create one with action=save.",
    metadata: { ok: true, count: elements.length },
  };
}

async function actionDelete(args: any, ctx: any) {
  if (!args.name) return fail("Invalid action", "delete requires `name`.");
  const svc = ctx.services.customChatElements;
  await svc.remove(args.name, args.scope as Scope | undefined, ctx.workspaceRoot, ctx.sessionId);
  return {
    title: "Custom chat element deleted",
    output: `Deleted custom chat element "${args.name}".`,
    metadata: { ok: true, name: args.name },
  };
}

export async function execute(args: any, ctx: any): Promise<any> {
  try {
    switch (args?.action) {
      case "render":
        return await actionRender(args, ctx);
      case "save":
        return await actionSave(args, ctx);
      case "read":
        return await actionRead(args, ctx);
      case "list":
        return await actionList(args, ctx);
      case "delete":
        return await actionDelete(args, ctx);
      default:
        return fail("Invalid action", `Unknown custom_chat_element action: "${String(args?.action)}".`);
    }
  } catch (err) {
    return fail("custom_chat_element failed", err instanceof Error ? err.message : String(err));
  }
}
