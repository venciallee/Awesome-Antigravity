import { Buffer } from "node:buffer";

export const SERVER_INFO = {
  name: "gemini-app-mcp",
  version: "0.1.0",
};

export const PROTOCOL_VERSION = "2024-11-05";

export const TOOL_DEFINITIONS = [
  {
    name: "gemini_dispatch",
    description:
      "Shares a complete committed snapshot and prompt with the current Gemini account. Returns waiting_user_approval. A human must review the local dialog. Never click it for the user. Stop on ambiguity, refusal or timeout. Review security, privacy and compliance before accepting results.",
    inputSchema: {
      type: "object",
      properties: {
        repo_path: {
          type: "string",
          description: "Absolute path to an authorized source git repository.",
        },
        prompt: {
          type: "string",
          description: "Clear coding task instructions for Gemini Mac Task.",
        },
        base_ref: {
          type: "string",
          description: "Committed git ref/SHA to snapshot (defaults to HEAD).",
          default: "HEAD",
        },
      },
      required: ["repo_path", "prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "gemini_status",
    description:
      "Return the persisted status of a Gemini task (or the current active/latest task). Optionally performs a single lightweight probe.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: {
          type: "string",
          description: "Optional task ID. Defaults to the active locked or most recent task.",
        },
        probe: {
          type: "boolean",
          description: "If true, performs one live poll against Gemini Mac before returning.",
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "gemini_wait",
    description:
      "Wait locally. On needs_parent, inspect gemini_result and handle authorized setup and external checks in the parent. Never treat handoff as permission. Monitoring never approves permissions. Return unresolved decisions to the user.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: {
          type: "string",
          description: "Optional task ID. Defaults to the active task.",
        },
        timeout_ms: {
          type: "integer",
          description: "Short wait timeout in milliseconds (default 25000, max 120000).",
          minimum: 100,
          maximum: 120000,
        },
        poll_interval_ms: {
          type: "integer",
          description: "Local polling interval in milliseconds (default 2000).",
          minimum: 20,
          maximum: 30000,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "gemini_result",
    description:
      "Check handoff and commit_verified. Parent owns environment, external tests and separately authorized deployment. Git checks include new commit SHA, parent commit check, working tree cleanliness, diffstat, and receipt SHA check. Never merges into the source repository or pushes.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: {
          type: "string",
          description: "Optional task ID. Defaults to the active or most recent task.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "gemini_feedback",
    description:
      "Request local user approval for rework in the EXISTING conversation. Returns waiting_user_approval. Never answer the dialog for the user. Verifies the unique task marker and attached workspace folder before sending, and never touches other conversations or non-empty drafts.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: {
          type: "string",
          description: "Task ID to send rework feedback to.",
        },
        feedback: {
          type: "string",
          description: "Rework instructions for Gemini to apply on the existing task branch.",
        },
      },
      required: ["task_id", "feedback"],
      additionalProperties: false,
    },
  },
  {
    name: "gemini_cancel",
    description:
      "Stop the active Gemini task (clicks stop_button if running in the verified conversation) and release the global single-task lock.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: {
          type: "string",
          description: "Explicit ID of the task to stop.",
        },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
];

export class StdioMcpServer {
  constructor({ orchestrator, input = process.stdin, output = process.stdout }) {
    this.orchestrator = orchestrator;
    this.input = input;
    this.output = output;
    this.buffer = Buffer.alloc(0);
    this.framing = null; // "lsp" (Content-Length) or "ndjson" (newline-delimited)
    this.started = false;
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.input.on("data", (chunk) => this.onData(chunk));
  }

  onData(chunk) {
    this.buffer = Buffer.concat([
      this.buffer,
      Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"),
    ]);
    this.drainBuffer();
  }

  drainBuffer() {
    while (this.buffer.length > 0) {
      // Detect framing on first non-whitespace bytes
      const preview = this.buffer.subarray(0, 64).toString("utf8");
      if (/^Content-Length\s*:/i.test(preview)) {
        this.framing = "lsp";
        const headerEnd = this.buffer.indexOf("\r\n\r\n");
        if (headerEnd === -1) return;
        const headerStr = this.buffer.subarray(0, headerEnd).toString("utf8");
        const match = headerStr.match(/Content-Length\s*:\s*(\d+)/i);
        if (!match) {
          this.buffer = this.buffer.subarray(headerEnd + 4);
          continue;
        }
        const length = Number.parseInt(match[1], 10);
        const bodyStart = headerEnd + 4;
        if (this.buffer.length < bodyStart + length) return;
        const body = this.buffer.subarray(bodyStart, bodyStart + length).toString("utf8");
        this.buffer = this.buffer.subarray(bodyStart + length);
        this.handleRawMessage(body);
      } else {
        const nlIdx = this.buffer.indexOf("\n");
        if (nlIdx === -1) return;
        if (!this.framing) this.framing = "ndjson";
        const line = this.buffer.subarray(0, nlIdx).toString("utf8").trim();
        this.buffer = this.buffer.subarray(nlIdx + 1);
        if (line) {
          this.handleRawMessage(line);
        }
      }
    }
  }

  sendMessage(msg) {
    const json = JSON.stringify(msg);
    if (this.framing === "lsp") {
      const byteLen = Buffer.byteLength(json, "utf8");
      this.output.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      this.output.write(`${json}\n`);
    }
  }

  async handleRawMessage(raw) {
    let req;
    try {
      req = JSON.parse(raw);
    } catch {
      this.sendMessage({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      return;
    }

    if (!req || typeof req.method !== "string" || req.jsonrpc !== "2.0") {
      this.sendMessage({jsonrpc:"2.0", id:null, error:{code:-32600,message:"Invalid Request"}});
      return;
    }
    const { id, method, params } = req;
    const isNotification = id === undefined;

    try {
      const result = await this.dispatchMethod(method, params || {});
      if (!isNotification) {
        this.sendMessage({ jsonrpc: "2.0", id, result });
      }
    } catch (err) {
      if (!isNotification) {
        this.sendMessage({
          jsonrpc: "2.0",
          id,
          error: {
            code: typeof err.rpcCode === "number" ? err.rpcCode : -32603,
            message: err.message || "Internal error",
            data: err.code ? { code: err.code } : undefined,
          },
        });
      }
    }
  }

  async dispatchMethod(method, params) {
    switch (method) {
      case "initialize": {
        const clientVersion = params?.protocolVersion;
        return {
          protocolVersion:
            typeof clientVersion === "string" && clientVersion.length > 0
              ? clientVersion
              : PROTOCOL_VERSION,
          capabilities: {
            tools: {},
          },
          serverInfo: SERVER_INFO,
        };
      }
      case "notifications/initialized":
      case "initialized":
        return {};
      case "ping":
        return {};
      case "tools/list":
        return { tools: TOOL_DEFINITIONS };
      case "tools/call":
        return this.handleToolCall(params);
      default: {
        const err = new Error(`Method not found: ${method}`);
        err.rpcCode = -32601;
        throw err;
      }
    }
  }

  async handleToolCall({ name, arguments: args = {} }) {
    const handlers = {
      gemini_dispatch: (a) => this.orchestrator.dispatch(a),
      gemini_status: (a) => this.orchestrator.status(a),
      gemini_wait: (a) => this.orchestrator.wait(a),
      gemini_result: (a) => this.orchestrator.result(a),
      gemini_feedback: (a) => this.orchestrator.feedback(a),
      gemini_cancel: (a) => this.orchestrator.cancel(a),
    };

    const handler = handlers[name];
    if (!Object.hasOwn(handlers, name)) {
      const err = new Error(`Unknown tool: ${name}`);
      err.rpcCode = -32602;
      throw err;
    }

    try {
      const schema = TOOL_DEFINITIONS.find(tool => tool.name === name).inputSchema;
      if (!args || typeof args !== "object" || Array.isArray(args) ||
          Object.keys(args).some(key => !Object.hasOwn(schema.properties, key))) {
        throw new Error("Unexpected tool input. Approval overrides are not accepted.");
      }
      if (["gemini_feedback", "gemini_cancel"].includes(name) &&
          (typeof args?.task_id !== "string" || !args.task_id.trim())) {
        throw new Error("Provide an explicit task_id to change a task.");
      }
      const payload = await handler(args || {});
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(payload, null, 2),
          },
        ],
        structuredContent: payload,
        isError: false,
      };
    } catch (err) {
      const errorPayload = {
        error: err.code || "TOOL_ERROR",
        message: err.code === "GIT_COMMAND_FAILED" ? "Git operation failed. Inspect the checkout locally." : err.message,
        ...(err.code === "USER_DECLINED"
          ? { decision: "declined", retry: false }
          : { decision: "user_review_required", retry: false }),
        ...(err.activeTaskId ? { active_task_id: err.activeTaskId } : {}),
      };
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(errorPayload, null, 2),
          },
        ],
        structuredContent: errorPayload,
        isError: true,
      };
    }
  }
}
