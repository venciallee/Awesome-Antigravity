import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { HUB_API_VERSION, hubPorts, hubUrl } from '../../src/hub/discovery.ts';

const RUNTIME_DIR = resolve(fileURLToPath(import.meta.url), '../../..');
const MCP_ENTRY = join(RUNTIME_DIR, 'src/mcp/server.ts');
export const EMULATOR = 'emulator-5554';

/**
 * Records when each input starts and ends, so a test can see whether two overlapped.
 * An input that starts while the hold file exists lasts until the file is gone, for 20 seconds at most.
 */
const FAKE_ADB = `#!/usr/bin/env node
const { appendFileSync, existsSync } = require('node:fs');
const args = process.argv.slice(2).join(' ');
const log = (phase) => appendFileSync(process.env.FAKE_ADB_LOG, JSON.stringify({ phase, pid: process.pid, args }) + '\\n');
if (args.startsWith('devices')) console.log('List of devices attached\\n${EMULATOR}\\tdevice\\n');
else if (args.includes('wm size')) console.log('Physical size: 1080x2400');
else if (args.includes(' shell input ')) {
  log('start');
  const latest = Date.now() + 20000;
  const end = () => (existsSync(process.env.FAKE_ADB_HOLD) && Date.now() < latest ? setTimeout(end, 20) : log('end'));
  setTimeout(end, 150);
}
`;

interface RunningHub {
  port: number;
  baseUrl: string;
  pid: number;
  apiVersion: number;
  protocol: number;
  basePort: number;
  starting: boolean;
}

export interface ToolReply {
  isError?: boolean;
  structuredContent: Record<string, unknown> & { ok: boolean; error?: string };
}

export interface InputRecord {
  phase: 'start' | 'end';
  pid: number;
  args: string;
}

/** Resolves to the port, or to null if it is taken. */
async function tryPort(wanted: number): Promise<number | null> {
  const probe = createServer();
  const free = await new Promise<boolean>((done) => {
    probe.once('error', () => done(false));
    probe.listen(wanted, '127.0.0.1', () => done(true));
  });
  if (!free) return null;
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => probe.close(done));
  return port;
}

const PORT_ATTEMPTS = 200;
/** Linux suggests only odd ports. macOS suggests one after the other. */
const FIRST_PORT_IS_ODD = process.platform === 'linux';

/**
 * A free port whose next port is free too, because a Hub can be on either. All pairs start with the same kind of
 * port, odd or even, so tests that run at the same time never get each other's next port.
 */
export async function freePort(): Promise<number> {
  for (let attempt = 0; attempt < PORT_ATTEMPTS; attempt++) {
    const port = await tryPort(0);
    if (port && (port % 2 === 1) === FIRST_PORT_IS_ODD && (await tryPort(port + 1))) return port;
  }
  throw new Error(`Found no two free ports in a row after ${PORT_ATTEMPTS} attempts.`);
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

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function replaceOnce(path: string, from: string, to: string): void {
  const source = readFileSync(path, 'utf8');
  if (source.split(from).length !== 2) throw new Error(`Expected "${from}" once in ${path}.`);
  writeFileSync(path, source.replace(from, to));
}

/** One MCP server process, started the way an IDE window starts it. */
export class McpWindow {
  readonly proc: ChildProcess;
  readonly exited: Promise<void>;
  private nextId = 1;
  private readonly waiting = new Map<number, (reply: { result: ToolReply }) => void>();

  constructor(env: NodeJS.ProcessEnv, entry = MCP_ENTRY) {
    this.proc = spawn(process.execPath, [entry], { env, stdio: ['pipe', 'pipe', 'ignore'] });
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
    const gone = this.exited.then((): never => { throw new Error(`${name} got no reply, because the window exited.`); });
    try {
      return (await Promise.race([reply, late, gone])).result;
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
  private readonly inputHold = join(this.dir, 'hold-input');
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
      FAKE_ADB_HOLD: this.inputHold,
      ANDROID_HOME: '',
      ANDROID_SDK_ROOT: '',
      // A Hub that a failed test leaves behind ends by itself.
      MOBILE_USE_HUB_IDLE_MS: '10000',
      ...env,
    };
  }

  static async create(env: NodeJS.ProcessEnv = {}): Promise<IsolatedMachine> {
    return new IsolatedMachine(await freePort(), env);
  }

  openWindow(entry?: string): McpWindow {
    const window = new McpWindow(this.env, entry);
    this.windows.push(window);
    return window;
  }

  /** The previous release: this source with a lower version, and less patience for running input. */
  installOlderRelease(): string {
    const dir = join(this.dir, 'older');
    cpSync(join(RUNTIME_DIR, 'src'), join(dir, 'src'), { recursive: true });
    cpSync(join(RUNTIME_DIR, 'package.json'), join(dir, 'package.json'));
    replaceOnce(join(dir, 'src/hub/discovery.ts'), `HUB_API_VERSION = ${HUB_API_VERSION};`, `HUB_API_VERSION = ${HUB_API_VERSION - 1};`);
    replaceOnce(join(dir, 'src/hub/routes/window-routes.ts'), 'HANDOVER_DRAIN_MS = 5000;', 'HANDOVER_DRAIN_MS = 300;');
    return join(dir, 'src/mcp/server.ts');
  }

  /** Asks both ports directly, because this process does not have the key of the isolated windows. */
  async hub(): Promise<RunningHub | null> {
    const replies = await Promise.all(hubPorts(this.port).map(async (port) => {
      const baseUrl = hubUrl(port);
      try {
        const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1000) });
        return res.ok ? { ...((await res.json()) as RunningHub), baseUrl, port } : null;
      } catch {
        return null;
      }
    }));
    // The Hub on the next port can belong to another test, which would lose it in destroy().
    return replies.find((hub) => hub?.pid && hub.protocol > 0 && hub.basePort === this.port && !hub.starting) ?? null;
  }

  async hubPid(): Promise<number | undefined> {
    return (await this.hub())?.pid;
  }

  /** Keeps input running until `releaseInput`, however long the test needs on a slow machine. */
  holdInput(): void {
    writeFileSync(this.inputHold, '');
  }

  releaseInput(): void {
    rmSync(this.inputHold, { force: true });
  }

  inputs(): InputRecord[] {
    return readFileSync(this.inputLog, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as InputRecord);
  }

  async destroy(): Promise<void> {
    this.releaseInput();
    for (const window of this.windows) if (window.alive) window.proc.kill('SIGKILL');
    await Promise.all(this.windows.map((window) => window.exited));
    const hub = await this.hubPid();
    if (hub) {
      try { process.kill(hub, 'SIGKILL'); } catch { /* It has just exited. */ }
    }
    rmSync(this.dir, { recursive: true, force: true });
  }
}
