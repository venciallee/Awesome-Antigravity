import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { FocusedTextWriter, insertAnyText, type TextRoute, type WriteResult } from '../src/drivers/ios-text.ts';
import type { CommandRunner } from '../src/utils/exec.ts';

const id = 'SIM-1';
const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' });

function route(answers: WriteResult[], options: { dormant?: boolean; devicectl?: boolean; ios?: string } = {}) {
  const written: string[] = [];
  const copied: string[] = [];
  const keys: string[] = [];
  const run: CommandRunner = async (_command, args, runOptions) => {
    if (args.includes('getenv')) return ok(`${options.ios ?? '26.2'}\n`);
    if (args.includes('pasteboard') && options.devicectl === false) return { ...ok(), exitCode: 64 };
    copied.push(`${args[0]} ${runOptions?.input}`);
    return ok();
  };
  const value: TextRoute = {
    run,
    writer: { write: async (_device, text) => { written.push(text); return answers.shift() ?? 'none'; } },
    send: async ({ x, ms }) => { keys.push(`${ms}${x ? 'v' : '^'}`); return true; },
    enableAccessibility: async () => Boolean(options.dormant),
  };
  return { value, written, copied, keys };
}

test('Text goes straight into the focused field and leaves the pasteboard alone', async () => {
  const { value, written, copied, keys } = route(['field']);
  assert.equal(await insertAnyText(value, id, '你好 🎉'), true);
  assert.deepEqual([written, copied, keys], [['你好 🎉'], [], []]);
});

test('A field that keeps quiet gets a typed key so that its app notices the text', async () => {
  const { value, keys } = route(['silent']);
  assert.equal(await insertAnyText(value, id, '你好'), true);
  assert.deepEqual(keys, ['44v', '44^', '42v', '42^']);
});

test('An app with dormant accessibility gets a second try', async () => {
  const { value, written, copied } = route(['none', 'field'], { dormant: true });
  assert.equal(await insertAnyText(value, id, '你好'), true);
  assert.deepEqual([written.length, copied.length], [2, 0]);
});

test('Text that did not arrive is reported, never repeated or claimed as typed', async () => {
  const refusing = route(['none'], { ios: '27.3' });
  await assert.rejects(insertAnyText(refusing.value, id, '你好'), /No text field accepts/);
  const interrupted = route(['unknown', 'field'], { dormant: true });
  await assert.rejects(insertAnyText(interrupted.value, id, 'hello'), /interrupted/);
  assert.equal(interrupted.written.length, 1);
  for (const { copied, keys } of [refusing, interrupted]) assert.deepEqual([copied, keys], [[], []]);
});

test('Without a writable field, text is pasted, and plain ASCII is left to typing', async () => {
  const paste = ['227v', '25v', '25^', '227^'];
  const current = route(['none']);
  assert.equal(await insertAnyText(current.value, id, '你好'), true);
  assert.deepEqual([current.copied, current.keys], [['devicectl 你好'], paste]);

  const older = route(['none'], { devicectl: false });
  assert.equal(await insertAnyText(older.value, id, '你好'), true);
  assert.deepEqual([older.copied, older.keys], [['simctl 你好'], paste]);

  const ascii = route(['none']);
  assert.equal(await insertAnyText(ascii.value, id, 'hello'), false);
  assert.deepEqual([ascii.copied, ascii.keys], [[], []]);
});

test('The writer keeps one helper per device and replaces one that stopped', { skip: process.platform === 'win32' }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'text-writer-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const log = join(directory, 'log');
  let builds = 0;
  const run: CommandRunner = async (command, args) => {
    if (command === 'xcode-select') return ok('/Developer');
    if (!args.length) return ok();
    builds += 1;
    writeFileSync(args.at(-1)!, [
      '#!/bin/sh', `echo "start $1 $2" >> '${log}'`, 'while read -r line; do', `  text=$(echo "$line" | base64 -d); echo "$text" >> '${log}'`,
      '  test "$text" = crash && exit 1', '  test "$text" = torn && echo writing && exit 1', '  test "$text" = many && echo silent || { test "$text" = odd && echo surprise || echo field; }', 'done', '',
    ].join('\n'), { mode: 0o700 });
    return ok();
  };
  const writer = new FocusedTextWriter(run, directory);
  t.after(() => writer.dispose());
  assert.deepEqual(await Promise.all(['你好', 'many', 'odd'].map((text) => writer.write(id, text))), ['field', 'silent', 'none']);
  assert.equal(await writer.write(id, 'crash'), 'none');
  assert.equal(await writer.write(id, '再见'), 'field');
  assert.deepEqual(await Promise.all([writer.write(id, 'torn'), writer.write(id, 'next')]), ['unknown', 'none'], 'it may have been written');
  assert.equal(builds, 1);
  const start = 'start /Developer SIM-1';
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [start, '你好', 'many', 'odd', 'crash', start, '再见', 'torn']);
});

test('A Mac that cannot build the helper falls back', async () => {
  const writer = new FocusedTextWriter(async () => ({ ...ok(), exitCode: 1 }), join(tmpdir(), 'never-written'));
  assert.equal(await writer.write(id, '你好'), 'none');
});
