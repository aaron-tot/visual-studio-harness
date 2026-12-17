import type { JsonRpcNotification, JsonRpcRequest, JsonRpcResponse } from "../types";
import type { McpServerConfig } from "../../../../../_shared/types";
import type { McpTransport } from "../transport";
import { buildSpawnEnv } from "../spawn-env";

export class StdioTransport implements McpTransport {
  private proc: import("bun").Subprocess | null = null;
  private pending = new Map<
    string | number,
    { resolve: (v: JsonRpcResponse) => void; reject: (e: Error) => void; timer: Timer }
  >();
  private buffer = "";
  private closed = false;

  constructor(private config: McpServerConfig) {}

  async connect(): Promise<void> {
    const cmd = this.config.command;
    if (!cmd) throw new Error("stdio transport requires a command");

    this.proc = Bun.spawn({
      cmd: [cmd, ...(Array.isArray(this.config.args) ? this.config.args : [])],
      env: buildSpawnEnv({ baseEnv: process.env, overrides: this.config.env }),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    this.closed = false;

    const stdout = this.proc.stdout;
    if (stdout != null && typeof stdout !== "number") {
      stdout.pipeTo(
        new WritableStream({
          write: (chunk) => this.onData(chunk),
        })
      );
    }

    const stderr = this.proc.stderr;
    if (stderr != null && typeof stderr !== "number") {
      stderr.pipeTo(
        new WritableStream({
          write: (chunk) => {
            const text = new TextDecoder().decode(chunk).trim();
            if (text) console.debug(`[mcp:${this.config.name} stderr]`, text);
          },
        })
      );
    }

    const exited = this.proc.exited;
    exited.then((code) => {
      this.closed = true;
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`MCP server exited with code ${code}`));
        this.pending.delete(id);
      }
    });
  }

  async send(request: JsonRpcRequest, signal?: AbortSignal): Promise<JsonRpcResponse> {
    if (!this.proc || this.closed) throw new Error("MCP server not connected");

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
      const stdin = this.proc?.stdin;
      const written = stdin != null && typeof stdin !== "number" ? stdin.write(line) : 0;
      if (!written) {
        clearTimeout(timer);
        this.pending.delete(request.id);
        signal?.removeEventListener("abort", onAbort);
        reject(new Error("Failed to write to MCP server stdin"));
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
    if (this.proc) {
      this.proc.kill(9);
      this.proc = null;
    }
  }

  notify(message: JsonRpcNotification): void {
    if (!this.proc || this.closed) return;
    const line = JSON.stringify(message) + "\n";
    const stdin = this.proc.stdin;
    if (stdin != null && typeof stdin !== "number") stdin.write(line);
  }

  private onData(chunk: Uint8Array): void {
    this.buffer += new TextDecoder().decode(chunk);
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
