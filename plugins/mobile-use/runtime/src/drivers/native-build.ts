import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CommandRunner } from '../utils/exec.ts';

/** Finds the screens of a simulator. Shared by both helpers. */
export const PANELS_HEADER = fileURLToPath(new URL('./simpanels.h', import.meta.url));

export interface NativeHelperSpec {
  /** Absolute path of the single Objective-C source file. */
  source: string;
  /** Local headers it includes. They count towards the digest too. */
  headers?: readonly string[];
  /** Directory that keeps compiled helpers between runs. */
  directory: string;
  /** File name prefix. The source digest is appended, so an edited source is rebuilt. */
  name: string;
  frameworks: readonly string[];
  timeoutMs?: number;
}

const FIRST_START_TIMEOUT_MS = 15_000;

export async function selectedDeveloperDir(run: CommandRunner): Promise<string | null> {
  const selected = await run('xcode-select', ['-p'], { timeoutMs: 2000 });
  return selected.exitCode === 0 ? selected.stdout.trim() || null : null;
}

/** Compiles a helper once per source version. Resolves to null when the toolchain cannot build it. */
export async function buildNativeHelper(run: CommandRunner, spec: NativeHelperSpec): Promise<string | null> {
  mkdirSync(spec.directory, { recursive: true, mode: 0o700 });
  const hash = createHash('sha256');
  for (const file of [spec.source, ...(spec.headers ?? [])]) hash.update(readFileSync(file, 'utf8'));
  const digest = hash.digest('hex').slice(0, 24);
  const target = join(spec.directory, `${spec.name}-${digest}`);
  if (existsSync(target)) return target;
  // Concurrent processes may build the same helper. Only a finished binary takes the shared name.
  const partial = `${target}-${randomUUID()}`;
  const result = await run('xcrun', [
    '--sdk', 'macosx', 'clang', '-fobjc-arc',
    ...spec.frameworks.flatMap((framework) => ['-framework', framework]),
    spec.source, '-o', partial,
  ], { timeoutMs: spec.timeoutMs ?? 15_000 });
  if (result.exitCode !== 0) {
    rmSync(partial, { force: true });
    return null;
  }
  chmodSync(partial, 0o700);
  // macOS scans a new program at its first start, which can take seconds on a busy Mac.
  // Without arguments a helper quits at once, so the scan is over before a deadline counts.
  await run(partial, [], { timeoutMs: FIRST_START_TIMEOUT_MS });
  renameSync(partial, target);
  return target;
}

const BUILD_RETRY_MS = 60_000;

/** Prepares something once. After a failure, such as a timeout on a busy Mac, a later use tries again. */
export class RetryingBuild<T> {
  private readonly prepare: () => Promise<T | null>;
  private readonly retryMs: number;
  private attempt?: Promise<T | null>;
  private failedAt = 0;

  constructor(prepare: () => Promise<T | null>, retryMs = BUILD_RETRY_MS) {
    this.prepare = prepare;
    this.retryMs = retryMs;
  }

  get(): Promise<T | null> {
    if (this.failedAt && Date.now() - this.failedAt >= this.retryMs) this.attempt = undefined;
    this.attempt ??= this.start();
    return this.attempt;
  }

  private async start(): Promise<T | null> {
    this.failedAt = 0;
    const result = await this.prepare().catch(() => null);
    if (!result) this.failedAt = Date.now();
    return result;
  }
}
