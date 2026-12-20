import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { loadConfig } from "../src/core/config.mjs";
import { runGit } from "../src/core/git-sandbox.mjs";
import { TaskOrchestrator } from "../src/core/orchestrator.mjs";
import { TaskStore } from "../src/core/store.mjs";
import { MockGeminiDriver } from "../src/driver/mock-driver.mjs";
import { StdioMcpServer } from "../src/mcp/server.mjs";

function makeFramingClient(framing = "ndjson") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-app-mcp-test-"));
  const repoDir = path.join(root, "repo");
  const stateDir = path.join(root, "state");
  fs.mkdirSync(repoDir, { recursive: true });

  runGit(["init", "--quiet", "-b", "main"], repoDir);
  runGit(["config", "user.name", "Author"], repoDir);
  runGit(["config", "user.email", "agent@users.noreply.github.com"], repoDir);
  runGit(["config", "commit.gpgsign", "false"], repoDir);
  fs.writeFileSync(path.join(repoDir, "file.txt"), "v1\n");
  runGit(["add", "file.txt"], repoDir);
  runGit(["commit", "--quiet", "-m", "Init"], repoDir);

  const config = loadConfig({
    GEMINI_APP_ALLOWED_REPOS: repoDir,
    GEMINI_APP_STATE_DIR: stateDir,
    GEMINI_APP_DEFAULT_WAIT_MS: "200",
    GEMINI_APP_POLL_INTERVAL_MS: "20",
  });
  const store = new TaskStore(config.stateDir);
  const driver = new MockGeminiDriver();
  const orchestrator = new TaskOrchestrator({ config, store, driver });

  const input = new PassThrough();
  const output = new PassThrough();
  const server = new StdioMcpServer({ orchestrator, input, output });
  server.start();

  const responses = new Map();
  const waiters = new Map();
  let buf = Buffer.alloc(0);

  output.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length > 0) {
      if (framing === "lsp") {
        const end = buf.indexOf("\r\n\r\n");
        if (end === -1) return;
        const header = buf.subarray(0, end).toString("utf8");
        const m = header.match(/Content-Length:\s*(\d+)/i);
        const len = Number.parseInt(m[1], 10);
        if (buf.length < end + 4 + len) return;
        const body = buf.subarray(end + 4, end + 4 + len).toString("utf8");
        buf = buf.subarray(end + 4 + len);
        const msg = JSON.parse(body);
        if (waiters.has(msg.id)) {
          const resolve = waiters.get(msg.id);
          waiters.delete(msg.id);
          resolve(msg);
        } else {
          responses.set(msg.id, msg);
        }
      } else {
        const nl = buf.indexOf("\n");
        if (nl === -1) return;
        const line = buf.subarray(0, nl).toString("utf8").trim();
        buf = buf.subarray(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (waiters.has(msg.id)) {
          const resolve = waiters.get(msg.id);
          waiters.delete(msg.id);
          resolve(msg);
        } else {
          responses.set(msg.id, msg);
        }
      }
    }
  });

  let nextId = 1;
  function send(method, params) {
    const id = nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    if (framing === "lsp") {
      input.write(`Content-Length: ${Buffer.byteLength(payload, "utf8")}\r\n\r\n${payload}`);
    } else {
      input.write(`${payload}\n`);
    }
    if (responses.has(id)) {
      const r = responses.get(id);
      responses.delete(id);
      return Promise.resolve(r);
    }
    return new Promise((resolve) => waiters.set(id, resolve));
  }

  return { root, repoDir, driver, send };
}

test("stdio MCP server supports initialize, tools/list, and all 7 tools over NDJSON", async () => {
  const { root, repoDir, driver, send } = makeFramingClient("ndjson");
  try {
    const init = await send("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    });
    assert.equal(init.result.serverInfo.name, "gemini-app-mcp");

    const list = await send("tools/list", {});
    const names = list.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "gemini_cancel",
      "gemini_dispatch",
      "gemini_feedback",
      "gemini_recover",
      "gemini_result",
      "gemini_status",
      "gemini_wait",
    ]);

    // Unauthorized repo returns structured tool error
    const denied = await send("tools/call", {
      name: "gemini_dispatch",
      arguments: { repo_path: root, prompt: "Nope" },
    });
    assert.equal(denied.result.isError, true);
    assert.equal(denied.result.structuredContent.error, "REPO_NOT_ALLOWED");

    // Authorized dispatch
    const dispatched = await send("tools/call", {
      name: "gemini_dispatch",
      arguments: { repo_path: repoDir, prompt: "Change file.txt" },
    });
    assert.equal(dispatched.result.isError, false);
    const taskId = dispatched.result.structuredContent.task_id;
    const baseSha = dispatched.result.structuredContent.base_sha;
    const wsPath = dispatched.result.structuredContent.workspace_path;

    // Status
    const st = await send("tools/call", {
      name: "gemini_status",
      arguments: { task_id: taskId },
    });
    assert.equal(st.result.structuredContent.status, "running");

    // Short timeout wait while running
    driver.pollSteps = [{ type: "running" }, { type: "running" }];
    const wt = await send("tools/call", {
      name: "gemini_wait",
      arguments: { task_id: taskId, timeout_ms: 100, poll_interval_ms: 25 },
    });
    assert.equal(wt.result.structuredContent.timed_out, true);

    // Complete with commit + full receipt (including base_sha)
    fs.writeFileSync(path.join(wsPath, "file.txt"), "v2\n");
    runGit(["add", "file.txt"], wsPath);
    runGit(["commit", "--quiet", "-m", "Bump to v2"], wsPath);
    const newSha = runGit(["rev-parse", "HEAD"], wsPath).trim();
    driver.pollSteps = [
      {
        type: "complete",
        replyText: `GEMINI_TASK_RECEIPT: {"task_id":"${taskId}","base_sha":"${baseSha}","commit_sha":"${newSha}"}`,
      },
    ];

    const wtDone = await send("tools/call", {
      name: "gemini_wait",
      arguments: { task_id: taskId, timeout_ms: 1000, poll_interval_ms: 20 },
    });
    assert.equal(wtDone.result.structuredContent.status, "completed");

    // Result
    const res = await send("tools/call", {
      name: "gemini_result",
      arguments: { task_id: taskId },
    });
    assert.equal(res.result.structuredContent.verified, true);
    assert.equal(res.result.structuredContent.headSha, newSha);

    // Feedback + Cancel
    const fb = await send("tools/call", {
      name: "gemini_feedback",
      arguments: { task_id: taskId, feedback: "Polish formatting" },
    });
    assert.equal(fb.result.structuredContent.status, "running");

    const cancel = await send("tools/call", {
      name: "gemini_cancel",
      arguments: { task_id: taskId },
    });
    assert.equal(cancel.result.structuredContent.status, "cancelled");
    assert.equal(cancel.result.structuredContent.lock_released, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("stdio MCP server supports Content-Length (LSP) framing", async () => {
  const { root, send } = makeFramingClient("lsp");
  try {
    const init = await send("initialize", { protocolVersion: "2024-11-05" });
    assert.equal(init.result.serverInfo.name, "gemini-app-mcp");
    const ping = await send("ping", {});
    assert.deepEqual(ping.result, {});
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
