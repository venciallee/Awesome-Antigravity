import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, rmdirSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

const instrumentsUpstream = 'https://github.com/nemanjavlahovic/instruments-mcp-server.git';
const instrumentsRevision = 'c24095656dd875fbb03b556e74e44ba41604f63b';
const xcrun = '/usr/bin/xcrun';
const declaredServers = ['xcode', 'instruments'];

function commandOutput(command, args, options = {}) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim();
}

function readConfig(path) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info?.isSymbolicLink()) {
    throw new Error(`Use --config with the resolved file instead of the symlink: ${path}`);
  }
  const raw = info ? readFileSync(path, 'utf8') : null;
  // Match quoted strings first so that URLs and comment characters inside strings survive.
  const json = (raw ?? '').replace(/^\uFEFF/, '')
    .replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, (value) => value.startsWith('"') ? value : ' ')
    .replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (value) => value === ',' ? '' : value);
  const config = json.trim() ? JSON.parse(json) : {};
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error(`Expected an object in ${path}`);
  }
  const servers = config.mcpServers ?? {};
  if (typeof servers !== 'object' || Array.isArray(servers)) {
    throw new Error(`Expected an mcpServers object in ${path}`);
  }
  return { raw, config, servers };
}

function developerDirectory() {
  let selected;
  try {
    selected = commandOutput('/usr/bin/xcode-select', ['-p']);
  } catch {
    // The standard full Xcode location works even if xcode-select is unset.
  }
  const explicit = process.env.DEVELOPER_DIR;
  const candidates = explicit ? [explicit] : [selected, '/Applications/Xcode.app/Contents/Developer'];
  for (const candidate of new Set(candidates.filter(Boolean))) {
    const directory = candidate.endsWith('.app') ? join(candidate, 'Contents', 'Developer') : candidate;
    if (!existsSync(directory)) continue;
    const env = { ...process.env, DEVELOPER_DIR: directory };
    try {
      commandOutput(xcrun, ['--find', 'mcpbridge'], { env, timeout: 10000 });
      commandOutput(xcrun, ['--find', 'xctrace'], { env, timeout: 10000 });
      return directory;
    } catch {
      // The Command Line Tools installation and older Xcode builds may lack these tools.
    }
  }
  throw new Error('Full Xcode with mcpbridge and xctrace is required. Open Xcode to finish first launch or provide DEVELOPER_DIR.');
}

function installInstruments(configPath) {
  const root = join(dirname(configPath), 'awesome-antigravity', 'instruments-mcp');
  const target = join(root, instrumentsRevision);
  const entry = join(target, 'dist', 'index.js');
  if (existsSync(entry)) return entry;
  mkdirSync(root, { recursive: true });
  const stage = mkdtempSync(join(root, '.install-'));
  const run = (command, args) => execFileSync(command, args, { cwd: stage, stdio: 'inherit' });
  try {
    run('git', ['init', '--quiet']);
    run('git', ['fetch', '--quiet', '--depth', '1', instrumentsUpstream, instrumentsRevision]);
    run('git', ['checkout', '--quiet', '--detach', 'FETCH_HEAD']);
    if (commandOutput('git', ['rev-parse', 'HEAD'], { cwd: stage }) !== instrumentsRevision) {
      throw new Error('The InstrumentsMCP checkout did not match the pinned revision.');
    }
    run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/']);
    run('npm', ['--ignore-scripts', 'run', 'build']);
    if (!existsSync(join(stage, 'dist', 'index.js'))) {
      throw new Error('InstrumentsMCP did not produce dist/index.js.');
    }
    try {
      renameSync(stage, target);
    } catch (error) {
      if (!existsSync(entry)) throw error;
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  return entry;
}

function saveMissingServers(path, additions) {
  mkdirSync(dirname(path), { recursive: true });
  const lock = `${path}.setup-xcode-mcp.lock`;
  mkdirSync(lock);
  const suffix = randomUUID();
  const temporary = `${path}.${suffix}.tmp`;
  const backup = `${path}.bak-${suffix}`;
  try {
    const { raw, config, servers } = readConfig(path);
    const missing = Object.entries(additions).filter(([name]) => !Object.hasOwn(servers, name));
    if (missing.length === 0) return;
    const updated = { ...config, mcpServers: { ...servers, ...Object.fromEntries(missing) } };
    writeFileSync(temporary, `${JSON.stringify(updated, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    if (readConfig(path).raw !== raw) {
      throw new Error('The MCP config changed during setup. Run setup again to merge with the current file.');
    }
    if (raw !== null) writeFileSync(backup, raw, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, path);
    console.log(`Added ${missing.map(([name]) => name).join(', ')} to ${path}`);
    if (raw !== null) console.log(`Original config: ${backup}`);
  } finally {
    rmSync(temporary, { force: true });
    rmdirSync(lock);
  }
}

function probe(name, entry) {
  if (!entry || entry.disabled || typeof entry.command !== 'string') {
    throw new Error('No enabled local stdio configuration');
  }
  return new Promise((resolveProbe, rejectProbe) => {
    const child = spawn(entry.command, entry.args ?? [], {
      cwd: entry.cwd,
      env: { ...process.env, ...entry.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines = createInterface({ input: child.stdout });
    let stderr = '';
    let done = false;
    function finish(error, summary) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      lines.close();
      child.stdin.end();
      child.kill();
      if (error) rejectProbe(error);
      else resolveProbe(summary);
    }
    const timeout = setTimeout(() => finish(new Error('MCP probe did not finish within 30 seconds')), 30000);
    const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-1200); });
    child.stdin.on('error', (error) => finish(error));
    child.on('error', (error) => finish(error));
    child.on('close', (code) => finish(new Error(stderr.trim() || `Server exited (${code}) during the MCP check`)));
    lines.on('line', (line) => {
      try {
        const message = JSON.parse(line);
        if (message.error && [1, 2, 3].includes(message.id)) {
          finish(new Error(message.error.message));
        } else if (message.id === 1) {
          send({ method: 'notifications/initialized' });
          send({ id: 2, method: 'tools/list', params: {} });
        } else if (message.id === 2) {
          const tools = message.result.tools.map((tool) => tool.name);
          if (name === 'xcode') {
            if (!tools.some((tool) => ['BuildProject', 'XcodeBuildProject'].includes(tool))) {
              throw new Error('No Xcode build tool was advertised');
            }
            finish(undefined, `${tools.length} tools advertised`);
          } else {
            if (!tools.includes('profile_cpu') || !tools.includes('instruments_status')) {
              throw new Error('Expected InstrumentsMCP tools were not advertised');
            }
            send({ id: 3, method: 'tools/call', params: { name: 'instruments_status', arguments: {} } });
          }
        } else if (message.id === 3) {
          const result = message.result;
          const status = result.structuredContent ?? JSON.parse(result.content.find((item) => item.type === 'text').text);
          if (result.isError || status.available !== true) {
            throw new Error(status.error ?? 'InstrumentsMCP reports that xctrace is unavailable');
          }
          finish(undefined, `profile_cpu advertised (${status.version ?? 'xctrace available'})`);
        }
      } catch (error) {
        finish(error);
      }
    });
    send({ id: 1, method: 'initialize', params: {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'setup-xcode-mcp', version: '1.0.0' },
    } });
  });
}

async function main() {
  const { values } = parseArgs({ options: { check: { type: 'boolean' }, config: { type: 'string' } } });
  const path = resolve(values.config ?? join(homedir(), '.gemini', 'config', 'mcp_config.json'));
  if (process.platform !== 'darwin' || Number(process.versions.node.split('.')[0]) < 20) {
    throw new Error('Run on macOS with Node.js 20 or later.');
  }
  const { servers } = readConfig(path);
  if (!values.check && declaredServers.some((name) => !Object.hasOwn(servers, name))) {
    const env = { DEVELOPER_DIR: developerDirectory() };
    const additions = { xcode: { command: xcrun, args: ['mcpbridge'], env } };
    if (!Object.hasOwn(servers, 'instruments')) {
      additions.instruments = { command: process.execPath, args: [installInstruments(path)], env, timeoutSeconds: 300 };
    }
    saveMissingServers(path, additions);
  }
  const configured = readConfig(path).servers;
  const results = await Promise.allSettled(declaredServers.map(async (name) => probe(name, configured[name])));
  results.forEach((result, index) => {
    const name = declaredServers[index];
    if (result.status === 'fulfilled') console.log(`${name}: ${result.value}`);
    else {
      console.error(`${name}: ${result.reason.message}`);
      process.exitCode = 1;
    }
  });
  if (!values.check) console.log('Open Antigravity → Customizations → Installed → MCP Servers to check app loading.');
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
