import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { getStateBaseDir } from '../config/state.ts';
import { buildRuntimeEnv, defaultCommandRunner, type CommandRunner } from '../utils/exec.ts';
import { buildNativeHelper, PANELS_HEADER, RetryingBuild, selectedDeveloperDir } from './native-build.ts';

type Operation = 'tap' | 'double' | 'swipe' | 'home' | 'down' | 'move' | 'up' | 'cancel' | 'key' | 'hinge' | 'flip';
const HINGE_OPS: readonly Operation[] = ['hinge', 'flip'];
/** These work next to a drag and must not end it. */
const OUTSIDE_A_DRAG: readonly Operation[] = ['move', 'key', ...HINGE_OPS];
export interface DigitizerCommand {
  /** `hinge` opens a foldable by the fraction x. `flip` opens a closed one and closes an open one. */
  op: Operation;
  x?: number;
  y?: number;
  ex?: number;
  ey?: number;
  /** Duration. For `key`, the USB HID keyboard usage, with x = 1 for down and 0 for up. */
  ms?: number;
}

type Helper = ChildProcessByStdio<Writable, Readable, null>;
type Program = { executable: string; developer: string };

const GREETING_TIMEOUT_MS = 6000;
const STOP_GRACE_MS = 2500;

// One request at a time per device. Only a failure before writing permits fallback.
class Connection {
  readonly greeting: Promise<string>;
  private child: Helper;
  private pending?: (line: string) => void;
  private closed = false;
  private stopping = false;

  constructor(program: Program, deviceId: string, onClose: () => void) {
    const child = spawn(program.executable, [program.developer, deviceId], {
      env: buildRuntimeEnv(), stdio: ['pipe', 'pipe', 'ignore'],
    });
    this.child = child;
    this.greeting = this.reply(GREETING_TIMEOUT_MS);
    const finish = () => {
      if (this.closed) return;
      this.closed = true;
      this.pending?.('closed');
      child.kill();
      onClose();
    };
    child.unref();
    child.once('error', finish);
    child.once('close', finish);
    child.stdin.on('error', finish);
    const output = createInterface({ input: child.stdout });
    output.on('line', line => this.pending?.(line));
    output.once('close', finish);
    output.on('error', finish);
  }

  private reply(timeout: number): Promise<string> {
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.pending?.('timeout');
        this.stop();
      }, timeout);
      this.pending = line => {
        clearTimeout(timer);
        this.pending = undefined;
        resolve(line);
      };
    });
  }

  /** The end of its input makes the helper lift touches and keys, then quit. */
  stop(): void {
    if (this.stopping || this.closed) return;
    this.stopping = true;
    this.child.stdin.end();
    setTimeout(() => this.child.kill(), STOP_GRACE_MS).unref();
  }

  async send(command: DigitizerCommand): Promise<boolean> {
    if (this.closed || this.stopping || !this.child.stdin.writable) return false;
    const { op, x = 0, y = 0, ex = 0, ey = 0, ms = 0 } = command;
    const response = this.reply(ms + 2500);
    this.child.stdin.write([op, x, y, ex, ey, ms].join(' ') + '\n');
    const line = await response;
    if (line === 'unsent') {
      this.stop();
      return false;
    }
    // The device has no hinge. Nothing was sent, and touches keep working.
    if (line === 'refused') return false;
    if (line !== 'ok') {
      this.stop();
      throw new Error('DTUHID input was interrupted. Delivery uncertain, action not repeated.');
    }
    return true;
  }
}

export class DtuHid {
  private readonly run: CommandRunner;
  private readonly cacheDir?: string;
  private readonly program = new RetryingBuild(() => this.prepare());
  private readonly devices = new Map<string, Promise<Connection | null>>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly drags = new Map<string, Connection>();
  private readonly retryAfter = new Map<string, number>();
  private readonly retries = new Map<string, NodeJS.Timeout>();
  private directory?: string;
  private disposed = false;
  private unsupported = false;
  reason: string | null = null;

  constructor(
    run: CommandRunner = defaultCommandRunner,
    options: { cacheDir?: string } = {},
  ) {
    this.run = run;
    this.cacheDir = options.cacheDir ?? (run === defaultCommandRunner ? join(getStateBaseDir(), 'digitizer') : undefined);
  }

  private cleanup = () => {
    if (this.directory) rmSync(this.directory, { recursive: true, force: true });
    this.directory = undefined;
  };

  connectedIds(): string[] {
    return [...this.devices.keys()];
  }

  disconnect(id: string): void {
    clearTimeout(this.retries.get(id));
    this.retries.delete(id);
    this.retryAfter.delete(id);
    this.drags.delete(id);
    void this.devices.get(id)?.then(c => c?.stop());
    this.devices.delete(id);
  }

  dispose(): void {
    this.disposed = true;
    for (const device of this.devices.values()) void device.then(c => c?.stop());
    this.drags.clear();
    for (const timer of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
    process.off('exit', this.cleanup);
    this.cleanup();
  }

  private async prepare(): Promise<Program | null> {
    const developer = await selectedDeveloperDir(this.run);
    if (!developer || this.disposed) return null;
    if (!this.cacheDir) {
      this.directory = mkdtempSync(join(tmpdir(), 'mobile-digitizer-'));
      process.once('exit', this.cleanup);
    }
    const executable = await buildNativeHelper(this.run, {
      source: fileURLToPath(new URL('./dtuhid.m', import.meta.url)),
      headers: [PANELS_HEADER],
      directory: this.cacheDir ?? this.directory!,
      name: 'input',
      frameworks: ['Foundation', 'IOKit', 'IOSurface'],
    });
    if (!executable) {
      this.reason = 'Native helper build failed';
      return null;
    }
    return { executable, developer };
  }

  // A new handshake can stall an idb contact. Defer it until input has been idle.
  private retryWhenIdle(id: string): void {
    const deadline = this.retryAfter.get(id);
    if (!deadline || this.disposed || this.unsupported || this.devices.has(id)) return;
    clearTimeout(this.retries.get(id));
    this.retries.set(id, setTimeout(() => {
      this.retries.delete(id);
      void this.connect(id);
    }, Math.max(3000, deadline - Date.now() + 100)).unref());
  }

  private connect(id: string): Promise<Connection | null> {
    if (this.disposed || this.unsupported || Date.now() < (this.retryAfter.get(id) ?? 0)) return Promise.resolve(null);
    const active = this.devices.get(id);
    if (active) return active;
    let wasReady = false;
    // A busy Mac can miss the deadline once. That is not a broken helper.
    let timedOut = false;
    const opening: Promise<Connection | null> = (async () => {
      const program = await this.program.get();
      if (!program || this.disposed) return null;
      const connection = new Connection(program, id, () => {
        if (this.devices.get(id) !== opening || this.disposed) return;
        this.devices.delete(id);
        this.retryAfter.set(id, Date.now() + (wasReady ? 5000 : timedOut ? 8000 : 30000));
        if (wasReady) {
          this.reason = 'Digitizer disconnected';
          // Retry once in the background, never loop on a failed handshake.
          this.retryWhenIdle(id);
        }
      });
      const greeting = await connection.greeting;
      timedOut = greeting === 'timeout';
      if (greeting !== 'ready' || this.disposed) {
        if (greeting === 'unsupported' || greeting === 'unknown') {
          this.unsupported = true;
          this.reason = greeting === 'unsupported' ? 'CoreSimulator below 1155.4' : 'CoreSimulator version unavailable';
        } else {
          this.reason = 'Digitizer handshake failed';
        }
        connection.stop();
        return null;
      }
      wasReady = true;
      this.retryAfter.delete(id);
      this.reason = null;
      return connection;
    })().catch(() => null);
    this.devices.set(id, opening);
    void opening.then(connection => {
      if (!connection && this.devices.get(id) === opening) {
        this.devices.delete(id);
        this.retryAfter.set(id, Date.now() + (timedOut ? 8000 : 30000));
        this.reason ??= 'Digitizer unavailable';
      }
    });
    return opening;
  }

  async available(id: string): Promise<boolean> { return !!await this.connect(id); }

  async send(id: string, command: DigitizerCommand): Promise<boolean> {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const next = previous.then(async () => {
      const { op, ms = 0 } = command;
      const continuing = op === 'move' || op === 'cancel' || op === 'up';
      if (this.retryAfter.has(id) && !this.drags.has(id)) {
        // Even after cooldown, use legacy input until the replacement actually replies.
        this.retryWhenIdle(id);
        // Only this helper can fold a device, so a fold does not wait for an idle moment.
        if (!HINGE_OPS.includes(op)) return false;
      }
      const connection = continuing ? this.drags.get(id) : await this.connect(id);
      // Typing with one hand on a drag must not end the drag.
      if (!OUTSIDE_A_DRAG.includes(op)) this.drags.delete(id);
      if (!connection || !Number.isInteger(ms) || ms < 0 || ms > 60000) return false;
      const sent = await connection.send(command);
      if (sent && op === 'down') this.drags.set(id, connection);
      if (!sent && continuing) throw new Error('DTUHID drag interrupted.');
      return sent;
    });
    const tail = next.then(() => {}, () => {});
    this.queues.set(id, tail);
    try { return await next; }
    finally { if (this.queues.get(id) === tail) this.queues.delete(id); }
  }
}
