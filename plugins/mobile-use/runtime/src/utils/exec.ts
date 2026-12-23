import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { readLocalConfig } from '../config/state.ts';

const execFileAsync = promisify(execFile);

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface ExecOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxBuffer?: number;
  /** Text written to the command's stdin. */
  input?: string;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options?: ExecOptions,
) => Promise<ExecResult>;

function expandHome(rawPath: string): string {
  if (rawPath === '~') return homedir();
  if (rawPath.startsWith('~/')) return join(homedir(), rawPath.slice(2));
  return rawPath;
}

export function buildRuntimeEnv(baseEnv?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(baseEnv ?? process.env) };
  const local = readLocalConfig();

  const pathEntries = (env.PATH ?? '').split(delimiter).filter(Boolean);
  const prependUnique = (dir: string | undefined) => {
    if (!dir) return;
    const expanded = expandHome(dir);
    if (!pathEntries.includes(expanded) && existsSync(expanded)) {
      pathEntries.unshift(expanded);
    }
  };

  // Standard macOS / Homebrew / isolated mobile-use tool locations for non-login MCP shells
  prependUnique(join(homedir(), '.gemini', 'antigravity', 'mobile-use', 'bin'));
  prependUnique(join(homedir(), '.gemini', 'antigravity', 'mobile-use', 'venv', 'bin'));
  prependUnique(join(homedir(), '.local', 'bin'));
  for (const fallback of ['/opt/homebrew/bin', '/usr/local/bin']) {
    if (!pathEntries.includes(fallback) && existsSync(fallback)) {
      pathEntries.push(fallback);
    }
  }

  // Resolve Android SDK root: user local config > env > standard macOS default
  const configuredSdk = local.androidSdkRoot
    ? expandHome(local.androidSdkRoot)
    : env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT ?? join(homedir(), 'Library', 'Android', 'sdk');

  if (configuredSdk && existsSync(configuredSdk)) {
    env.ANDROID_HOME = configuredSdk;
    env.ANDROID_SDK_ROOT = configuredSdk;
    prependUnique(join(configuredSdk, 'cmdline-tools', 'latest', 'bin'));
    prependUnique(join(configuredSdk, 'tools', 'bin'));
    prependUnique(join(configuredSdk, 'emulator'));
    prependUnique(join(configuredSdk, 'platform-tools'));
  }

  if (local.androidAvdHome) {
    env.ANDROID_AVD_HOME = expandHome(local.androidAvdHome);
  }

  if (local.xcodeDeveloperDir) {
    env.DEVELOPER_DIR = expandHome(local.xcodeDeveloperDir);
  }

  env.PATH = pathEntries.join(delimiter);
  return env;
}

export const defaultCommandRunner: CommandRunner = async (
  command: string,
  args: string[],
  options: ExecOptions = {},
): Promise<ExecResult> => {
  try {
    const running = execFileAsync(command, args, {
      cwd: options.cwd,
      env: buildRuntimeEnv(options.env),
      timeout: options.timeoutMs ?? 30_000,
      maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
      encoding: 'utf8',
    });
    if (options.input !== undefined) {
      // A command that exits early closes the pipe. Its exit code reports the failure.
      running.child.stdin?.on('error', () => {});
      running.child.stdin?.end(options.input);
    }
    const { stdout, stderr } = await running;
    return { stdout: stdout ?? '', stderr: stderr ?? '', exitCode: 0 };
  } catch (error) {
    const err = error as {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      code?: number | string;
      message?: string;
    };
    const stdout = typeof err.stdout === 'string'
      ? err.stdout
      : Buffer.isBuffer(err.stdout)
        ? err.stdout.toString('utf8')
        : '';
    const stderr = typeof err.stderr === 'string'
      ? err.stderr
      : Buffer.isBuffer(err.stderr)
        ? err.stderr.toString('utf8')
        : (err.message ?? 'Command failed');
    const exitCode = typeof err.code === 'number' ? err.code : 1;
    return { stdout, stderr, exitCode };
  }
};

export async function runChecked(
  runner: CommandRunner,
  command: string,
  args: string[],
  options?: ExecOptions,
): Promise<string> {
  const result = await runner(command, args, options);
  if (result.exitCode !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} exited with code ${result.exitCode}: ${result.stderr.trim() || result.stdout.trim()}`,
    );
  }
  return result.stdout;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
