import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, statSync, truncateSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getStateBaseDir } from '../config/state.ts';

/** How a standalone Hub ends. OK also means that another Hub was already running, so it was not needed. */
export const HUB_EXIT = { ok: 0, failed: 1, portInUse: 3 } as const;

const MAX_LOG_BYTES = 1024 * 1024;

export interface HubProcess {
  /** Undefined while the process runs. */
  exitCode(): number | undefined;
}

export function getHubLogPath(): string {
  return join(getStateBaseDir(), 'hub.log');
}

function openLog(): number {
  const path = getHubLogPath();
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && statSync(path).size > MAX_LOG_BYTES) truncateSync(path);
  return openSync(path, 'a', 0o600);
}

/**
 * Starts a Hub that outlives this process and takes no signals meant for it.
 * `onlyPort` keeps a restarted Hub on the port that open preview pages know.
 */
export function startHubProcess(basePort: number, onlyPort?: number): HubProcess {
  const hubDir = dirname(fileURLToPath(import.meta.url));
  const compiled = join(hubDir, 'standalone.js');
  const entry = existsSync(compiled) ? compiled : join(hubDir, 'standalone.ts');
  // Its working directory is not the caller's, so a relative setting must be resolved here.
  const stateDir = resolve(getStateBaseDir());
  const log = openLog();
  let code: number | undefined;
  try {
    const child = spawn(process.execPath, [entry, ...(onlyPort ? [`--port=${onlyPort}`] : [])], {
      detached: true,
      cwd: stateDir,
      stdio: ['ignore', log, log],
      env: { ...process.env, MOBILE_USE_STATE_DIR: stateDir, MOBILE_USE_HUB_PORT: String(basePort) },
    });
    child.once('error', () => { code = HUB_EXIT.failed; });
    child.once('exit', (exitCode) => { code ??= exitCode ?? HUB_EXIT.failed; });
    child.unref();
  } finally {
    closeSync(log);
  }
  return { exitCode: () => code };
}
