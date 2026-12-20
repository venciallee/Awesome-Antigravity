import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const TERMINAL_STATES = new Set(["completed", "needs_parent", "failed", "cancelled"]);
export const ACTIVE_STATES = new Set([
  "waiting_user_approval",
  "dispatching",
  "running",
  "awaiting_approval",
  "cancelling",
]);

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpFile = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
  );
  fs.writeFileSync(tmpFile, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmpFile, filePath);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to another user
    return err.code === "EPERM";
  }
}

export class TaskStore {
  constructor(stateDir, { staleLockGraceMs = 5000 } = {}) {
    this.stateDir = path.resolve(stateDir);
    this.tasksDir = path.join(this.stateDir, "tasks");
    this.lockPath = path.join(this.stateDir, "active.lock");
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

  readLock() {
    if (!fs.existsSync(this.lockPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(this.lockPath, "utf8"));
    } catch {
      return null;
    }
  }

  /**
   * Determine if an existing lock is provably orphaned and safe to reclaim.
   * NEVER reclaims a lock owned by a live PID, or a recently created lock whose
   * owner task file hasn't been written/updated yet (prevents dispatch & feedback races).
   */
  isLockSafelyReclaimable(existing) {
    if (!existing || !existing.taskId) return false;

    // Never steal a lock whose owning process is still alive
    if (isPidAlive(existing.pid)) {
      return false;
    }

    const acquiredMs = Date.parse(existing.acquiredAt || "");
    if (!Number.isFinite(acquiredMs)) {
      return false;
    }

    // Require grace window even after PID exit so in-flight disk flushes settle
    if (Date.now() - acquiredMs < this.staleLockGraceMs) {
      return false;
    }

    const ownerTask = this.getTask(existing.taskId);
    if (!ownerTask) {
      // Dead PID + past grace period + never wrote a task file -> orphaned lock
      return true;
    }

    // Only reclaim if the task transitioned to a terminal state AFTER this lock was acquired
    if (TERMINAL_STATES.has(ownerTask.status)) {
      const updatedMs = Date.parse(ownerTask.updatedAt || "");
      return Number.isFinite(updatedMs) && updatedMs >= acquiredMs;
    }

    // Task is still active (e.g. Gemini Mac is still running across MCP client restart)
    return false;
  }

  /**
   * Acquire the global single-task lock atomically (O_CREAT | O_EXCL).
   * Returns { taskId, pid, token, acquiredAt }.
   */
  acquireLock(taskId) {
    fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
    const payload = {
      taskId,
      pid: process.pid,
      token: crypto.randomBytes(8).toString("hex"),
      acquiredAt: new Date().toISOString(),
    };

    try {
      fs.writeFileSync(this.lockPath, `${JSON.stringify(payload, null, 2)}\n`, {
        flag: "wx",
        mode: 0o600,
      });
      return payload;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }

    const existing = this.readLock();
    if (this.isLockSafelyReclaimable(existing)) {
      // Re-verify token hasn't changed before unlinking to avoid deleting a concurrent winner
      const recheck = this.readLock();
      if (recheck && recheck.token === existing.token && recheck.taskId === existing.taskId) {
        try {
          fs.unlinkSync(this.lockPath);
        } catch {
          // Another process may have already unlinked it
        }
        try {
          fs.writeFileSync(this.lockPath, `${JSON.stringify(payload, null, 2)}\n`, {
            flag: "wx",
            mode: 0o600,
          });
          return payload;
        } catch (retryErr) {
          if (retryErr.code !== "EEXIST") throw retryErr;
        }
      }
    }

    const activeLock = this.readLock();
    const lockErr = new Error(
      `Global single-task lock is held by active task "${activeLock?.taskId || "unknown"}". Wait for it to finish or cancel it before dispatching another task.`
    );
    lockErr.code = "TASK_LOCK_HELD";
    lockErr.activeTaskId = activeLock?.taskId || null;
    throw lockErr;
  }

  releaseLock(taskId, lockToken = null) {
    const existing = this.readLock();
    if (!existing) return false;
    if (taskId && existing.taskId !== taskId) {
      return false;
    }
    if (lockToken && existing.token && existing.token !== lockToken) {
      return false;
    }
    try {
      fs.unlinkSync(this.lockPath);
      return true;
    } catch (err) {
      if (err.code === "ENOENT") return false;
      throw err;
    }
  }
}
