import type { FastifyInstance, FastifyReply } from "fastify";
import { SANDBOX_STANDALONE_HEADER_CSP } from "../../../_shared/sandbox-html";
import type { CustomElementScope } from "../../../_shared/types/custom-chat-elements";
import { CustomElementError, deleteElement, listElements, loadElement, readVersion, restoreVersion, saveElement } from "../features/custom-chat-elements/store";
import { RenderError, buildRenderDocument, createRestPathResolver } from "../features/custom-chat-elements/render";
import { PayloadError } from "../features/custom-chat-elements/payload";
import { createSnapshot, readSnapshot } from "../features/custom-chat-elements/snapshots";

interface ScopeQuery {
  scope?: CustomElementScope;
  workspaceRoot?: string;
  sessionId?: string;
}

function fail(reply: FastifyReply, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  const known =
    err instanceof CustomElementError || err instanceof RenderError || err instanceof PayloadError;
  return reply.code(known ? 400 : 500).send({ error: message });
}

/** Routes for browsing/editing custom chat elements and serving standalone renders. */
export function registerCustomChatElementsRoutes(app: FastifyInstance, dataDir: string) {
  app.get("/api/custom-chat-elements", async (request, reply) => {
    const q = request.query as ScopeQuery;
    try {
      return { elements: await listElements({ dataDir, ...q }) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/custom-chat-elements/save", async (request, reply) => {
    const body = request.body as ScopeQuery & {
      name?: string;
      title?: string;
      description?: string;
      html?: string;
      dataSchema?: Record<string, unknown>;
      sampleData?: unknown;
    };
    if (!body?.name) return reply.code(400).send({ error: "name is required" });
    if (typeof body.html !== "string" || body.html.length === 0) {
      return reply.code(400).send({ error: "html is required" });
    }
    try {
      const saved = await saveElement({
        dataDir,
        scope: body.scope,
        workspaceRoot: body.workspaceRoot,
        sessionId: body.sessionId,
        name: body.name,
        title: body.title ?? body.name,
        description: body.description ?? "",
        html: body.html,
        dataSchema: body.dataSchema,
        sampleData: body.sampleData,
      });
      return saved;
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get("/api/custom-chat-elements/snapshots/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const snapshot = await readSnapshot(dataDir, id);
    if (!snapshot) return reply.code(404).send({ error: "Snapshot not found or expired" });
    reply.header("Content-Security-Policy", SANDBOX_STANDALONE_HEADER_CSP);
    reply.header("Content-Type", "text/html; charset=utf-8");
    reply.header("Cache-Control", "no-store");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    return reply.send(snapshot.html);
  });

  app.post("/api/custom-chat-elements/:name/render", async (request, reply) => {
    const { name } = request.params as { name: string };
    const body = request.body as ScopeQuery & { data?: unknown; dataFile?: string; preview?: boolean };
    try {
      const workspaceRoot = body?.workspaceRoot;
      return await buildRenderDocument(
        {
          dataDir,
          name,
          scope: body?.scope,
          workspaceRoot,
          sessionId: body?.sessionId,
          data: body?.data,
          dataFile: body?.dataFile,
          preview: body?.preview === true,
        },
        createRestPathResolver({ dataDir, workspaceRoot, sessionId: body?.sessionId }),
      );
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/custom-chat-elements/:name/snapshot", async (request, reply) => {
    const { name } = request.params as { name: string };
    const body = request.body as ScopeQuery & { data?: unknown; dataFile?: string };
    try {
      const rendered = await buildRenderDocument(
        {
          dataDir,
          name,
          scope: body?.scope,
          workspaceRoot: body?.workspaceRoot,
          sessionId: body?.sessionId,
          data: body?.data,
          dataFile: body?.dataFile,
        },
        createRestPathResolver({ dataDir, workspaceRoot: body?.workspaceRoot, sessionId: body?.sessionId }),
      );
      return await createSnapshot({
        dataDir,
        name,
        scope: rendered.scope,
        version: rendered.version,
        html: rendered.html,
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get("/api/custom-chat-elements/:name/versions/:version", async (request, reply) => {
    const { name, version } = request.params as { name: string; version: string };
    const q = request.query as ScopeQuery;
    try {
      return await readVersion({ dataDir, ...q, name, version: Number(version) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/custom-chat-elements/:name/restore", async (request, reply) => {
    const { name } = request.params as { name: string };
    const body = request.body as ScopeQuery & { version?: number };
    if (typeof body?.version !== "number") {
      return reply.code(400).send({ error: "version is required" });
    }
    try {
      return await restoreVersion({ dataDir, ...body, name, version: body.version });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get("/api/custom-chat-elements/:name", async (request, reply) => {
    const { name } = request.params as { name: string };
    const q = request.query as ScopeQuery;
    try {
      return await loadElement({ dataDir, ...q, name });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete("/api/custom-chat-elements/:name", async (request, reply) => {
    const { name } = request.params as { name: string };
    const q = request.query as ScopeQuery;
    try {
      await deleteElement({ dataDir, ...q, name });
      return { deleted: true };
    } catch (err) {
      return fail(reply, err);
    }
  });
}
