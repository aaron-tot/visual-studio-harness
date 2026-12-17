import type { JsonRpcNotification, JsonRpcRequest, JsonRpcResponse } from "../types";
import type { McpServerConfig } from "../../../../../_shared/types";
import type { McpTransport } from "../transport";

export class TcpTransport implements McpTransport {
  private socket: import("bun").TCPSocket | null = null;
  private pending = new Map<
    string | number,
    { resolve: (v: JsonRpcResponse) => void; reject: (e: Error) => void; timer: Timer }
  >();
  private buffer = "";
  private closed = false;

  constructor(private config: McpServerConfig) {}

  async connect(): Promise<void> {
    const addr = this.config.url || "127.0.0.1:9876";
    const [host, portStr] = addr.split(":");
    const port = parseInt(portStr, 10);
    if (!host || isNaN(port)) throw new Error(`tcp transport requires host:port, got "${addr}"`);

    this.socket = await Bun.connect({
      hostname: host,
      port,
      socket: {
        data: (_, data) => this.onData(data),
        error: (_, err) => {
          console.error(`[mcp:${this.config.name} tcp error]`, err);
          this.closed = true;
        },
        end: () => {
          this.closed = true;
          for (const [id, p] of this.pending) {
            clearTimeout(p.timer);
            p.reject(new Error("MCP TCP server closed connection"));
            this.pending.delete(id);
          }
        },
        drain: () => {},
      },
    });
  }

  async send(request: JsonRpcRequest, signal?: AbortSignal): Promise<JsonRpcResponse> {
    if (!this.socket || this.closed) throw new Error("MCP TCP server not connected");

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(request.id);
        reject(new Error(`MCP request timed out: ${request.method}`));
      }, 30_000);

      const onAbort = () => {
        clearTimeout(timer);
        this.pending.delete(request.id);
        reject(new Error("Request aborted"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      this.pending.set(request.id, {
        resolve: (v) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(v);
        },
        reject: (e) => {
          signal?.removeEventListener("abort", onAbort);
          reject(e);
        },
        timer,
      });

      const line = JSON.stringify(request) + "\n";
      const written = this.socket?.write(line) ?? 0;
      if (!written) {
        clearTimeout(timer);
        this.pending.delete(request.id);
        signal?.removeEventListener("abort", onAbort);
        reject(new Error("Failed to write to MCP TCP server"));
      }
    });
  }

  async disconnect(): Promise<void> {
    this.closed = true;
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("MCP server disconnected"));
      this.pending.delete(id);
    }
    if (this.socket) {
      this.socket.end();
      this.socket = null;
    }
  }

  notify(message: JsonRpcNotification): void {
    if (!this.socket || this.closed) return;
    const line = JSON.stringify(message) + "\n";
    this.socket.write(line);
  }

  private onData(data: Buffer): void {
    this.buffer += new TextDecoder().decode(data);
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() || "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const msg = JSON.parse(trimmed) as JsonRpcResponse;
        if (msg.id !== undefined && msg.id !== null) {
          const pending = this.pending.get(msg.id);
          if (pending) {
            clearTimeout(pending.timer);
            this.pending.delete(msg.id);
            if (msg.error) {
              pending.reject(new Error(msg.error.message));
            } else {
              pending.resolve(msg);
            }
          }
        }
      } catch {
        // ignore malformed JSON lines
      }
    }
  }
}
