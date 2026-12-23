import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { buildNativeHelper, RetryingBuild } from '../src/drivers/native-build.ts';
import { SimVideo } from '../src/drivers/simvideo.ts';
import type { CommandRunner } from '../src/utils/exec.ts';

const result = (exitCode = 0, stdout = '') => ({ exitCode, stdout, stderr: '' });

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'native-build-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'helper.m');
  const header = join(root, 'shared.h');
  writeFileSync(source, 'int main(void) { return 0; }');
  writeFileSync(header, '// one');
  const directory = join(root, 'cache');
  return { source, header, directory, spec: { source, headers: [header], directory, name: 'helper', frameworks: ['Foundation'] } };
}

const compiler = (builds: string[][]): CommandRunner => async (_cmd, args) => {
  builds.push([...args]);
  if (!args.length) return result(1);
  writeFileSync(args.at(-1)!, '#!/bin/sh\necho hello\n');
  return result();
};

test('A helper is built once, and again after its source or header changes', async (t) => {
  const { source, header, directory, spec } = setup(t);
  const builds: string[][] = [];
  const run = compiler(builds);
  const first = await buildNativeHelper(run, spec);
  assert.equal(await buildNativeHelper(run, spec), first);
  assert.deepEqual(builds.slice(1), [[]], 'started once right away, so that macOS has scanned it');
  assert.ok(builds[0]!.join(' ').includes('-framework Foundation'));

  writeFileSync(header, '// two');
  const second = await buildNativeHelper(run, spec);
  writeFileSync(source, 'int main(void) { return 1; }');
  const third = await buildNativeHelper(run, spec);
  assert.equal(new Set([first, second, third]).size, 3);
  assert.equal(readdirSync(directory).length, 3, 'no partial files stay behind');
});

test('A failed build leaves nothing to run', async (t) => {
  const { directory, spec } = setup(t);
  const run: CommandRunner = async (_cmd, args) => {
    writeFileSync(args.at(-1)!, 'half a binary');
    return result(1);
  };
  assert.equal(await buildNativeHelper(run, spec), null);
  assert.deepEqual(readdirSync(directory), []);
});

test('A build that failed once is tried again later, a good one is kept', async () => {
  const outcomes = [null, 'ready', 'never'];
  let attempts = 0;
  const build = new RetryingBuild(async () => outcomes[attempts++] ?? null, 20);
  assert.deepEqual([await build.get(), await build.get(), attempts], [null, null, 1]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual([await build.get(), await build.get(), attempts], ['ready', 'ready', 2]);
  const broken = new RetryingBuild<string>(async () => { throw new Error('timed out'); });
  assert.equal(await broken.get(), null);
});

test('Video explains why it is unavailable', async (t) => {
  const { directory } = setup(t);
  const without = new SimVideo(async () => result(1), { cacheDir: directory });
  assert.equal(await without.start('SIM-1'), null);
  assert.equal(without.reason, 'Xcode is not selected');
  const broken = new SimVideo(async (cmd) => (cmd === 'xcode-select' ? result(0, '/Developer') : result(1)), { cacheDir: directory });
  assert.equal(await broken.start('SIM-1'), null);
  assert.equal(broken.reason, 'Video helper build failed');
});

test('Video starts one helper process per call from one build', { skip: process.platform === 'win32' }, async (t) => {
  const { directory } = setup(t);
  const builds: string[][] = [];
  const build = compiler(builds);
  const video = new SimVideo(async (cmd, args) => (cmd === 'xcode-select' ? result(0, '/Developer\n') : build(cmd, args)), { cacheDir: directory });
  const outputs = await Promise.all(['SIM-1', 'SIM-2'].map(async (id) => {
    const helper = await video.start(id);
    assert.deepEqual(helper!.spawnargs.slice(1), ['/Developer', id]);
    const [chunk] = await helper!.stdout.take(1).toArray() as Buffer[];
    return chunk!.toString();
  }));
  assert.deepEqual(outputs, ['hello\n', 'hello\n']);
  assert.equal(builds.filter((args) => args.includes('clang')).length, 1);
  assert.equal(video.reason, null);
});
