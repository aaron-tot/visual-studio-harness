import type { JsonRpcNotification, JsonRpcRequest, JsonRpcResponse } from "../types";
import type { McpServerConfig } from "../../../../../_shared/types";
import type { McpTransport } from "../transport";

export class HttpTransport implements McpTransport {
  constructor(private config: McpServerConfig) {}

  async connect(): Promise<void> {
    if (!this.config.url) throw new Error("http transport requires a url");
  }

  async send(request: JsonRpcRequest, signal?: AbortSignal): Promise<JsonRpcResponse> {
    const url = this.config.url;
    if (!url) throw new Error("http transport requires a url");

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(this.config.headers ?? {}),
    };

    const ac = new AbortController();
    const onAbort = () => ac.abort();
    signal?.addEventListener("abort", onAbort);
    const timer = setTimeout(() => ac.abort(), 30_000);

    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: request.jsonrpc,
          id: request.id,
          method: request.method,
          params: request.params,
        }),
        signal: ac.signal,
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} from ${url}${errBody ? `: ${errBody.slice(0, 300)}` : ""}`);
      }

      const body = await res.text();
      const parsed = tryParseJsonRpc(body);
      if (parsed) return parsed;

      throw new Error(`Invalid JSON-RPC response from ${url}`);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async disconnect(): Promise<void> {
    // no-op for HTTP
  }

  notify(message: JsonRpcNotification): void {
    const url = this.config.url;
    if (!url) return;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(this.config.headers ?? {}),
    };
    void fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
    }).catch(() => {});
  }
}

function tryParseJsonRpc(body: string): JsonRpcResponse | null {
  const trimmed = body.trim();
  if (!trimmed.startsWith("{")) {
    for (const line of body.split("\n")) {
      if (!line.startsWith("data: ")) continue;
      const hit = tryParseJsonRpc(line.slice(6));
      if (hit) return hit;
    }
    return null;
  }
  try {
    return JSON.parse(trimmed) as JsonRpcResponse;
  } catch {
    return null;
  }
}
