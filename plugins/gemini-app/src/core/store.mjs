import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { clampInt, createCapacityError, MAX_MAX_TASKS, MIN_MAX_TASKS } from "./config.mjs";

const SLOT_FILE_RE = /^(active|second|slot-[1-9]\d*)\.lock$/;

function slotRank(name) {
  if (name === "active.lock") return 0;
  if (name === "second.lock") return 1;
  return Number.parseInt(name.slice(5, -5), 10) - 1;
}

export const TERMINAL_STATES = new Set(["completed", "needs_parent", "failed", "cancelled", "archived"]);
export const ACTIVE_STATES = new Set([
  "queued",
  "waiting_user_approval",
  "dispatching",
  "running",
  "awaiting_approval",
  "cancelling",
]);

export function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpFile = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
  );
  fs.writeFileSync(tmpFile, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmpFile, filePath);
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to another user
    return err.code !== "ESRCH";
  }
}

// macOS fcntl.h O_EXLOCK. The kernel drops this advisory lock on process exit.
// Only protect short synchronous state transitions, never Git, UI or a user wait.
export function exclusiveFile(file, nonblocking = false) {
  if (process.platform !== "darwin") throw new Error("Gemini App locking requires macOS.");
  const { O_CREAT, O_RDWR, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  return fs.openSync(file, O_CREAT | O_RDWR | O_NOFOLLOW | 0x20 | (nonblocking ? O_NONBLOCK : 0), 0o600);
}

export class TaskStore {
  #inTransaction = false;

  transaction(fn) {
    if (this.#inTransaction) return fn();
    const fd = exclusiveFile(path.join(this.stateDir, "state.guard"));
    this.#inTransaction = true;
    try { return fn(); }
    finally {
      this.#inTransaction = false;
      fs.closeSync(fd);
    }
  }

  constructor(stateDir, { staleLockGraceMs = 5000, maxTasks = 1 } = {}) {
    this.stateDir = path.resolve(stateDir);
    this.tasksDir = path.join(this.stateDir, "tasks");
    this.lockPath = path.join(this.stateDir, "active.lock");
    this.maxTasks = clampInt(maxTasks, 1, MIN_MAX_TASKS, MAX_MAX_TASKS);
    this.staleLockGraceMs = staleLockGraceMs;
    for (const dir of [this.stateDir, this.tasksDir]) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const stat = fs.lstatSync(dir);
      if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
        throw new Error("Use a private state directory owned by the current user (mode 0700).");
      }
    }
  }

  taskPath(taskId) {
    if (!/^[a-zA-Z0-9_-]{4,64}$/.test(taskId)) {
      const err = new Error(`Invalid task_id: ${taskId}`);
      err.code = "INVALID_TASK_ID";
      throw err;
    }
    return path.join(this.tasksDir, `${taskId}.json`);
  }

  saveTask(task) {
    const now = new Date().toISOString();
    const record = {
      ...task,
      revision: crypto.randomBytes(8).toString("hex"),
      updatedAt: now,
      createdAt: task.createdAt || now,
    };
    atomicWriteJson(this.taskPath(record.taskId), record);
    return record;
  }

  getTask(taskId) {
    const filePath = this.taskPath(taskId);
    if (!fs.existsSync(filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch (err) {
      const e = new Error(`Failed to read persisted task ${taskId}: ${err.message}`);
      e.code = "CORRUPT_TASK_STATE";
      throw e;
    }
  }

  listTasks() {
    if (!fs.existsSync(this.tasksDir)) return [];
    const files = fs.readdirSync(this.tasksDir).filter((f) => f.endsWith(".json"));
    const tasks = [];
    for (const file of files) {
      try {
        tasks.push(JSON.parse(fs.readFileSync(path.join(this.tasksDir, file), "utf8")));
      } catch {
        // Skip corrupt temp/partial files
      }
    }
    return tasks.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  }

  // Keep active.lock and second.lock compatible with earlier releases and
  // discover all slot files so clients with different limits see every lock.
  slotPath(index) {
    if (index === 0) return this.lockPath;
    if (index === 1) return path.join(this.stateDir, "second.lock");
    return path.join(this.stateDir, `slot-${index + 1}.lock`);
  }

  slotFiles() {
    return fs.readdirSync(this.stateDir)
      .filter((name) => SLOT_FILE_RE.test(name))
      .sort((a, b) => slotRank(a) - slotRank(b))
      .map((name) => path.join(this.stateDir, name));
  }

  locks() {
    return this.transaction(() => this.slotFiles().map((file) => this.readSlot(file)).filter(Boolean));
  }

  readLock(taskId) {
    const locks = this.locks();
    if (taskId !== undefined) return locks.find(lock => lock.taskId === taskId) ?? null;
    if (locks.length > 1) throw Object.assign(new Error("Multiple tasks active. Specify task_id."), {code:"TASK_ID_REQUIRED"});
    return locks[0] ?? null;
  }

  tryUI() {
    try {
      const fd = exclusiveFile(path.join(this.stateDir,"desktop.guard"),true);
      return () => fs.closeSync(fd);
    } catch (e) {
      if (e.code === "EAGAIN") return null;
      throw e;
    }
  }

  async waitForUI({ timeoutMs = 120000, baseIntervalMs = 250, maxIntervalMs = 2000 } = {}) {
    const immediate = this.tryUI();
    if (immediate) return immediate;
    const deadline = Date.now() + Math.max(0, timeoutMs);
    let interval = Math.max(20, baseIntervalMs);
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      await new Promise((resolve) => setTimeout(resolve, Math.min(interval, remaining)));
      const release = this.tryUI();
      if (release) return release;
      interval = Math.min(maxIntervalMs, Math.round(interval * 1.5));
    }
    return null;
  }

  // Store only an opaque sidebar button ID, never titles or transcript text.
  bind(taskId, key) {
    if (!/^sidebar\.conversation\.c_[a-zA-Z0-9_-]{6,128}$/.test(key)) return;
    const file = this.taskPath(taskId) + ".route";
    try { fs.writeFileSync(file, key, {flag:"wx",mode:0o600}); }
    catch (error) {
      // A binding failure must never undo or resend a completed dispatch.
      if (error.code !== "EEXIST") console.error("Route unavailable. Select the task manually.");
    }
  }

  route(taskId) {
    const file = this.taskPath(taskId) + ".route";
    try {
      const key = fs.readFileSync(file,"utf8");
      if (/^sidebar\.conversation\.c_[a-zA-Z0-9_-]{6,128}$/.test(key)) return key;
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }

  readSlot(file) {
    try {
      const lock = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!/^[a-zA-Z0-9_-]{4,64}$/.test(lock?.taskId ?? "") ||
          !/^[a-f0-9]{16}$/.test(lock?.token ?? "") || !Number.isSafeInteger(lock.pid) ||
          lock.pid < 1 || !Number.isFinite(Date.parse(lock.acquiredAt))) throw new Error();
      return lock;
    } catch (err) {
      if (err.code === "ENOENT") return null;
      throw Object.assign(new Error("Unreadable active lock. Preserve it for local review."), {code:"CORRUPT_LOCK"});
    }
  }

  owns(lock) {
    const current = this.readLock(lock.taskId);
    return !!lock && current?.token === lock.token && current?.taskId === lock.taskId;
  }

  acquireLock(taskId, operation = "unknown") {
    return this.transaction(() => {
      const active = this.locks();
      const duplicate = active.find((item) => item.taskId === taskId);
      if (duplicate) {
        throw Object.assign(new Error("Task or capacity locked. Check status by task_id before retrying."), {
          code: "TASK_LOCK_HELD",
          activeTaskId: duplicate.taskId,
        });
      }
      if (active.length >= this.maxTasks) {
        throw createCapacityError({
          activeCount: active.length,
          maxTasks: this.maxTasks,
          activeTaskIds: active.map((item) => item.taskId),
        });
      }
      const lock = {
        taskId,
        operation,
        pid: process.pid,
        token: crypto.randomBytes(8).toString("hex"),
        acquiredAt: new Date().toISOString(),
      };
      // Publish a fully written file without replacing another client's lock.
      let file = null;
      for (let i = 0; i < Math.max(this.maxTasks, active.length + 1); i++) {
        const candidate = this.slotPath(i);
        if (!fs.existsSync(candidate)) {
          file = candidate;
          break;
        }
      }
      const temp = file + "." + lock.token;
      fs.writeFileSync(temp, JSON.stringify(lock), { flag: "wx", mode: 0o600 });
      try { fs.linkSync(temp, file); }
      finally { fs.unlinkSync(temp); }
      return lock;
    });
  }

  releaseLock(taskId, token) {
    return this.transaction(() => {
      if (!this.owns({ taskId, token })) return false;
      const file = this.slotFiles().find((slot) => this.readSlot(slot)?.token === token);
      if (!file) return false;
      fs.unlinkSync(file);
      return true;
    });
  }

  // Keep the original lock and task metadata outside the shared checkout.
  archive(lock, task, reason, changes = {}) {
    return this.transaction(() => {
      if (!this.owns(lock)) return false;
      const latest = this.getTask(lock.taskId);
      if (latest?.revision !== task?.revision || latest?.updatedAt !== task?.updatedAt || latest?.turnCount !== task?.turnCount ||
          latest?.status !== task?.status) return false;
      const file = path.join(this.stateDir, "archive", lock.taskId + "-" + lock.token + ".json");
      atomicWriteJson(file, {lock, task, reason, archivedAt:new Date().toISOString()});
      if (task) this.saveTask({...task, ...changes, recoveryReason:reason});
      return this.releaseLock(lock.taskId,lock.token);
    });
  }
}
