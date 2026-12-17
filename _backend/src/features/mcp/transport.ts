import type { JsonRpcNotification, JsonRpcRequest, JsonRpcResponse } from "./types";
import type { McpServerConfig } from "../../../../_shared/types";
import { HttpTransport } from "./transports/http";
import { StdioTransport } from "./transports/stdio";
import { TcpTransport } from "./transports/tcp";

export interface McpTransport {
  connect(): Promise<void>;
  send(request: JsonRpcRequest, signal?: AbortSignal): Promise<JsonRpcResponse>;
  notify(message: JsonRpcNotification): void;
  disconnect(): Promise<void>;
}

export function createTransport(server: McpServerConfig): McpTransport {
  if (server.transport === "stdio") {
    return new StdioTransport(server);
  }
  if (server.transport === "tcp") {
    return new TcpTransport(server);
  }
  return new HttpTransport(server);
}
