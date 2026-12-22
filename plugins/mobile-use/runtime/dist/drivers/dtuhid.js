import { spawn,                          } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
                                                      
import { fileURLToPath } from 'node:url';
import { getStateBaseDir } from '../config/state.js';
import { buildRuntimeEnv, defaultCommandRunner,                    } from '../utils/exec.js';

                                                                                         
                                   
                
             
             
              
              
              
 

                                                            
                                                         

// One request at a time per device. Only a failure before writing permits fallback.
class Connection {
           greeting                 ;
          child        ;
          pending                         ;
          closed = false;

  constructor(program         , deviceId        , onClose            ) {
    const child = spawn(program.executable, [program.developer, deviceId], {
      env: buildRuntimeEnv(), stdio: ['pipe', 'pipe', 'ignore'],
    });
    this.child = child;
    this.greeting = this.reply(5000);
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

          reply(timeout        )                  {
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

  stop()       { this.child.kill(); }

  async send(command                  )                   {
    if (this.closed || this.child.killed || !this.child.stdin.writable) return false;
    const { op, x = 0, y = 0, ex = 0, ey = 0, ms = 0 } = command;
    const response = this.reply(ms + 2500);
    this.child.stdin.write([op, x, y, ex, ey, ms].join(' ') + '\n');
    const line = await response;
    if (line === 'unsent') {
      this.stop();
      return false;
    }
    if (line !== 'ok') {
      this.stop();
      throw new Error('DTUHID input was interrupted. Delivery uncertain, action not repeated.');
    }
    return true;
  }
}

export class DtuHid {
                   run               ;
                   cacheDir         ;
          program                          ;
                   devices = new Map                                    ();
                   queues = new Map                       ();
                   drags = new Map                    ();
                   retryAfter = new Map                ();
                   retries = new Map                        ();
          directory         ;
          disposed = false;
          unsupported = false;
  reason                = null;

  constructor(
    run                = defaultCommandRunner,
    options                        = {},
  ) {
    this.run = run;
    this.cacheDir = options.cacheDir ?? (run === defaultCommandRunner ? join(getStateBaseDir(), 'digitizer') : undefined);
  }

          cleanup = () => {
    if (this.directory) rmSync(this.directory, { recursive: true, force: true });
    this.directory = undefined;
  };

  connectedIds()           {
    return [...this.devices.keys()];
  }

  disconnect(id        )       {
    clearTimeout(this.retries.get(id));
    this.retries.delete(id);
    this.retryAfter.delete(id);
    this.drags.delete(id);
    void this.devices.get(id)?.then(c => c?.stop());
    this.devices.delete(id);
  }

  dispose()       {
    this.disposed = true;
    for (const device of this.devices.values()) void device.then(c => c?.stop());
    this.drags.clear();
    for (const timer of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
    process.off('exit', this.cleanup);
    this.cleanup();
  }

          async prepare()                          {
    const selected = await this.run('xcode-select', ['-p'], { timeoutMs: 2000 });
    const developer = selected.stdout.trim();
    if (selected.exitCode || !developer || this.disposed) return null;
    const source = fileURLToPath(new URL('./dtuhid.m', import.meta.url));
    if (this.cacheDir) {
      mkdirSync(this.cacheDir, { recursive: true, mode: 0o700 });
      const digest = createHash('sha256').update(readFileSync(source, 'utf8')).digest('hex').slice(0, 24);
      const cached = join(this.cacheDir, `input-${digest}`);
      if (existsSync(cached)) return { executable: cached, developer };
      const tmp = `${cached}-${randomUUID()}`;
      const result = await this.run('xcrun', ['--sdk', 'macosx', 'clang', '-fobjc-arc',
        '-framework', 'Foundation', source, '-o', tmp], { timeoutMs: 15000 });
      if (result.exitCode) {
        rmSync(tmp, { force: true });
        this.reason = 'Native helper build failed';
        return null;
      }
      chmodSync(tmp, 0o700);
      renameSync(tmp, cached);
      return { executable: cached, developer };
    }
    this.directory = mkdtempSync(join(tmpdir(), 'mobile-digitizer-'));
    process.once('exit', this.cleanup);
    const executable = join(this.directory, 'input');
    const result = await this.run('xcrun', ['--sdk', 'macosx', 'clang', '-fobjc-arc',
      '-framework', 'Foundation', source, '-o', executable], { timeoutMs: 15000 });
    if (result.exitCode) {
      this.reason = 'Native helper build failed';
      return null;
    }
    return { executable, developer };
  }

  // A new handshake can stall an idb contact. Defer it until input has been idle.
          retryWhenIdle(id        )       {
    const deadline = this.retryAfter.get(id);
    if (!deadline || this.disposed || this.unsupported || this.devices.has(id)) return;
    clearTimeout(this.retries.get(id));
    this.retries.set(id, setTimeout(() => {
      this.retries.delete(id);
      void this.connect(id);
    }, Math.max(3000, deadline - Date.now() + 100)).unref());
  }

          connect(id        )                             {
    if (this.disposed || this.unsupported || Date.now() < (this.retryAfter.get(id) ?? 0)) return Promise.resolve(null);
    const active = this.devices.get(id);
    if (active) return active;
    let wasReady = false;
    const opening                             = (async () => {
      this.program ??= this.prepare().catch(() => null);
      const program = await this.program;
      if (!program || this.disposed) return null;
      const connection = new Connection(program, id, () => {
        if (this.devices.get(id) !== opening || this.disposed) return;
        this.devices.delete(id);
        this.retryAfter.set(id, Date.now() + (wasReady ? 5000 : 30000));
        if (wasReady) {
          this.reason = 'Digitizer disconnected';
          // Retry once in the background, never loop on a failed handshake.
          this.retryWhenIdle(id);
        }
      });
      const greeting = await connection.greeting;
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
        this.retryAfter.set(id, Date.now() + 30000);
        this.reason ??= 'Digitizer unavailable';
      }
    });
    return opening;
  }

  async available(id        )                   { return !!await this.connect(id); }

  async send(id        , command                  )                   {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const next = previous.then(async () => {
      const { op, ms = 0 } = command;
      const continuing = op === 'move' || op === 'cancel' || op === 'up';
      if (this.retryAfter.has(id) && !this.drags.has(id)) {
        // Even after cooldown, use legacy input until the replacement actually replies.
        this.retryWhenIdle(id);
        return false;
      }
      const connection = continuing ? this.drags.get(id) : await this.connect(id);
      if (op !== 'move') this.drags.delete(id);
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
