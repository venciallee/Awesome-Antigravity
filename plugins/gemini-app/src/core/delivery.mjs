import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {atomicWriteJson} from "./store.mjs";
import {parseReceipt} from "./prompt-builder.mjs";

const MAX_RECEIPT_BYTES = 65536;

// Only host-generated paths. A new unpredictable filename for every round
// prevents an old receipt being reused when two questions have the same HEAD.
export function prepareRound(task) {
  const dir = path.join(task.workspacePath, ".git");
  if (fs.realpathSync(dir) !== dir || !fs.lstatSync(dir).isDirectory()) {
    throw new Error("Invalid checkout metadata directory.");
  }
  const receiptFile = "gemini-receipt-" + randomUUID() + ".json";
  atomicWriteJson(path.join(dir, "gemini-round.json"), {
    task_id: task.taskId, turn: task.turnCount, base_sha: task.expectedParentSha,
    receipt_file: ".git/" + receiptFile,
  });
  return {...task, receiptFile, receiptSource:null};
}

// The checkout is writable by a worker. Never follow links, block on a pipe,
// or trust a path from the worker. parseReceipt keeps known fields only and bounds the report.
export function readRoundReceipt(task) {
  if (!/^gemini-receipt-[a-f0-9-]{36}\.json$/.test(task.receiptFile ?? "")) return null;
  const dir = path.join(task.workspacePath,".git");
  let fd;
  try {
    if (fs.realpathSync(dir) !== dir) return null;
    fd = fs.openSync(path.join(dir,task.receiptFile),
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() ||
        stat.size < 2 || stat.size > MAX_RECEIPT_BYTES) return null;
    const buffer = Buffer.alloc(stat.size + 1);
    if (fs.readSync(fd,buffer,0,buffer.length,0) !== stat.size) return null;
    const data = JSON.parse(buffer.toString("utf8",0,stat.size));
    if (data?.task_id !== task.taskId || data.turn !== task.turnCount ||
        data.base_sha !== task.expectedParentSha || typeof data.commit_sha !== "string" ||
        (data.commit_sha !== "" && !/^[0-9a-f]{40}$/.test(data.commit_sha)) ||
        (data.answer_only === true && (data.commit_sha || Object.hasOwn(data,"handoff")))) return null;
    return parseReceipt("GEMINI_TASK_RECEIPT: " + JSON.stringify(data));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
