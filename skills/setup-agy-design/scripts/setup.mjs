import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const PLUGIN_NAME = 'agy-design';
const DEFAULT_REPO = 'https://github.com/venciallee/Awesome-Antigravity.git';
const DEFAULT_REF = 'main';
const REQUIRED_NODE_MAJOR = 22;
const CANVAS_RESOURCE_URI = 'ui://agy-design/canvas.html';
const REQUIRED_FILES = [
  'plugin.json',
  'mcp_config.json',
  'runtime/dist/mcp-server.js',
  'runtime/dist/doctor.js',
  'runtime/dist/ui/canvas.html',
  'skills/design/SKILL.md',
  'agents/design-verifier.md',
];
const EXPECTED_CORE_TOOLS = [
  'design_doctor',
  'design_open_canvas',
  'design_upsert_board',
  'design_probe',
  'design_export',
  'design_privacy_scan',
];

function usage() {
  return [
    'Usage: node setup.mjs [options]',
    '',
    'Install, update, and verify the AGY Design plugin for Google Antigravity.',
    '',
    'Options:',
    '  --check               Verify the installed plugin without changing files',
    '  --source <path>       Plugin directory or checkout. With --check, compare installed runtime and design inputs.',
    '  --plugins-dir <path>  Antigravity plugins directory (default: ~/.gemini/config/plugins)',
    '  --install-dir <path>  Managed checkout directory used when no local repo is found',
    '  --copy                Copy plugin files into plugins-dir instead of creating a symlink',
    '  --update              Refresh the managed checkout from upstream before linking',
    '  --force               Replace an existing conflicting file, symlink, or directory',
    `  --repo <url>          Upstream Git URL for standalone install (default: ${DEFAULT_REPO})`,
    `  --ref <ref>           Git branch, tag, or commit to fetch (default: ${DEFAULT_REF})`,
    '  --json                Output machine-readable JSON',
    '  -h, --help            Show this help message',
  ].join('\n');
}

function nodeMajorVersion() {
  return Number(process.versions.node.split('.')[0] ?? 0);
}

function validatePluginDir(dir) {
  const missing = REQUIRED_FILES.filter((rel) => !existsSync(join(dir, rel)));
  if (missing.length > 0) {
    return { valid: false, reason: `Missing required files in ${dir}: ${missing.join(', ')}` };
  }
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'));
    if (manifest?.name !== PLUGIN_NAME) {
      return { valid: false, reason: `Expected plugin.json name "${PLUGIN_NAME}" in ${dir}` };
    }
    const mcpConfig = JSON.parse(readFileSync(join(dir, 'mcp_config.json'), 'utf8'));
    if (!mcpConfig?.mcpServers?.[PLUGIN_NAME]) {
      return { valid: false, reason: `Expected mcpServers.${PLUGIN_NAME} in ${join(dir, 'mcp_config.json')}` };
    }
    return { valid: true, version: manifest.version ?? 'unknown' };
  } catch (error) {
    return { valid: false, reason: `Invalid plugin metadata in ${dir}: ${error.message}` };
  }
}

function resolveCandidateSource(candidate) {
  const abs = resolve(candidate);
  const direct = validatePluginDir(abs);
  if (direct.valid) return abs;
  const nested = join(abs, 'plugins', PLUGIN_NAME);
  const nestedCheck = validatePluginDir(nested);
  if (nestedCheck.valid) return nested;
  return null;
}

function detectLocalSource(explicitSource) {
  if (explicitSource) {
    const resolved = resolveCandidateSource(explicitSource);
    if (!resolved) {
      throw new Error(`Not a valid AGY Design plugin directory or checkout: ${explicitSource}`);
    }
    return resolved;
  }

  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(scriptDir, '..', '..', '..'),
    process.cwd(),
  ];
  for (const candidate of candidates) {
    const found = resolveCandidateSource(candidate);
    if (found) return found;
  }
  return null;
}

function runCommand(command, args, options = {}) {
  try {
    return execFileSync(command, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120000,
      ...options,
    }).trim();
  } catch (error) {
    const stderr = error?.stderr ? String(error.stderr).trim() : '';
    const detail = stderr || error.message;
    throw new Error(`${command} ${args[0] ?? ''} failed: ${detail}`);
  }
}

function fetchManagedCheckout({ repo, ref, installDir, update }) {
  const existingValid = existsSync(installDir) && validatePluginDir(installDir).valid;
  if (existingValid && !update) {
    return { sourceDir: installDir, action: 'reused-managed-checkout' };
  }

  mkdirSync(dirname(installDir), { recursive: true });
  const tempRoot = mkdtempSync(join(tmpdir(), 'agy-design-fetch-'));
  const bareRepo = join(tempRoot, 'repo.git');
  const archive = join(tempRoot, 'plugin.tar');
  const stageDir = mkdtempSync(join(dirname(installDir), '.agy-design-stage-'));
  const gitEnv = { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' };

  try {
    runCommand('git', ['init', '--bare', '-q', bareRepo], { env: gitEnv });
    runCommand('git', ['-C', bareRepo, 'fetch', '--no-tags', '--depth=1', repo, ref], { env: gitEnv });
    runCommand('git', ['-C', bareRepo, 'archive', '--format=tar', '-o', archive, `FETCH_HEAD:plugins/${PLUGIN_NAME}`], { env: gitEnv });
    runCommand('tar', ['-xf', archive, '-C', stageDir]);

    const check = validatePluginDir(stageDir);
    if (!check.valid) {
      throw new Error(`Fetched upstream plugin is incomplete: ${check.reason}`);
    }

    if (existsSync(installDir)) {
      const backupDir = `${installDir}.bak-${Date.now()}`;
      renameSync(installDir, backupDir);
      try {
        renameSync(stageDir, installDir);
        rmSync(backupDir, { recursive: true, force: true });
      } catch (swapError) {
        if (!existsSync(installDir) && existsSync(backupDir)) {
          renameSync(backupDir, installDir);
        }
        throw swapError;
      }
      return { sourceDir: installDir, action: 'updated-managed-checkout' };
    }

    renameSync(stageDir, installDir);
    return { sourceDir: installDir, action: 'downloaded-managed-checkout' };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
    rmSync(stageDir, { recursive: true, force: true });
  }
}

function safeRealpath(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function installIntoPluginsDir({ sourceDir, pluginsDir, copy, force }) {
  mkdirSync(pluginsDir, { recursive: true });
  const target = join(pluginsDir, PLUGIN_NAME);
  const resolvedSource = realpathSync(sourceDir);
  const existing = lstatSync(target, { throwIfNoEntry: false });

  if (existing) {
    if (!copy && existing.isSymbolicLink()) {
      const linkedReal = safeRealpath(target);
      if (linkedReal === resolvedSource) {
        return { target, mode: 'symlink', action: 'already-linked' };
      }
      if (!force) {
        const rawLink = readlinkSync(target);
        throw new Error(
          `Existing symlink at ${target} points to ${rawLink} (not ${resolvedSource}). ` +
          'Re-run with --force to replace it.',
        );
      }
    } else if (!force) {
      throw new Error(
        `Existing path at ${target} would be overwritten. ` +
        'Inspect it first or re-run with --force to replace it.',
      );
    }

    if (copy) {
      const stage = mkdtempSync(join(pluginsDir, `.${PLUGIN_NAME}-copy-`));
      let backup = null;
      try {
        cpSync(resolvedSource, stage, { recursive: true, dereference: true });
        backup = `${target}.bak-${Date.now()}`;
        renameSync(target, backup);
        renameSync(stage, target);
        rmSync(backup, { recursive: true, force: true });
        return { target, mode: 'copy', action: 'replaced-copy' };
      } catch (error) {
        if (!existsSync(target) && backup && existsSync(backup)) {
          renameSync(backup, target);
        }
        rmSync(stage, { recursive: true, force: true });
        throw error;
      }
    }

    rmSync(target, { recursive: true, force: true });
    symlinkSync(resolvedSource, target, process.platform === 'win32' ? 'junction' : 'dir');
    return { target, mode: 'symlink', action: 'replaced-symlink' };
  }

  if (copy) {
    const stage = mkdtempSync(join(pluginsDir, `.${PLUGIN_NAME}-copy-`));
    try {
      cpSync(resolvedSource, stage, { recursive: true, dereference: true });
      renameSync(stage, target);
      return { target, mode: 'copy', action: 'copied' };
    } catch (error) {
      rmSync(stage, { recursive: true, force: true });
      throw error;
    }
  }

  symlinkSync(resolvedSource, target, process.platform === 'win32' ? 'junction' : 'dir');
  return { target, mode: 'symlink', action: 'linked' };
}

// Compare only the shipped inputs of the selected plugin. No Git checkout,
// project files, runtime source tree or account information are required.
function compareSource(installed, source) {
  const groups = [
    'plugin.json', 'mcp_config.json', 'hooks.json', 'runtime/package.json', 'runtime/dist', 'runtime/vendor', 'skills',
    'agents', 'packs', 'assets', 'scripts', 'starters', 'templates',
  ];
  const digest = data => createHash('sha256').update(data).digest('hex');
  function fingerprint(root) {
    function visit(rel) {
      const file = join(root, rel);
      const info = lstatSync(file, { throwIfNoEntry: false });
      if (!info) return null;
      if (info.isFile()) return digest(readFileSync(file));
      if (!info.isDirectory()) throw new Error('Unexpected link or special file inside plugin inputs');
      return digest(JSON.stringify(readdirSync(file).filter(n=>n!=='.DS_Store').sort()
        .map(name=>[name,visit(join(rel,name))])));
    }
    if (lstatSync(join(root, 'runtime')).isSymbolicLink())
      throw new Error('Unexpected link inside plugin inputs');
    return groups.map(visit);
  }
  const current = fingerprint(installed);
  const expected = fingerprint(realpathSync(source));
  const changed = groups.filter((_, i) => current[i] !== expected[i]);
  return {
    matches: changed.length === 0, changed,
    fingerprint: digest(JSON.stringify(current)),
    expected: digest(JSON.stringify(expected)),
  };
}

function runDoctorCheck(pluginDir) {
  const doctorPath = join(pluginDir, 'runtime', 'dist', 'doctor.js');
  const out = runCommand(process.execPath, [doctorPath, '--json'], { timeout: 15000 });
  const report = JSON.parse(out);
  return report;
}

function probeMcpServer(pluginDir) {
  const serverPath = join(pluginDir, 'runtime', 'dist', 'mcp-server.js');
  return new Promise((resolveProbe, rejectProbe) => {
    const child = spawn(process.execPath, [serverPath], {
      cwd: pluginDir,
      env: { ...process.env, PLUGIN_ROOT: pluginDir },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const lines = createInterface({ input: child.stdout });
    let stderr = '';
    let finished = false;
    let toolNames = [];
    let resourceUris = [];

    function finish(error, summary) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      lines.close();
      try { child.stdin.end(); } catch { /* ignore */ }
      try { child.kill(); } catch { /* ignore */ }
      if (error) rejectProbe(error);
      else resolveProbe(summary);
    }

    const timer = setTimeout(() => {
      finish(new Error('MCP server probe timed out after 20 seconds'));
    }, 20000);

    const send = (msg) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
    };

    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-1200);
    });
    child.stdin.on('error', (error) => finish(error));
    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      finish(new Error(stderr.trim() || `AGY Design MCP server exited (${code}) during probe`));
    });

    lines.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const message = JSON.parse(trimmed);
        if (message.error && [1, 2, 3, 4].includes(message.id)) {
          finish(new Error(`MCP error on step ${message.id}: ${message.error.message ?? JSON.stringify(message.error)}`));
          return;
        }
        if (message.id === 1) {
          send({ method: 'notifications/initialized' });
          send({ id: 2, method: 'tools/list', params: {} });
        } else if (message.id === 2) {
          const tools = message.result?.tools;
          if (!Array.isArray(tools)) {
            throw new Error('tools/list did not return an array of tools');
          }
          toolNames = tools.map((t) => t.name);
          const missingTools = EXPECTED_CORE_TOOLS.filter((name) => !toolNames.includes(name));
          if (missingTools.length > 0) {
            throw new Error(`Missing expected MCP tools: ${missingTools.join(', ')}`);
          }
          send({ id: 3, method: 'resources/list', params: {} });
        } else if (message.id === 3) {
          const resources = message.result?.resources;
          if (!Array.isArray(resources)) {
            throw new Error('resources/list did not return an array of resources');
          }
          resourceUris = resources.map((r) => r.uri);
          if (!resourceUris.includes(CANVAS_RESOURCE_URI)) {
            throw new Error(`Canvas MCP App resource ${CANVAS_RESOURCE_URI} was not advertised`);
          }
          send({ id: 4, method: 'tools/call', params: { name: 'design_doctor', arguments: {} } });
        } else if (message.id === 4) {
          const result = message.result;
          if (!result || result.isError) {
            throw new Error('design_doctor tool call returned an error');
          }
          const doctorOk = result.structuredContent?.ok === true;
          if (!doctorOk) {
            throw new Error('design_doctor reported ok !== true');
          }
          finish(undefined, {
            toolCount: toolNames.length,
            canvasResource: CANVAS_RESOURCE_URI,
            doctorOk,
          });
        }
      } catch (error) {
        finish(error);
      }
    });

    send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'setup-agy-design', version: '1.0.0' },
      },
    });
  });
}

function formatHumanSummary(summary) {
  const lines = [];
  if (summary.mode === 'check') {
    lines.push(`AGY Design Check: OK (v${summary.version})`);
  } else {
    lines.push(`AGY Design Setup: OK (v${summary.version})`);
  }
  lines.push(`  Plugin path:   ${summary.target}`);
  if (summary.resolvedSource && summary.resolvedSource !== summary.target) {
    lines.push(`  Linked source: ${summary.resolvedSource}`);
  }
  if (summary.sourceCheck) lines.push('  Matched plugin inputs ' + summary.sourceCheck.fingerprint);
  if (summary.installAction) {
    lines.push(`  Action:        ${summary.installAction}`);
  }
  lines.push(`  Node.js:       v${summary.doctor.node.version} (supported)`);
  lines.push(
    `  MCP probe:     ${summary.mcp.toolCount} tools, ${summary.mcp.canvasResource}, design_doctor OK`,
  );

  const optional = [
    ['Chrome/Chromium', summary.doctor.chromium, 'unlocks CDP probes, vector PDF, screenshot PPTX'],
    ['Blender', summary.doctor.blender, 'unlocks .glb modeling & Cycles/EEVEE 3D renders'],
    ['ffmpeg', summary.doctor.ffmpeg, 'unlocks MP4/WebM motion video encoding'],
  ];
  lines.push('  Optional engines:');
  for (const [label, status, note] of optional) {
    const mark = status?.available ? '[OK]' : '[--]';
    const detail = status?.available
      ? `${status.version ?? 'detected'} (${status.path})`
      : `not found (${note})`;
    lines.push(`    ${mark} ${label}: ${detail}`);
  }

  if (summary.mode !== 'check') {
    lines.push('');
    lines.push('Next steps:');
    lines.push('  1. Reopen Antigravity so it loads the AGY Design plugin.');
    lines.push('  2. Type /design to open the side-pane canvas, or run design_doctor.');
    if (summary.installMode === 'symlink') {
      lines.push('  Note: Keep the linked source folder in place (or re-run with --copy --force to copy it).');
    }
  }

  return lines.join('\n');
}

async function main() {
  const { values } = parseArgs({
    options: {
      check: { type: 'boolean', default: false },
      source: { type: 'string' },
      'plugins-dir': { type: 'string' },
      'install-dir': { type: 'string' },
      copy: { type: 'boolean', default: false },
      update: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      repo: { type: 'string', default: DEFAULT_REPO },
      ref: { type: 'string', default: DEFAULT_REF },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    console.log(usage());
    return;
  }

  const major = nodeMajorVersion();
  if (major < REQUIRED_NODE_MAJOR) {
    throw new Error(
      `Node.js ${REQUIRED_NODE_MAJOR} or later is required (detected v${process.versions.node}). ` +
      'Upgrade Node.js and run setup again.',
    );
  }

  const pluginsDir = resolve(values['plugins-dir'] ?? join(homedir(), '.gemini', 'config', 'plugins'));
  const installDir = resolve(
    values['install-dir'] ?? join(dirname(pluginsDir), 'awesome-antigravity', PLUGIN_NAME),
  );
  const target = join(pluginsDir, PLUGIN_NAME);

  let installAction = null;
  let installMode = null;

  if (!values.check) {
    let sourceDir = detectLocalSource(values.source);
    let fetchAction = null;
    if (!sourceDir) {
      const fetched = fetchManagedCheckout({
        repo: values.repo,
        ref: values.ref,
        installDir,
        update: values.update,
      });
      sourceDir = fetched.sourceDir;
      fetchAction = fetched.action;
    }

    const installed = installIntoPluginsDir({
      sourceDir,
      pluginsDir,
      copy: values.copy,
      force: values.force,
    });
    installMode = installed.mode;
    installAction = fetchAction ? `${fetchAction}, ${installed.action}` : installed.action;
  }

  const targetInfo = lstatSync(target, { throwIfNoEntry: false });
  if (!existsSync(target)) {
    if (targetInfo?.isSymbolicLink()) {
      throw new Error(
        `Broken symlink at ${target} -> ${readlinkSync(target)}. Re-run setup with --force to repair it.`,
      );
    }
    throw new Error(
      `AGY Design is not installed at ${target}. Run without --check to install it.`,
    );
  }

  const resolvedSource = realpathSync(target);
  const validation = validatePluginDir(resolvedSource);
  if (!validation.valid) {
    throw new Error(validation.reason);
  }

  let sourceCheck;
  if (values.check && values.source !== undefined) {
    if (!values.source.trim()) throw new Error('Provide a source directory to compare');
    sourceCheck = compareSource(resolvedSource, detectLocalSource(values.source));
    if (!sourceCheck.matches) {
      if (values.json) {
        console.log(JSON.stringify({ok:false,mode:'check',version:validation.version,sourceCheck},null,2));
      } else {
        console.error('Installed AGY Design differs from the selected source in ' + sourceCheck.changed.join(', ') + '.');
        console.error('No plugin process was started and no files were changed.');
      }
      process.exitCode = 1;
      return;
    }
  }
  const doctor = runDoctorCheck(resolvedSource);
  if (!doctor?.ok) {
    throw new Error(`AGY Design doctor reported an unsupported environment: Node.js ${doctor?.node?.version ?? 'unknown'}`);
  }

  const mcp = await probeMcpServer(resolvedSource);

  const summary = {
    ok: true,
    mode: values.check ? 'check' : 'install',
    version: validation.version,
    target,
    resolvedSource,
    installMode,
    installAction,
    ...(sourceCheck ? {sourceCheck} : {}),
    doctor,
    mcp,
  };

  if (values.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(formatHumanSummary(summary));
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
