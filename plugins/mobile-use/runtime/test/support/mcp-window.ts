import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const MCP_ENTRY = resolve(fileURLToPath(import.meta.url), '../../../src/mcp/server.ts');
export const EMULATOR = 'emulator-5554';

/** Records when each input starts and ends, so a test can see whether two overlapped. */
const FAKE_ADB = `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(2).join(' ');
const log = (phase) => appendFileSync(process.env.FAKE_ADB_LOG, JSON.stringify({ phase, pid: process.pid, args }) + '\\n');
if (args.startsWith('devices')) console.log('List of devices attached\\n${EMULATOR}\\tdevice\\n');
else if (args.includes('wm size')) console.log('Physical size: 1080x2400');
else if (args.includes(' shell input ')) { log('start'); setTimeout(() => log('end'), Number(process.env.FAKE_ADB_INPUT_MS || 150)); }
`;

export interface ToolReply {
  isError?: boolean;
  structuredContent: Record<string, unknown> & { ok: boolean; error?: string };
}

export interface InputRecord {
  phase: 'start' | 'end';
  pid: number;
  args: string;
}

export async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => probe.close(done));
  return port;
}

export async function waitFor<T>(what: string, check: () => T | Promise<T>, timeoutMs = 5000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

/** One MCP server process, started the way an IDE window starts it. */
export class McpWindow {
  readonly proc: ChildProcess;
  readonly exited: Promise<void>;
  private nextId = 1;
  private readonly waiting = new Map<number, (reply: { result: ToolReply }) => void>();

  constructor(env: NodeJS.ProcessEnv) {
    this.proc = spawn(process.execPath, [MCP_ENTRY], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    this.exited = new Promise((done) => this.proc.once('exit', () => done()));
    this.proc.stdin!.on('error', () => {});
    createInterface({ input: this.proc.stdout! }).on('line', (line) => {
      const reply = JSON.parse(line) as { id: number; result: ToolReply };
      this.waiting.get(reply.id)?.(reply);
      this.waiting.delete(reply.id);
    });
  }

  get alive(): boolean {
    return this.proc.exitCode === null && this.proc.signalCode === null;
  }

  async call(name: string, args: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<ToolReply> {
    const id = this.nextId++;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, fail) => {
      timer = setTimeout(() => fail(new Error(`${name} got no reply (window alive: ${this.alive}).`)), timeoutMs);
    });
    const reply = new Promise<{ result: ToolReply }>((done) => this.waiting.set(id, done));
    this.proc.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })}\n`);
    try {
      return (await Promise.race([reply, late])).result;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** A throwaway HOME, state directory and port. Nothing here can reach the user's own Hub. */
export class IsolatedMachine {
  readonly dir = mkdtempSync(join(tmpdir(), 'mobile-use-windows-'));
  readonly port: number;
  readonly env: NodeJS.ProcessEnv;
  private readonly inputLog = join(this.dir, 'input.jsonl');
  private readonly windows: McpWindow[] = [];

  private constructor(port: number, env: NodeJS.ProcessEnv) {
    this.port = port;
    const bin = join(this.dir, '.gemini', 'antigravity', 'mobile-use', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'adb'), FAKE_ADB);
    chmodSync(join(bin, 'adb'), 0o755);
    writeFileSync(this.inputLog, '');
    this.env = {
      ...process.env,
      HOME: this.dir,
      MOBILE_USE_STATE_DIR: join(this.dir, 'state'),
      MOBILE_USE_HUB_PORT: String(port),
      FAKE_ADB_LOG: this.inputLog,
      ANDROID_HOME: '',
      ANDROID_SDK_ROOT: '',
      ...env,
    };
  }

  static async create(env: NodeJS.ProcessEnv = {}): Promise<IsolatedMachine> {
    return new IsolatedMachine(await freePort(), env);
  }

  openWindow(): McpWindow {
    const window = new McpWindow(this.env);
    this.windows.push(window);
    return window;
  }

  async hubPid(): Promise<number | undefined> {
    try {
      const reply = await fetch(`http://127.0.0.1:${this.port}/api/health`, { signal: AbortSignal.timeout(1000) });
      return ((await reply.json()) as { pid: number }).pid;
    } catch {
      return undefined;
    }
  }

  inputs(): InputRecord[] {
    return readFileSync(this.inputLog, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as InputRecord);
  }

  async destroy(): Promise<void> {
    const hub = await this.hubPid();
    for (const window of this.windows) if (window.alive) window.proc.kill('SIGKILL');
    await Promise.all(this.windows.map((window) => window.exited));
    if (hub && !this.windows.some((window) => window.proc.pid === hub)) {
      try { process.kill(hub, 'SIGKILL'); } catch { /* It exited with the last window. */ }
    }
    rmSync(this.dir, { recursive: true, force: true });
  }
}
