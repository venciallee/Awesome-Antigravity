import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const SETUP_SCRIPT = join(SCRIPT_DIR, 'setup.mjs');
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..', '..');
const PLUGIN_SOURCE = join(REPO_ROOT, 'plugins', 'agy-design');

function runSetup(args, options = {}) {
  const script = options.script ?? SETUP_SCRIPT;
  return spawnSync(process.execPath, [script, ...args], {
    cwd: options.cwd ?? REPO_ROOT,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, ...options.env },
  });
}

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('--help prints usage and exits 0', () => {
  const res = runSetup(['--help']);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Usage: node setup\.mjs/);
  assert.match(res.stdout, /--check/);
  assert.match(res.stdout, /--copy/);
});

test('local symlink install, idempotent re-run, and --check succeed with live MCP probe', () => {
  const temp = makeTempDir('agy-design-setup-link-');
  try {
    const pluginsDir = join(temp, 'plugins');
    const first = runSetup(['--plugins-dir', pluginsDir, '--json']);
    assert.equal(first.status, 0, first.stderr);
    const firstData = JSON.parse(first.stdout);
    assert.equal(firstData.ok, true);
    assert.equal(firstData.mode, 'install');
    assert.equal(firstData.installMode, 'symlink');
    assert.equal(firstData.installAction, 'linked');
    assert.equal(firstData.resolvedSource, realpathSync(PLUGIN_SOURCE));
    assert.equal(firstData.mcp.canvasResource, 'ui://agy-design/canvas.html');
    assert.equal(firstData.mcp.doctorOk, true);
    assert.ok(firstData.mcp.toolCount >= 20, `expected >= 20 MCP tools, got ${firstData.mcp.toolCount}`);

    const target = join(pluginsDir, 'agy-design');
    assert.equal(lstatSync(target).isSymbolicLink(), true);

    const second = runSetup(['--plugins-dir', pluginsDir, '--json']);
    assert.equal(second.status, 0, second.stderr);
    const secondData = JSON.parse(second.stdout);
    assert.equal(secondData.installAction, 'already-linked');

    const check = runSetup(['--check', '--plugins-dir', pluginsDir, '--json']);
    assert.equal(check.status, 0, check.stderr);
    const checkData = JSON.parse(check.stdout);
    assert.equal(checkData.ok, true);
    assert.equal(checkData.mode, 'check');
    assert.equal(checkData.mcp.doctorOk, true);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('--check fails clearly when missing or when symlink is broken', () => {
  const temp = makeTempDir('agy-design-setup-missing-');
  try {
    const pluginsDir = join(temp, 'plugins');
    mkdirSync(pluginsDir, { recursive: true });

    const missing = runSetup(['--check', '--plugins-dir', pluginsDir]);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /not installed/i);

    symlinkSync(join(temp, 'does-not-exist'), join(pluginsDir, 'agy-design'));
    const broken = runSetup(['--check', '--plugins-dir', pluginsDir]);
    assert.notEqual(broken.status, 0);
    assert.match(broken.stderr, /Broken symlink/i);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('refuses to overwrite conflicting directory without --force, and replaces with --force', () => {
  const temp = makeTempDir('agy-design-setup-conflict-');
  try {
    const pluginsDir = join(temp, 'plugins');
    const existingDir = join(pluginsDir, 'agy-design');
    mkdirSync(existingDir, { recursive: true });
    writeFileSync(join(existingDir, 'marker.txt'), 'keep me');

    const blocked = runSetup(['--plugins-dir', pluginsDir]);
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /--force/);
    assert.equal(readFileSync(join(existingDir, 'marker.txt'), 'utf8'), 'keep me');

    const forced = runSetup(['--plugins-dir', pluginsDir, '--force', '--json']);
    assert.equal(forced.status, 0, forced.stderr);
    const data = JSON.parse(forced.stdout);
    assert.equal(data.installAction, 'replaced-symlink');
    assert.equal(lstatSync(existingDir).isSymbolicLink(), true);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('--copy installs a standalone copy without symlinks', () => {
  const temp = makeTempDir('agy-design-setup-copy-');
  try {
    const pluginsDir = join(temp, 'plugins');
    const copied = runSetup(['--plugins-dir', pluginsDir, '--copy', '--json']);
    assert.equal(copied.status, 0, copied.stderr);
    const data = JSON.parse(copied.stdout);
    assert.equal(data.installMode, 'copy');
    assert.equal(data.installAction, 'copied');

    const target = join(pluginsDir, 'agy-design');
    assert.equal(lstatSync(target).isDirectory(), true);
    assert.equal(lstatSync(target).isSymbolicLink(), false);
    assert.equal(existsSync(join(target, 'runtime', 'dist', 'mcp-server.js')), true);

    const check = runSetup(['--check', '--plugins-dir', pluginsDir, '--json']);
    assert.equal(check.status, 0, check.stderr);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('standalone skill copy fetches plugins/agy-design from git repo and supports --update', () => {
  const temp = makeTempDir('agy-design-setup-standalone-');
  try {
    // 1. Copy setup.mjs into an isolated skill folder outside the repo.
    const standaloneScript = join(temp, 'standalone-skill', 'scripts', 'setup.mjs');
    mkdirSync(dirname(standaloneScript), { recursive: true });
    cpSync(SETUP_SCRIPT, standaloneScript);

    // 2. Create a local git repo fixture containing plugins/agy-design.
    const upstreamRepo = join(temp, 'upstream-repo');
    const upstreamPlugin = join(upstreamRepo, 'plugins', 'agy-design');
    mkdirSync(dirname(upstreamPlugin), { recursive: true });
    cpSync(PLUGIN_SOURCE, upstreamPlugin, { recursive: true });

    const gitEnv = {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    };
    const git = (...args) =>
      execFileSync('git', ['-C', upstreamRepo, ...args], { env: gitEnv, stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'initial');

    const pluginsDir = join(temp, 'home-config', 'plugins');
    const installDir = join(temp, 'home-config', 'awesome-antigravity', 'agy-design');

    const first = runSetup(
      ['--plugins-dir', pluginsDir, '--install-dir', installDir, '--repo', upstreamRepo, '--json'],
      { script: standaloneScript, cwd: temp, env: gitEnv },
    );
    assert.equal(first.status, 0, first.stderr);
    const firstData = JSON.parse(first.stdout);
    assert.equal(firstData.installAction, 'downloaded-managed-checkout, linked');
    assert.equal(firstData.resolvedSource, realpathSync(installDir));
    assert.equal(firstData.mcp.doctorOk, true);

    // Re-running without --update reuses the managed checkout.
    const second = runSetup(
      ['--plugins-dir', pluginsDir, '--install-dir', installDir, '--repo', upstreamRepo, '--json'],
      { script: standaloneScript, cwd: temp, env: gitEnv },
    );
    assert.equal(second.status, 0, second.stderr);
    assert.equal(JSON.parse(second.stdout).installAction, 'reused-managed-checkout, already-linked');

    // Commit a marker file upstream and verify --update refreshes the managed checkout.
    writeFileSync(join(upstreamPlugin, 'UPDATE_MARKER.txt'), 'v2');
    git('add', 'plugins/agy-design/UPDATE_MARKER.txt');
    git('commit', '-q', '-m', 'add marker');

    const updated = runSetup(
      ['--plugins-dir', pluginsDir, '--install-dir', installDir, '--repo', upstreamRepo, '--update', '--json'],
      { script: standaloneScript, cwd: temp, env: gitEnv },
    );
    assert.equal(updated.status, 0, updated.stderr);
    assert.equal(JSON.parse(updated.stdout).installAction, 'updated-managed-checkout, already-linked');
    assert.equal(readFileSync(join(installDir, 'UPDATE_MARKER.txt'), 'utf8'), 'v2');
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('--check --source detects same-version drift before starting the installed server', () => {
  const temp = makeTempDir('design-compare-');
  try {
    const target = join(temp,'agy-design');
    cpSync(PLUGIN_SOURCE,target,{recursive:true});
    const args = ['--check','--plugins-dir',temp,'--source',REPO_ROOT,'--json'];
    const match = runSetup(args);
    assert.equal(match.status,0,match.stderr);
    const result=JSON.parse(match.stdout);
    assert.equal(result.sourceCheck.matches,true);
    assert.match(result.sourceCheck.fingerprint,/^[0-9a-f]{64}$/);
    assert.equal(result.mcp.doctorOk,true);

    const entry=join(target,'runtime/dist/mcp-server.js');
    writeFileSync(entry,'throw Error("must never run a mismatched server")');
    writeFileSync(join(target,'runtime/vendor/three/stage.min.js'),'throw Error("stale viewer")');
    writeFileSync(join(target,'skills/design/SKILL.md'),'private draft data');
    const wrong=runSetup(args);
    assert.equal(wrong.status,1);
    const data=JSON.parse(wrong.stdout);
    assert.equal(data.ok,false);
    assert.equal(data.sourceCheck.matches,false);
    assert.deepEqual(data.sourceCheck.changed.sort(),['runtime/dist','runtime/vendor','skills']);
    assert.doesNotMatch(wrong.stdout+wrong.stderr,/private draft data|must never run/);
    assert.equal(readFileSync(join(target,'skills/design/SKILL.md'),'utf8'),'private draft data');
    if (process.platform !== 'win32') {
      symlinkSync(join(PLUGIN_SOURCE,'assets'),join(target,'skills','linked-source'),'dir');
      const linked=runSetup(args);
      assert.notEqual(linked.status,0);
      assert.match(linked.stderr,/Unexpected link/);
    }
  } finally {
    rmSync(temp,{recursive:true,force:true});
  }
});
