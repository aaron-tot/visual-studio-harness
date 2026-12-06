import type { FastifyInstance, FastifyReply } from "fastify";
import type { DictationEngine } from "../features/dictation/engine";
import { DictationError } from "../features/dictation/wire";

/**
 * `/api/dictation/*` — the frontend never talks to the vox port directly and
 * never sees the engine token; every call is proxied and error-mapped here.
 */
export function registerDictationRoutes(app: FastifyInstance, engine: DictationEngine): void {
  const run = async (reply: FastifyReply, action: () => Promise<unknown>) => {
    try {
      return await action();
    } catch (error) {
      if (error instanceof DictationError) {
        reply.code(error.status);
        return { error: error.message, code: error.code };
      }
      app.log.error({ err: error }, "dictation request failed");
      reply.code(500);
      return { error: String(error), code: "dictation_error" };
    }
  };

  app.get("/api/dictation/status", (_req, reply) => run(reply, () => engine.status()));

  app.post<{ Body: { enginePath?: string } | undefined }>("/api/dictation/probe", (req, reply) =>
    run(reply, () => engine.probe(req.body?.enginePath)),
  );

  app.post("/api/dictation/preload", (_req, reply) => run(reply, () => engine.loadModel()));

  app.post("/api/dictation/unload", (_req, reply) => run(reply, () => engine.unloadModel()));

  app.get("/api/dictation/models", (_req, reply) => run(reply, () => engine.models()));

  app.get("/api/dictation/devices", (_req, reply) => run(reply, () => engine.devices()));

  app.post("/api/dictation/session", (_req, reply) => run(reply, () => engine.startSession()));

  app.get<{ Params: { id: string } }>("/api/dictation/session/:id", (req, reply) =>
    run(reply, () => engine.getSession(req.params.id)),
  );

  app.post<{ Params: { id: string } }>("/api/dictation/session/:id/stop", (req, reply) =>
    run(reply, () => engine.stopSession(req.params.id)),
  );

  app.delete<{ Params: { id: string } }>("/api/dictation/session/:id", (req, reply) =>
    run(reply, () => engine.stopSession(req.params.id, true)),
  );
}
