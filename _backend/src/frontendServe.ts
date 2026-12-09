import type { FastifyInstance } from "fastify";
import { FRONTEND_ASSETS } from "./generated/frontend-assets";

const cache = new Map<string, Buffer>();

function decode(path: string): Buffer | null {
  const asset = FRONTEND_ASSETS[path];
  if (!asset) return null;
  let buf = cache.get(path);
  if (!buf) {
    buf = Buffer.from(asset.base64, "base64");
    cache.set(path, buf);
  }
  return buf;
}

function normalizeUrlPath(url: string): string {
  let path = url.split("?")[0] || "/";
  if (!path.startsWith("/")) path = "/" + path;
  if (path !== "/" && path.endsWith("/")) path = path.slice(0, -1);
  if (path === "/") return "/index.html";
  return path;
}

export function hasEmbeddedFrontend(): boolean {
  return Object.keys(FRONTEND_ASSETS).length > 0;
}

/**
 * Entry documents and the service worker must never be reused from cache: a new
 * binary ships a new hashed bundle, and a cached index.html (or a stale
 * precache list) hides every UI change behind an old page. Hashed assets are
 * still cacheable — their names change when their content does.
 */
const NO_STORE_PATHS = new Set(["/index.html", "/sw.js", "/registerSW.js", "/manifest.webmanifest"]);

function cacheHeaders(path: string): Record<string, string> {
  if (NO_STORE_PATHS.has(path)) {
    return { "Cache-Control": "no-store, must-revalidate" };
  }
  return { "Cache-Control": "public, max-age=31536000, immutable" };
}

export function registerEmbeddedFrontend(app: FastifyInstance): void {
  app.setNotFoundHandler((req, reply) => {
    // Let API/WS 404s stay as 404
    if (req.url.startsWith("/api") || req.url === "/chat") {
      return reply.code(404).send({ error: "Not found" });
    }

    const path = normalizeUrlPath(req.url);
    const exact = decode(path);
    if (exact) {
      const mime = FRONTEND_ASSETS[path]!.mime;
      return reply.headers(cacheHeaders(path)).type(mime).send(exact);
    }

    // SPA fallback
    const index = decode("/index.html");
    if (index) {
      return reply.headers(cacheHeaders("/index.html")).type("text/html").send(index);
    }

    return reply.code(404).send("Frontend not embedded. Run bun run prod to build.");
  });

  console.log(`Serving embedded frontend (${Object.keys(FRONTEND_ASSETS).length} files)`);
}
