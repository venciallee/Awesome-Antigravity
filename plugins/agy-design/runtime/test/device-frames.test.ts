import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { mobileFrameSource } from '../scripts/mobile-frames.mjs';
import { deviceFrame } from '../../starters/src/device-frame.js';
import { ANDROID_PRESETS, IOS_PRESETS } from '../../starters/src/index.js';
import { upsertBoard } from '../src/storage/workspace.ts';
import { compileStandaloneBoardPreviewHtml } from '../src/export/board-preview.ts';

const plugin = resolve(import.meta.dirname, '../..');
const hub = resolve(plugin, '../mobile-use/runtime/src/hub/ui');

test('the offline frame module matches Mobile Use and contains no device controls', () => {
  const source = readFileSync(join(plugin, 'starters/src/mobile-use.generated.js'), 'utf8');
  if (existsSync(hub)) assert.equal(source, mobileFrameSource(hub));
  assert.doesNotMatch(source, /sendKey\(|activeDevice|latestDevices|addEventListener/);
  for (const [key, w, h] of [
    ['apple-watch-series-10-42mm', 187, 223], ['apple-watch-ultra', 205, 251],
    ['apple-watch-ultra-3', 211, 257], ['ipad-pro-11', 834, 1194],
    ['ipad-pro-11-m4', 834, 1210], ['ipad-mini', 744, 1133],
    ['iphone-duo', 466, 678], ['iphone-duo-unfolded', 922, 678],
    ['pixel-fold', 673, 841], ['pixel-tablet', 800, 1280], ['pixel-9', 412, 915],
    ['expanded', 840, 1180], ['medium', 700, 840], ['compact-floor', 360, 800],
  ] as const) {
    const preset = IOS_PRESETS[key] ?? ANDROID_PRESETS[key];
    assert.deepEqual([preset.width, preset.height], [w, h], key);
  }
  const rotated = deviceFrame('ios', 'ipad-pro-11-m4', 'landscape');
  assert.deepEqual([rotated.width, rotated.height, rotated.lens], [1210, 834, 'top']);
});

test('frame extents keep cases apart and preserve the logical display for edits', t => {
  const ws = mkdtempSync(join(tmpdir(), 'ag-cases-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const tablet = '<ag-ios-frame device="ipad-air-11"></ag-ios-frame>';
  const a = upsertBoard(ws, { id: 'left', html: tablet }).board;
  const b = upsertBoard(ws, { id: 'right', x: a.w + 80, html: tablet }).board;
  assert.equal(a.w, 820);
  assert.ok(b.x > a.w + a.frameInsets!.x + b.frameInsets!.x);
  const phone = upsertBoard(ws, { id: 'phone', html: '<ag-android-frame device="pixel-9"></ag-android-frame>' }).board;
  assert.deepEqual([phone.platform, phone.w, phone.h], ['android', 412, 915]);
  const watch = '<ag-ios-frame preset="iwatch"></ag-ios-frame>';
  const one = upsertBoard(ws, { id: 'watch', x: 0, y: 1600, html: watch }).board;
  const two = upsertBoard(ws, { id: 'watch2', x: 0, y: 1900, html: watch }).board;
  assert.ok(two.x > one.x + one.w);
  assert.equal(one.h, 248);
  const duo = '<ag-ios-frame device="iphone-duo"></ag-ios-frame>';
  upsertBoard(ws, { id: 'duo', html: duo });
  const wide = upsertBoard(ws, { id: 'duo', html: duo.replace('device=', 'posture="unfolded" device=') }).board;
  assert.deepEqual([wide.w, wide.h], [922, 678]);
  upsertBoard(ws, { id: 'custom', html: tablet, w: 960, h: 1400 });
  const custom = upsertBoard(ws, { id: 'custom', html: tablet }).board;
  assert.deepEqual([custom.w, custom.h], [960, 1400]);
  const mixed = upsertBoard(ws, { id: 'demo', platform: 'web', html: '<main>' + watch + '<ag-android-frame></ag-android-frame></main>' }).board;
  assert.equal(mixed.w, 1440);
  const { html } = compileStandaloneBoardPreviewHtml(ws, 'demo', { pluginRoot: plugin });
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]!);
  assert.match(html, /hw-strap/);
  assert.doesNotMatch(html, /\bimport\s+\{/);
  assert.equal((html.match(/const mobileFrameCss =/g) ?? []).length, 1);
  for (const source of scripts) new vm.Script(source).runInNewContext({});
});
