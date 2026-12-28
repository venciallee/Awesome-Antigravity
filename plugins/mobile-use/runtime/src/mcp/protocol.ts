import { createInterface } from 'node:readline';

export interface McpToolDefinition {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description?: string;
  mimeType: string;
  _meta?: Record<string, unknown>;
}

export interface McpResourceContent {
  uri: string;
  mimeType: string;
  text: string;
  _meta?: Record<string, unknown>;
}

export type McpResourceHandler = () => Promise<McpResourceContent> | McpResourceContent;

export type McpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface McpToolResult {
  content: McpContentBlock[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export type McpToolHandler = (args: Record<string, unknown>) => Promise<McpToolResult>;

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function errorReply(id: JsonRpcRequest['id'], code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function isRequestObject(value: unknown): value is JsonRpcRequest {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class McpStdioServer {
  clientName?: string;
  runTool?: (name: string, args: Record<string, unknown>, run: () => Promise<McpToolResult>) => Promise<McpToolResult>;
  private readonly serverInfo: { name: string; version: string };
  private readonly tools = new Map<string, { def: McpToolDefinition; handler: McpToolHandler }>();
  private readonly resources = new Map<string, { def: McpResourceDefinition; handler: McpResourceHandler }>();

  constructor(serverInfo: { name: string; version: string }) {
    this.serverInfo = serverInfo;
  }

  registerTool(def: McpToolDefinition, handler: McpToolHandler): void {
    this.tools.set(def.name, { def, handler });
  }

  listTools(): McpToolDefinition[] {
    return [...this.tools.values()].map((t) => t.def);
  }

  registerResource(def: McpResourceDefinition, handler: McpResourceHandler): void {
    this.resources.set(def.uri, { def, handler });
  }

  listResources(): McpResourceDefinition[] {
    return [...this.resources.values()].map((r) => r.def);
  }

  async handleMessage(msg: JsonRpcRequest): Promise<Record<string, unknown> | null> {
    const { id, method, params } = msg;

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return null;
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'initialize') {
      const client = params?.clientInfo as { name?: unknown } | undefined;
      if (typeof client?.name === 'string') this.clientName = client.name;
      const requestedVersion =
        typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: requestedVersion,
          capabilities: {
            tools: {},
            ...(this.resources.size > 0 ? { resources: {} } : {}),
          },
          serverInfo: this.serverInfo,
        },
      };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: this.listTools(),
        },
      };
    }

    if (method === 'resources/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          resources: this.listResources(),
        },
      };
    }

    if (method === 'resources/read') {
      const uri = typeof params?.uri === 'string' ? params.uri : '';
      const entry = this.resources.get(uri);
      if (!entry) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32002,
            message: `Unknown resource: ${uri}`,
          },
        };
      }
      const content = await entry.handler();
      return {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [content],
        },
      };
    }

    if (method === 'tools/call') {
      const toolName = typeof params?.name === 'string' ? params.name : '';
      const toolArgs =
        params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};

      const entry = this.tools.get(toolName);
      if (!entry) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32601,
            message: `Unknown tool: ${toolName}`,
          },
        };
      }

      try {
        const run = () => entry.handler(toolArgs);
        const result = await (this.runTool ? this.runTool(toolName, toolArgs, run) : run());
        return {
          jsonrpc: '2.0',
          id,
          result,
        };
      } catch (error) {
        const err = error as Error & { code?: string };
        const payload = {
          ok: false,
          code: err.code ?? 'TOOL_ERROR',
          error: err.message || String(error),
        };
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            structuredContent: payload,
            content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
          },
        };
      }
    }

    if (id === undefined) {
      return null;
    }

    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Method not found: ${method}`,
      },
    };
  }

  listen(
    input: NodeJS.ReadableStream = process.stdin,
    output: NodeJS.WritableStream = process.stdout,
    onDrained?: () => void,
  ): void {
    const rl = createInterface({ input, crlfDelay: Infinity });
    let pending = 0;
    let closed = false;
    rl.on('close', () => {
      closed = true;
      if (!pending) onDrained?.();
    });
    rl.on('line', async (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const reply = (message: Record<string, unknown>) => output.write(`${JSON.stringify(message)}\n`);
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch (error) {
        reply(errorReply(null, -32700, `Parse error: ${error instanceof Error ? error.message : String(error)}`));
        return;
      }
      if (!isRequestObject(parsed)) {
        reply(errorReply(null, -32600, 'Invalid Request: expected a JSON-RPC object.'));
        return;
      }

      pending++;
      try {
        const response = await this.handleMessage(parsed);
        if (response) reply(response);
      } catch (error) {
        // An unhandled rejection here would end the whole MCP server.
        reply(errorReply(parsed.id, -32603, error instanceof Error ? error.message : String(error)));
      } finally {
        pending--;
        if (pending === 0 && closed) onDrained?.();
      }
    });
  }
}

export function jsonToolResult(data: Record<string, unknown>, extraContent?: McpContentBlock[]): McpToolResult {
  return {
    structuredContent: data,
    content: [
      ...(extraContent ?? []),
      { type: 'text', text: JSON.stringify(data, null, 2) },
    ],
  };
}
