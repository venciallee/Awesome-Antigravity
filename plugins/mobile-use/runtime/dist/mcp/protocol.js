import { createInterface } from 'node:readline';

                                    
               
                      
                                       
 

                             
                                  
                                                      

                                
                             
                                              
                    
 

                                                                                       

                          
                 
                              
                 
                                   
 

export class McpStdioServer {
                   serverInfo                                   ;
                   tools = new Map                                                             ();

  constructor(serverInfo                                   ) {
    this.serverInfo = serverInfo;
  }

  registerTool(def                   , handler                )       {
    this.tools.set(def.name, { def, handler });
  }

  listTools()                      {
    return [...this.tools.values()].map((t) => t.def);
  }

  async handleMessage(msg                )                                          {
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

    if (method === 'tools/call') {
      const toolName = typeof params?.name === 'string' ? params.name : '';
      const toolArgs =
        params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? (params.arguments                           )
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
        const err = error                             ;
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
    input                        = process.stdin,
    output                        = process.stdout,
    onDrained             ,
  )       {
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
      let parsed                ;
      try {
        parsed = JSON.parse(trimmed)                  ;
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

export function jsonToolResult(data                         , extraContent                    )                {
  return {
    structuredContent: data,
    content: [
      ...(extraContent ?? []),
      { type: 'text', text: JSON.stringify(data, null, 2) },
    ],
  };
}
