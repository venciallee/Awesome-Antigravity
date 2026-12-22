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

export class McpStdioServer {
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
        const result = await entry.handler(toolArgs);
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
      let parsed: JsonRpcRequest;
      try {
        parsed = JSON.parse(trimmed) as JsonRpcRequest;
      } catch (error) {
        const errResponse = {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32700,
            message: `Parse error: ${error instanceof Error ? error.message : String(error)}`,
          },
        };
        output.write(`${JSON.stringify(errResponse)}\n`);
        return;
      }

      pending++;
      try {
        const response = await this.handleMessage(parsed);
        if (response) output.write(JSON.stringify(response) + '\n');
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
