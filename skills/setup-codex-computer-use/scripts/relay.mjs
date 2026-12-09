import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, writeFileSync,
} from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

const host = '127.0.0.1';
const backendShutdownMs = 8000;
const idleCleanupGraceMs = 30000;
const directory = join(homedir(), '.local', 'share', 'codex-computer-use-relay');
const defaultLcu = join(homedir(), '.local', 'share', 'lcu', 'current', 'bin', 'lcu');
const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  config: { type: 'string' }, port: { type: 'string' }, lcu: { type: 'string' },
} });
const [mode] = positionals;
const configPath = resolve(values.config ?? join(directory, 'relay.json'));

function readConfig() {
  const fd = openSync(configPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0 || stat.size > 1024) {
      throw new Error('Expected a private relay config owned by this user');
    }
    const config = JSON.parse(readFileSync(fd, 'utf8'));
    if (!validPort(config.port) || typeof config.token !== 'string' || !/^[a-f0-9]{64}$/.test(config.token)) {
      throw new Error('Invalid relay config');
    }
    return config;
  } finally {
    closeSync(fd);
  }
}

function validPort(port) {
  return Number.isInteger(port) && port >= 1024 && port <= 65535;
}

function init() {
  const port = Number(values.port ?? '18766');
  if (!validPort(port)) throw new Error('Port must be between 1024 and 65535');
  mkdirSync(dirname(configPath), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(configPath, `${JSON.stringify({ port, token: randomBytes(32).toString('hex') })}\n`, {
      flag: 'wx', mode: 0o600,
    });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  console.error(`Relay config ready for ${host}:${readConfig().port}`);
}

// The only relay-specific frame is a short first line. Forward everything after it unchanged.
function readHeader(socket, onHeader) {
  let chunks = Buffer.alloc(0);
  const timer = setTimeout(() => socket.destroy(new Error('Relay handshake timed out')), 5000);
  socket.once('close', () => clearTimeout(timer));
  function onData(chunk) {
    const newline = chunk.indexOf(10);
    const headerLength = newline === -1 ? chunk.length : newline;
    if (chunks.length + headerLength > 96) {
      socket.destroy(new Error('Invalid relay handshake'));
      return;
    }
    chunks = Buffer.concat([chunks, chunk.subarray(0, headerLength)]);
    if (newline === -1) return;
    socket.pause();
    socket.removeListener('data', onData);
    clearTimeout(timer);
    if (newline + 1 < chunk.length) socket.unshift(chunk.subarray(newline + 1));
    onHeader(chunks);
  }
  socket.on('data', onData);
}

function serve({ port, token }) {
  const backend = resolve(values.lcu ?? defaultLcu);
  // Gemini's local MCP connector does not supply a task-end hook. LCU owns its idle turn cleanup.
  const idleEndMs = Number(process.env.LCU_IDLE_END_MS || '60000');
  if (!Number.isSafeInteger(idleEndMs) || idleEndMs < 1 || idleEndMs > 2 ** 31 - 1 - idleCleanupGraceMs) {
    throw new Error('LCU_IDLE_END_MS must be a positive integer within the supported timer range');
  }
  const backendEnv = { ...process.env, LCU_IDLE_END_MS: String(idleEndMs) };
  const expectedToken = Buffer.from(token, 'ascii');
  const active = new Set();
  let stopping = false;
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    if (active.size >= 8) {
      socket.destroy();
      return;
    }
    const connection = { socket, stopBackend: undefined };
    active.add(connection);
    socket.on('error', () => socket.destroy());
    socket.once('end', () => socket.end());
    socket.once('close', () => {
      if (!connection.stopBackend) active.delete(connection);
    });
    readHeader(socket, (secret) => {
      if (secret.length !== expectedToken.length || !timingSafeEqual(secret, expectedToken)) {
        socket.destroy();
        return;
      }
      const child = spawn(backend, ['mcp'], { env: backendEnv, stdio: ['pipe', 'pipe', 'inherit'] });
      let drainTimer;
      let shutdownTimer;
      connection.stopBackend = () => {
        clearTimeout(drainTimer);
        if (shutdownTimer || child.exitCode !== null || child.signalCode !== null) return;
        child.stdin.end();
        shutdownTimer = setTimeout(() => child.kill(), backendShutdownMs);
        shutdownTimer.unref();
      };
      child.on('error', (error) => {
        console.error(`LCU: ${error.message}`);
        socket.destroy();
      });
      child.stdin.on('error', () => socket.destroy());
      child.once('close', () => {
        clearTimeout(drainTimer);
        clearTimeout(shutdownTimer);
        active.delete(connection);
        socket.end();
      });
      child.once('spawn', () => {
        if (socket.destroyed) {
          connection.stopBackend();
          return;
        }
        console.error('Authenticated local MCP session opened');
        socket.write('OK\n');
        const pendingCalls = new Set();
        let completedCall = false;
        let messagesValid = true;
        const observe = (stream, update) => {
          const lines = createInterface({ input: stream, terminal: false });
          lines.on('line', (line) => {
            try {
              const message = JSON.parse(line);
              if (!message || typeof message !== 'object' || Array.isArray(message)) messagesValid = false;
              else update(message);
            } catch {
              messagesValid = false;
            }
          });
          return lines;
        };
        const requests = observe(socket, ({ id, method }) => {
          if (method === 'tools/call') pendingCalls.add(id);
        });
        const responses = observe(child.stdout, ({ id, result, error }) => {
          if ((result !== undefined || error !== undefined) && pendingCalls.delete(id)) completedCall = true;
        });
        socket.pipe(child.stdin, { end: false });
        child.stdout.pipe(socket, { end: false });
        socket.once('close', () => {
          requests.close();
          responses.close();
          child.stdout.resume();
          if (child.exitCode !== null || child.signalCode !== null) return;
          if (stopping || !messagesValid || !completedCall || pendingCalls.size > 0) {
            connection.stopBackend();
            return;
          }
          // Keep an idle backend alive long enough for LCU's Stop and native cleanup to finish.
          drainTimer = setTimeout(connection.stopBackend, idleEndMs + idleCleanupGraceMs);
          drainTimer.unref();
        });
      });
    });
  });
  server.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
  server.listen(port, host, () => console.error(`Codex Computer Use relay listening on ${host}:${port}`));
  const stop = () => {
    stopping = true;
    server.close();
    for (const connection of active) {
      connection.stopBackend?.();
      connection.socket.destroy();
    }
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

function client({ port, token }) {
  const socket = createConnection({ host, port, allowHalfOpen: true });
  let connected = false;
  socket.once('connect', () => socket.write(`${token}\n`));
  socket.on('error', (error) => {
    console.error(`Codex Computer Use relay: ${error.message}`);
    process.exitCode = 1;
  });
  socket.once('end', () => {
    if (!connected) console.error('Codex Computer Use relay closed before accepting the connection');
    socket.end();
  });
  socket.once('close', () => {
    process.stdin.unpipe(socket);
    process.stdin.pause();
    if (!connected) process.exitCode = 1;
  });
  readHeader(socket, (header) => {
    if (!header.equals(Buffer.from('OK'))) {
      socket.destroy(new Error('Invalid response from the relay'));
      return;
    }
    connected = true;
    process.stdin.pipe(socket);
    socket.pipe(process.stdout, { end: false });
  });
}

try {
  if (positionals.length !== 1) throw new Error('Usage: node relay.mjs init|serve|client [--config PATH]');
  switch (mode) {
    case 'init': init(); break;
    case 'serve': serve(readConfig()); break;
    case 'client': client(readConfig()); break;
    default: throw new Error('Usage: node relay.mjs init|serve|client [--config PATH]');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
