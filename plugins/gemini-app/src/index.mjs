#!/usr/bin/env node
import { Worker } from "node:worker_threads";
import { statSync } from "node:fs";
import { StdioMcpServer } from "./mcp/server.mjs";

// Keep framing and the host connection stable. A fresh worker reloads the
// entire dependency graph. Only the handshake can cross generations.
const wire = new StdioMcpServer({});
const entry = new URL("./runtime.mjs", import.meta.url);
const marker = new URL("./mcp/server.mjs", import.meta.url);
function generation() {
  const stat = statSync(marker,{bigint:true});
  return stat.ino + ":" + stat.mtimeNs;
}

let worker, installed, init, ended = false, reviewing = false, serial = 0;
const pending = new Map();
function reject(id) {
  if (id != null) wire.sendMessage({jsonrpc:"2.0",id,error:{code:-32603,
    message:"MCP runtime interrupted. Check task status before any further action. Do not resend."}});
}
function connect(next) {
  const previous = worker;
  const fresh = new Worker(entry,{workerData:{init}});
  worker = fresh;
  installed = next;
  previous?.terminate();
  fresh.on("message", msg => {
    if (worker !== fresh) return;
    if (msg.output) wire.sendMessage(msg.output);
    if (msg.done != null) pending.delete(msg.done);
    if (msg.reviewing != null) reviewing = msg.reviewing;
    if (msg.ready && init) wire.sendMessage({jsonrpc:"2.0",method:"notifications/tools/list_changed"});
    if (ended && !pending.size && !reviewing) fresh.unref();
  });
  fresh.on("error", () => console.error("Gemini MCP engine unavailable."));
  fresh.on("exit", () => {
    if (worker !== fresh) return;
    worker = undefined;
    reviewing = false;
    for (const id of pending.values()) reject(id);
    pending.clear();
  });
}
wire.handleRawMessage = raw => {
  let req;
  try { req = JSON.parse(raw); } catch { /* worker returns parse errors */ }
  try {
    if (!worker || (!pending.size && !reviewing && req?.method && req.id != null)) {
      const next = generation();
      if (!worker || installed !== next) connect(next);
    }
    if (!init && req?.jsonrpc === "2.0" && req.method === "initialize") {
      const {clientInfo,protocolVersion,capabilities} = req.params ?? {};
      init = {clientInfo,protocolVersion,capabilities};
    }
    worker.postMessage({raw,serial:++serial});
    pending.set(serial,req?.method ? req.id : undefined);
  } catch { reject(req?.id); }
};
process.stdin.once("end", () => {
  ended = true;
  worker?.postMessage({close:true});
  if (!pending.size && !reviewing) worker?.unref();
});
wire.start();
