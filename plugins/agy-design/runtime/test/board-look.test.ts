import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { checkLookRequest, frameGrid, lookAtBoard } from '../src/eval/board-look.ts';
import type { LookRequest } from '../src/eval/board-look.ts';
import { storeRender } from '../src/eval/board-render.ts';
import { base64Length, MAX_LONG_EDGE_PX, shareOfBudget } from '../src/eval/image-budget.ts';
import { findChromiumBinary, RawCdpClient } from '../src/export/cdp.ts';
import { renderStem } from '../src/storage/render-files.ts';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';

const pluginRoot = resolve(import.meta.dirname, '../..');
const skip = !findChromiumBinary();
const dirs: string[] = [];
const workspace = () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-look-'));
  dirs.push(dir);
  return dir;
};
after(() => dirs.forEach(dir => rmSync(dir, { recursive: true, force: true })));

// Suppress browser hover/focus/active paint so no-op button clicks change zero pixels.
const flatButtonCss =
  'button { background: #ddd; color: #111; border: 1px solid #333; outline: none; appearance: none; user-select: none; }' +
  'button:hover, button:focus, button:focus-visible, button:active { background: #ddd; color: #111; border: 1px solid #333; outline: none; }';

/** Width and height from the JPEG frame header. */
function jpegSize(bytes: Buffer): { width: number; height: number } {
  for (let at = 2; at < bytes.length; at += 2 + bytes.readUInt16BE(at + 2)) {
    const marker = bytes[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xc2) {
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
  }
  throw new Error('No JPEG frame header');
}

function assertInvalidRequest(input: unknown, note: string): void {
  assert.throws(
    () => checkLookRequest(input as LookRequest),
    (err: unknown) => err instanceof Error && err.message.trim().length > 0,
    note,
  );
}

function assertRoundedChange(changed: number | null, label: string): number {
  assert.equal(typeof changed, 'number', `${label} changed must be a number`);
  const value = changed as number;
  assert.ok(value >= 0 && value <= 1, `${label} changed out of range: ${value}`);
  assert.equal(Number(value.toFixed(4)), value, `${label} changed must be rounded to 4 decimals: ${value}`);
  return value;
}

test('checkLookRequest fills in default times and waitMs', () => {
  assert.deepEqual(checkLookRequest({}), { at: [0, 1, 2, 4], steps: [] });
  assert.deepEqual(checkLookRequest({ at: [0, 0.5] }), { at: [0, 0.5], steps: [] });
  assert.deepEqual(checkLookRequest({ steps: [{ click: 'save' }] }), {
    at: [0, 1, 2, 4],
    steps: [{ click: 'save', waitMs: 400 }],
  });
  assert.deepEqual(checkLookRequest({ steps: [{ drag: { ueId: 'dial', dx: 12, dy: -4 } }] }), {
    at: [0, 1, 2, 4],
    steps: [{ drag: { ueId: 'dial', dx: 12, dy: -4 }, waitMs: 400 }],
  });
});

test('checkLookRequest accepts every limit at its edge', () => {
  const maxId = 'a'.repeat(256);
  assert.deepEqual(checkLookRequest({ at: [0] }), { at: [0], steps: [] });
  assert.deepEqual(checkLookRequest({ at: [10] }), { at: [10], steps: [] });
  assert.deepEqual(checkLookRequest({ at: [0, 0.5, 1, 2.5, 5, 10], steps: [] }), {
    at: [0, 0.5, 1, 2.5, 5, 10],
    steps: [],
  });

  const sixSteps = [
    { click: 'x', waitMs: 0 },
    { click: maxId, waitMs: 5000 },
    { drag: { ueId: maxId, dx: -4000, dy: 0 }, waitMs: 0 },
    { drag: { ueId: 'd', dx: 4000, dy: 0 }, waitMs: 1 },
    { drag: { ueId: 'd', dx: 0, dy: -4000 }, waitMs: 400 },
    { drag: { ueId: 'd', dx: 0.5, dy: 4000 }, waitMs: 5000 },
  ];
  assert.deepEqual(checkLookRequest({ at: [0, 10], steps: sixSteps }), {
    at: [0, 10],
    steps: sixSteps,
  });
});

test('checkLookRequest rejects values one past each limit', () => {
  const overId = 'a'.repeat(257);
  const sevenSteps = Array.from({ length: 7 }, (_, i) => ({ click: `b${i}` }));
  const bad: [unknown, string][] = [
    [{ at: [] }, 'empty at'],
    [{ at: [0, 1, 2, 3, 4, 5, 6] }, '7 times in at'],
    [{ at: [-0.001] }, 'at below 0'],
    [{ at: [10.001] }, 'at above 10'],
    [{ at: [Number.NaN] }, 'at NaN'],
    [{ at: [Number.POSITIVE_INFINITY] }, 'at Infinity'],
    [{ at: [Number.NEGATIVE_INFINITY] }, 'at -Infinity'],
    [{ at: [1, 1] }, 'equal consecutive times'],
    [{ at: [0, 2, 2] }, 'equal later times'],
    [{ at: [2, 1] }, 'decreasing times'],
    [{ at: [0, 3, 2] }, 'non-monotonic times'],
    [{ at: ['0'] }, 'string inside at'],
    [{ at: [null] }, 'null inside at'],
    [{ at: [true] }, 'boolean inside at'],
    [{ at: '0' }, 'non-array at'],
    [{ at: null }, 'null at'],
    [{ steps: sevenSteps }, '7 steps'],
    [{ steps: 'click' }, 'non-array steps'],
    [{ steps: null }, 'null steps'],
    [{ steps: [{ click: '' }] }, 'empty click id'],
    [{ steps: [{ click: overId }] }, '257-char click id'],
    [{ steps: [{ click: 42 }] }, 'numeric click id'],
    [{ steps: [{ click: null }] }, 'null click id'],
    [{ steps: [{ drag: { ueId: '', dx: 1, dy: 0 } }] }, 'empty drag id'],
    [{ steps: [{ drag: { ueId: overId, dx: 1, dy: 0 } }] }, '257-char drag id'],
    [{ steps: [{ drag: { ueId: 1, dx: 1, dy: 0 } }] }, 'numeric drag id'],
    [{ steps: [{ drag: { ueId: null, dx: 1, dy: 0 } }] }, 'null drag id'],
    [{ steps: [{ drag: { ueId: 'd', dx: 0, dy: 0 } }] }, 'zero drag vector'],
    [{ steps: [{ drag: { ueId: 'd', dx: -4000.1, dy: 0 } }] }, 'dx just below -4000'],
    [{ steps: [{ drag: { ueId: 'd', dx: 4000.1, dy: 0 } }] }, 'dx just above 4000'],
    [{ steps: [{ drag: { ueId: 'd', dx: 0, dy: -4000.1 } }] }, 'dy just below -4000'],
    [{ steps: [{ drag: { ueId: 'd', dx: 0, dy: 4000.1 } }] }, 'dy just above 4000'],
    [{ steps: [{ drag: { ueId: 'd', dx: Number.NaN, dy: 1 } }] }, 'dx NaN'],
    [{ steps: [{ drag: { ueId: 'd', dx: Number.NEGATIVE_INFINITY, dy: 1 } }] }, 'dx -Infinity'],
    [{ steps: [{ drag: { ueId: 'd', dx: 1, dy: Number.POSITIVE_INFINITY } }] }, 'dy Infinity'],
    [{ steps: [{ drag: { ueId: 'd', dx: '10', dy: 0 } }] }, 'string dx'],
    [{ steps: [{ drag: { ueId: 'd', dx: 10 } }] }, 'missing dy'],
    [{ steps: [{ drag: { ueId: 'd', dy: 10 } }] }, 'missing dx'],
    [{ steps: [{ click: 'a', waitMs: -1 }] }, 'negative waitMs'],
    [{ steps: [{ click: 'a', waitMs: 5001 }] }, 'waitMs above 5000'],
    [{ steps: [{ click: 'a', waitMs: 1.5 }] }, 'fractional waitMs'],
    [{ steps: [{ click: 'a', waitMs: Number.NaN }] }, 'NaN waitMs'],
    [{ steps: [{ click: 'a', waitMs: Number.POSITIVE_INFINITY }] }, 'Infinity waitMs'],
    [{ steps: [{ click: 'a', waitMs: Number.NEGATIVE_INFINITY }] }, '-Infinity waitMs'],
    [{ steps: [{ click: 'a', waitMs: '400' }] }, 'string waitMs'],
    [{ steps: [{ click: 'a', waitMs: null }] }, 'null waitMs'],
  ];
  for (const [input, note] of bad) assertInvalidRequest(input, note);
});

test('checkLookRequest rejects non-objects, unknown keys, and missing or combined actions', () => {
  const nonObjects: unknown[] = [null, 'look', [], 123, true];
  for (const value of nonObjects) {
    assertInvalidRequest(value, `request=${JSON.stringify(value)}`);
    assertInvalidRequest({ steps: [value] }, `step=${JSON.stringify(value)}`);
    assertInvalidRequest({ steps: [{ drag: value }] }, `drag=${JSON.stringify(value)}`);
  }

  const bad: [unknown, string][] = [
    [{ extra: 1 }, 'unknown key on request'],
    [{ at: [0], extra: true }, 'unknown key alongside at'],
    [{ steps: [{ click: 'a', extra: 1 }] }, 'unknown key on click step'],
    [{ steps: [{ drag: { ueId: 'a', dx: 1, dy: 0 }, extra: 1 }] }, 'unknown key on drag step'],
    [{ steps: [{ drag: { ueId: 'a', dx: 1, dy: 0, extra: 1 } }] }, 'unknown key on drag'],
    [{ steps: [{}] }, 'step with neither click nor drag'],
    [{ steps: [{ waitMs: 100 }] }, 'step with only waitMs'],
    [{ steps: [{ click: 'a', drag: { ueId: 'b', dx: 10, dy: 0 } }] }, 'step with both click and drag'],
  ];
  for (const [input, note] of bad) assertInvalidRequest(input, note);
});

test('frameGrid fits all frames within the long-edge limit and chooses a near-optimal grid', () => {
  const shapes = [
    { w: 390, h: 844 },
    { w: 1440, h: 900 },
    { w: 208, h: 248 },
    { w: 1440, h: 5000 },
  ];
  const counts = [1, 2, 3, 4, 5, 6, 8, 9, 12];
  // Scale upper bound ignoring strip gaps and labels.
  const bareScale = (columns: number, count: number, board: { w: number; h: number }) => {
    const rows = Math.ceil(count / columns);
    return Math.min(1, MAX_LONG_EDGE_PX / (columns * board.w), MAX_LONG_EDGE_PX / (rows * board.h));
  };

  for (const board of shapes) {
    for (const count of counts) {
      const grid = frameGrid(count, board);
      const tag = `${count}x(${board.w}x${board.h}) -> ${JSON.stringify(grid)}`;
      assert.ok(Number.isInteger(grid.columns) && grid.columns >= 1 && grid.columns <= count, tag);
      assert.ok(Number.isInteger(grid.rows) && grid.rows === Math.ceil(count / grid.columns), tag);
      assert.ok(grid.columns * grid.rows >= count, tag);
      assert.ok(Number.isFinite(grid.scale) && grid.scale > 0 && grid.scale <= 1, tag);
      assert.ok(grid.columns * board.w * grid.scale <= MAX_LONG_EDGE_PX + 1e-6, tag);
      assert.ok(grid.rows * board.h * grid.scale <= MAX_LONG_EDGE_PX + 1e-6, tag);

      const bestBare = Math.max(...Array.from({ length: count }, (_, i) => bareScale(i + 1, count, board)));
      const chosenBare = bareScale(grid.columns, count, board);
      // Allow a small margin for label height and gaps breaking near-ties between column counts.
      assert.ok(chosenBare >= bestBare * 0.92, `suboptimal columns: ${tag} (bestBare=${bestBare})`);
      assert.ok(grid.scale >= bestBare * 0.80, `scale too small: ${tag} (bestBare=${bestBare})`);
      if (board.w === 208 && board.h === 248) assert.equal(grid.scale, 1, tag);
    }
  }
});

test('a board with an endless CSS animation reports motion', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'css-loop',
    platform: 'web',
    w: 200,
    h: 200,
    html: '<div class="stage"><div class="bar"></div></div>',
    css: `
      .stage { width: 200px; height: 200px; background: #000; overflow: hidden; }
      .bar { width: 80px; height: 200px; background: #fff; animation: slide 1.2s linear infinite; }
      @keyframes slide { from { transform: translateX(0); } to { transform: translateX(120px); } }
    `,
  });

  const look = await lookAtBoard(root, 'css-loop', { at: [0, 0.35] }, { pluginRoot });
  assert.equal(look.still, false);
  assert.equal(look.timed, 2);
  assert.equal(look.frames.length, 2);
  assert.deepEqual(look.frames[0], { label: '0 s', changed: null });
  assert.equal(look.frames[1]!.label, '0.35 s');
  assert.ok(assertRoundedChange(look.frames[1]!.changed, '0.35 s') > 0);
});

test('a board with a requestAnimationFrame canvas reports motion', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'raf-canvas',
    platform: 'web',
    w: 200,
    h: 200,
    html: '<canvas width="200" height="200" style="display:block"></canvas>',
    logicJs: `
      const ctx = boardRoot.querySelector('canvas').getContext('2d');
      const draw = (now) => {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, 200, 200);
        ctx.fillStyle = '#fff';
        ctx.fillRect(((now / 1500) % 1) * 140, 0, 60, 200);
        requestAnimationFrame(draw);
      };
      requestAnimationFrame(draw);
    `,
  });

  const look = await lookAtBoard(root, 'raf-canvas', { at: [0, 0.35] }, { pluginRoot });
  assert.equal(look.still, false);
  assert.equal(look.frames.length, 2);
  assert.deepEqual(look.frames[0], { label: '0 s', changed: null });
  assert.equal(look.frames[1]!.label, '0.35 s');
  assert.ok(assertRoundedChange(look.frames[1]!.changed, '0.35 s') > 0);
});

test('a still board reports zero change, and a single time is never marked still', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'static',
    platform: 'web',
    w: 200,
    h: 200,
    html: '<div style="width:200px;height:200px;background:#246"></div>',
  });

  const multi = await lookAtBoard(root, 'static', { at: [0, 0.2, 0.4] }, { pluginRoot });
  assert.equal(multi.still, true);
  assert.equal(multi.timed, 3);
  assert.deepEqual(multi.frames, [
    { label: '0 s', changed: null },
    { label: '0.2 s', changed: 0 },
    { label: '0.4 s', changed: 0 },
  ]);

  const single = await lookAtBoard(root, 'static', { at: [0] }, { pluginRoot });
  assert.equal(single.still, false);
  assert.equal(single.timed, 1);
  assert.deepEqual(single.frames, [{ label: '0 s', changed: null }]);
});

test('changed matches the fraction of pixels that moved', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'square-jump',
    platform: 'web',
    w: 400,
    h: 300,
    html: `<div style="position:relative;width:400px;height:300px;background:#000;overflow:hidden">
      <div data-ue-id="box" style="position:absolute;left:0;top:0;width:100px;height:100px;background:#fff"></div>
      <button type="button" data-ue-id="jump"></button>
    </div>`,
    css: `
      html, body { background: #000; }
      [data-ue-id="jump"] {
        position: absolute; left: 320px; top: 220px; width: 40px; height: 40px;
        background: #000; border: 0; padding: 0; outline: none; appearance: none;
      }
      [data-ue-id="jump"]:hover, [data-ue-id="jump"]:focus, [data-ue-id="jump"]:active {
        background: #000; border: 0; outline: none;
      }
    `,
    logicJs: `
      boardRoot.querySelector('[data-ue-id="jump"]').addEventListener('click', () => {
        const box = boardRoot.querySelector('[data-ue-id="box"]');
        box.style.left = '200px';
        box.style.top = '100px';
      });
    `,
  });

  const look = await lookAtBoard(root, 'square-jump', {
    at: [0],
    steps: [{ click: 'jump', waitMs: 100 }],
  }, { pluginRoot });
  assert.equal(look.timed, 1);
  assert.equal(look.frames[1]!.label, 'click jump');
  const changed = assertRoundedChange(look.frames[1]!.changed, 'click jump');
  assert.ok(Math.abs(changed - 0.1667) <= 0.005, `expected ~0.1667, got ${changed}`);
});

test('an entrance animation is not finished early', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'entrance',
    platform: 'web',
    w: 200,
    h: 200,
    html: '<div style="width:200px;height:200px;background:#c00;animation:enter 1.5s linear both"></div>',
    css: 'html, body { background: #fff; } @keyframes enter { from { opacity: 0; } to { opacity: 1; } }',
  });

  const look = await lookAtBoard(root, 'entrance', { at: [0, 2] }, { pluginRoot });
  assert.equal(look.still, false);
  assert.equal(look.frames[0]!.label, '0 s');
  assert.equal(look.frames[1]!.label, '2 s');
  assert.ok(assertRoundedChange(look.frames[1]!.changed, '2 s') > 0.5);
});

test('a click that changes the board reports a click frame with motion', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'click-effect',
    platform: 'web',
    w: 240,
    h: 200,
    html: `<div data-ue-id="panel" style="width:240px;height:200px;background:#fff;padding:12px;box-sizing:border-box">
      <button type="button" data-ue-id="save" style="width:80px;height:40px">Save</button>
    </div>`,
    css: flatButtonCss,
    logicJs: `
      boardRoot.querySelector('[data-ue-id="save"]').addEventListener('click', () => {
        boardRoot.querySelector('[data-ue-id="panel"]').style.background = '#c00';
      });
    `,
  });

  const look = await lookAtBoard(root, 'click-effect', {
    at: [0, 0.2],
    steps: [{ click: 'save', waitMs: 100 }],
  }, { pluginRoot });
  // `still` reflects only the `at` frames, not later interactive steps.
  assert.equal(look.still, true);
  assert.equal(look.timed, 2);
  assert.equal(look.frames[2]!.label, 'click save');
  assert.ok(assertRoundedChange(look.frames[2]!.changed, 'click save') > 0.5);
});

test('a click without an effect on a still board reports zero change', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'click-noop',
    platform: 'web',
    w: 240,
    h: 200,
    html: `<div style="width:240px;height:200px;background:#fff;padding:12px;box-sizing:border-box">
      <button type="button" data-ue-id="noop" style="width:80px;height:40px">Stay</button>
    </div>`,
    css: flatButtonCss,
  });

  const look = await lookAtBoard(root, 'click-noop', {
    at: [0, 0.2],
    steps: [{ click: 'noop', waitMs: 100 }],
  }, { pluginRoot });
  assert.equal(look.still, true);
  assert.deepEqual(look.frames[2], { label: 'click noop', changed: 0 });
});

test('steps share one page so a second click sees state from the first', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'shared-page',
    platform: 'web',
    w: 240,
    h: 200,
    html: `<div data-ue-id="panel" style="width:240px;height:200px;background:#fff;padding:12px;box-sizing:border-box">
      <button type="button" data-ue-id="arm" style="width:80px;height:40px">Arm</button>
      <button type="button" data-ue-id="fire" style="width:80px;height:40px">Fire</button>
    </div>`,
    css: flatButtonCss,
    logicJs: `
      let armed = false;
      boardRoot.querySelector('[data-ue-id="arm"]').addEventListener('click', () => { armed = true; });
      boardRoot.querySelector('[data-ue-id="fire"]').addEventListener('click', () => {
        if (armed) boardRoot.querySelector('[data-ue-id="panel"]').style.background = '#0a0';
      });
    `,
  });

  const look = await lookAtBoard(root, 'shared-page', {
    at: [0],
    steps: [{ click: 'arm', waitMs: 50 }, { click: 'fire', waitMs: 100 }],
  }, { pluginRoot });
  assert.deepEqual(look.frames[1], { label: 'click arm', changed: 0 });
  assert.equal(look.frames[2]!.label, 'click fire');
  assert.ok(assertRoundedChange(look.frames[2]!.changed, 'click fire') > 0.5);
});

test('a drag drives pointerdown, pointermove and pointerup to the destination', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'drag-control',
    platform: 'web',
    w: 300,
    h: 200,
    html: `<div data-ue-id="bg" style="position:relative;width:300px;height:200px;background:#111;overflow:hidden">
      <div data-ue-id="dial" style="position:absolute;left:20px;top:40px;width:40px;height:40px;background:#fff;user-select:none"></div>
    </div>`,
    logicJs: `
      const bg = boardRoot.querySelector('[data-ue-id="bg"]');
      const dial = boardRoot.querySelector('[data-ue-id="dial"]');
      let start = null;
      let moves = 0;
      dial.addEventListener('pointerdown', (e) => {
        start = { x: e.clientX, y: e.clientY };
        moves = 0;
      });
      window.addEventListener('pointermove', (e) => {
        if (!start) return;
        const batch = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents().length : 0;
        moves += Math.max(1, batch);
      });
      window.addEventListener('pointerup', (e) => {
        if (!start) return;
        const dx = e.clientX - start.x;
        const dy = e.clientY - start.y;
        const ok = moves >= 4 &&
          Math.abs(start.x - 40) <= 4 && Math.abs(start.y - 60) <= 4 &&
          Math.abs(dx - 120) <= 4 && Math.abs(dy - 60) <= 4;
        start = null;
        if (ok) {
          dial.style.left = (20 + dx) + 'px';
          dial.style.top = (40 + dy) + 'px';
          bg.style.background = '#0c0';
        }
      });
    `,
  });

  const look = await lookAtBoard(root, 'drag-control', {
    at: [0],
    steps: [{ drag: { ueId: 'dial', dx: 120, dy: 60 }, waitMs: 100 }],
  }, { pluginRoot });
  assert.equal(look.frames[1]!.label, 'drag dial');
  assert.ok(assertRoundedChange(look.frames[1]!.changed, 'drag dial') > 0.8);
});

test('movement that finished before a click is not counted as the click effect', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'timer-before-click',
    platform: 'web',
    w: 240,
    h: 200,
    html: `<div data-ue-id="panel" style="width:240px;height:200px;background:#fff;padding:12px;box-sizing:border-box">
      <button type="button" data-ue-id="hold" style="width:80px;height:40px">Hold</button>
      <button type="button" data-ue-id="noop" style="width:80px;height:40px">Stay</button>
    </div>`,
    css: flatButtonCss,
    logicJs: `
      let switched = false;
      const panel = boardRoot.querySelector('[data-ue-id="panel"]');
      document.fonts.ready.then(() => {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          setTimeout(() => {
            switched = true;
            panel.style.background = '#c00';
          }, 500);
        }));
      });
      // Guard against vacuous pass: if the second click ever arrived before the timer, paint visibly.
      boardRoot.querySelector('[data-ue-id="noop"]').addEventListener('click', () => {
        if (!switched) panel.style.background = '#00c';
      });
    `,
  });

  // Step 1 waits 1000 ms so step 2 deterministically clicks after the 0.5 s timer finishes.
  const look = await lookAtBoard(root, 'timer-before-click', {
    at: [0],
    steps: [{ click: 'hold', waitMs: 1000 }, { click: 'noop', waitMs: 100 }],
  }, { pluginRoot });
  assert.deepEqual(look.frames[2], { label: 'click noop', changed: 0 });
});

test('missing, duplicate, disabled, hidden and covered targets fail with the id and store no strip', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'bad-targets',
    platform: 'web',
    w: 300,
    h: 200,
    html: `<div style="position:relative;width:300px;height:200px;background:#fff">
      <button type="button" data-ue-id="dup-btn" style="position:absolute;left:10px;top:10px;width:60px;height:36px">A</button>
      <button type="button" data-ue-id="dup-btn" style="position:absolute;left:80px;top:10px;width:60px;height:36px">B</button>
      <button type="button" data-ue-id="off-btn" disabled style="position:absolute;left:10px;top:60px;width:80px;height:36px">Off</button>
      <button type="button" data-ue-id="hid-btn" hidden style="width:80px;height:36px">Hidden</button>
      <button type="button" data-ue-id="under-btn" style="position:absolute;left:120px;top:60px;width:100px;height:48px">Under</button>
      <div data-ue-id="shield" style="position:absolute;left:110px;top:50px;width:120px;height:68px;background:#222;z-index:10"></div>
    </div>`,
  });

  const stripPath = join(root, '.design/.cache/renders/bad-targets.look.jpg');
  const cases: [LookRequest['steps'], string][] = [
    [[{ click: 'missing-btn', waitMs: 50 }], 'missing-btn'],
    [[{ drag: { ueId: 'missing-drag', dx: 20, dy: 0 }, waitMs: 50 }], 'missing-drag'],
    [[{ click: 'dup-btn', waitMs: 50 }], 'dup-btn'],
    [[{ click: 'off-btn', waitMs: 50 }], 'off-btn'],
    [[{ click: 'hid-btn', waitMs: 50 }], 'hid-btn'],
    [[{ click: 'under-btn', waitMs: 50 }], 'under-btn'],
    [[{ drag: { ueId: 'under-btn', dx: 20, dy: 0 }, waitMs: 50 }], 'under-btn'],
  ];

  for (const [steps, id] of cases) {
    await assert.rejects(
      lookAtBoard(root, 'bad-targets', { at: [0], steps }, { pluginRoot }),
      (err: unknown) => err instanceof Error && err.message.includes(id),
      `expected error naming ${id}`,
    );
    assert.ok(!existsSync(stripPath), `strip must not be stored after failure on ${id}`);
  }
});

test('the strip is stored as a budget-fitting JPEG within the long-edge limit without touching the save render', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'v1.2',
    platform: 'ios',
    w: 390,
    h: 844,
    html: '<div style="width:390px;height:844px;background:#246"></div>',
  });
  upsertBoard(root, {
    id: 'wide',
    platform: 'web',
    w: 1440,
    h: 900,
    html: '<div style="width:1440px;height:900px;background:linear-gradient(135deg,#123,#c63)"></div>',
  });

  storeRender(root, 'v1.2', Buffer.from('older-save'));
  storeRender(root, 'v1.2', Buffer.from('latest-save'));

  const stem = renderStem('v1.2');
  const look = await lookAtBoard(root, 'v1.2', { at: [0, 0.2] }, { pluginRoot });
  assert.equal(look.path, `.design/.cache/renders/${stem}.look.jpg`);
  assert.ok(!look.path.includes('\\'));
  assert.ok(Buffer.isBuffer(look.jpeg));
  assert.deepEqual(readFileSync(join(root, look.path)), look.jpeg);
  assert.deepEqual([...look.jpeg.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  const size = jpegSize(look.jpeg);
  assert.ok(size.width > 0 && size.width <= MAX_LONG_EDGE_PX, JSON.stringify(size));
  assert.ok(size.height > 0 && size.height <= MAX_LONG_EDGE_PX, JSON.stringify(size));
  assert.ok(base64Length(look.jpeg.length) <= shareOfBudget(1));

  // Save renders are untouched, and repeat looks keep no .prev copy.
  assert.equal(readFileSync(join(root, `.design/.cache/renders/${stem}.jpg`), 'utf8'), 'latest-save');
  assert.equal(readFileSync(join(root, `.design/.cache/renders/${stem}.prev.jpg`), 'utf8'), 'older-save');
  await lookAtBoard(root, 'v1.2', { at: [0] }, { pluginRoot });
  assert.ok(!existsSync(join(root, `.design/.cache/renders/${stem}.look.prev.jpg`)));

  // A large multi-frame board scales down so both sides stay within MAX_LONG_EDGE_PX.
  const wide = await lookAtBoard(root, 'wide', { at: [0, 0.1, 0.2, 0.3] }, { pluginRoot });
  assert.deepEqual([...wide.jpeg.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  const wideSize = jpegSize(wide.jpeg);
  assert.ok(wideSize.width > 0 && wideSize.width <= MAX_LONG_EDGE_PX, JSON.stringify(wideSize));
  assert.ok(wideSize.height > 0 && wideSize.height <= MAX_LONG_EDGE_PX, JSON.stringify(wideSize));
  assert.ok(base64Length(wide.jpeg.length) <= shareOfBudget(1));
});

test('looking at a board makes no network requests and does not navigate away', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(req.url ?? '');
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' }).end('ok');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;

  try {
    upsertBoard(root, {
      id: 'offline',
      platform: 'web',
      w: 320,
      h: 240,
      html: `<div data-ue-id="panel" style="width:320px;height:240px;background:#fff;padding:12px;box-sizing:border-box">
        <img src="${url}/img.png" alt="" style="width:40px;height:40px">
        <a data-ue-id="ext" href="${url}/page" style="display:inline-block;padding:8px 12px">External</a>
        <form action="${url}/submit" style="display:inline-block">
          <button type="submit" data-ue-id="send" style="padding:8px 12px">Send</button>
        </form>
        <button type="button" data-ue-id="popup" style="padding:8px 12px">Popup</button>
        <button type="button" data-ue-id="stay" style="padding:8px 12px">Stay</button>
      </div>`,
      logicJs: `
        fetch('${url}/api').catch(() => {});
        boardRoot.querySelector('[data-ue-id="popup"]').addEventListener('click', () => {
          window.open('${url}/popup');
        });
        boardRoot.querySelector('[data-ue-id="stay"]').addEventListener('click', () => {
          boardRoot.querySelector('[data-ue-id="panel"]').style.background = '#0a0';
        });
      `,
    });

    const look = await lookAtBoard(root, 'offline', {
      at: [0, 0.2],
      steps: [
        { click: 'ext', waitMs: 150 },
        { click: 'send', waitMs: 150 },
        { click: 'popup', waitMs: 150 },
        { click: 'stay', waitMs: 100 },
      ],
    }, { pluginRoot });
    assert.deepEqual(seen, []);
    // Clicking 'stay' succeeds and paints only if none of the earlier steps navigated the page away.
    assert.equal(look.frames.at(-1)!.label, 'click stay');
    assert.ok(assertRoundedChange(look.frames.at(-1)!.changed, 'click stay') > 0.5);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test('an unknown board and a 3D scene throw the specified errors', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  await assert.rejects(
    lookAtBoard(root, 'absent', { at: [0] }, { pluginRoot }),
    /board "absent" not found/,
  );

  upsertBoard(root, { id: 'scene3d', renderMode: 'webgl-3d', sceneJson: { objects: [] } });
  await assert.rejects(
    lookAtBoard(root, 'scene3d', { at: [0] }, { pluginRoot }),
    /only html boards/i,
  );

  // Also cover a .scene.json board whose renderMode is not webgl-3d.
  upsertBoard(root, { id: 'scene-ext', renderMode: 'webgl-3d', sceneJson: { objects: [] } });
  const metaFiles = [
    join(root, '.design/boards/scene-ext.meta.json'),
    join(root, '.design/canvas.json'),
  ].filter(existsSync);
  for (const file of metaFiles) {
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll('"webgl-3d"', '"shadow-static"'));
  }
  await assert.rejects(
    lookAtBoard(root, 'scene-ext', { at: [0] }, { pluginRoot }),
    /only html boards/i,
  );
});

test('a missing browser throws the same message as renderSavedBoard', async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, { id: 'card', w: 200, h: 200, html: '<p>Saved</p>' });
  const before = process.env.AGY_CHROME_PATH;
  process.env.AGY_CHROME_PATH = '';
  try {
    await assert.rejects(
      lookAtBoard(root, 'card', { at: [0] }, { pluginRoot }),
      /Chrome or Chromium not found; set AGY_CHROME_PATH/,
    );
  } finally {
    if (before === undefined) delete process.env.AGY_CHROME_PATH;
    else process.env.AGY_CHROME_PATH = before;
  }
});

test('a script that blocks forever times out and the next look still works', { skip, timeout: 40_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, { id: 'stuck', w: 200, h: 200, html: '<p>Stuck</p>', logicJs: 'while (true) {}' });
  upsertBoard(root, { id: 'fine', w: 200, h: 200, html: '<div style="width:200px;height:200px;background:#246"></div>' });

  const start = performance.now();
  await assert.rejects(
    lookAtBoard(root, 'stuck', { at: [0] }, { pluginRoot }),
    /timed out after 20000 ms/,
  );
  assert.ok(!existsSync(join(root, '.design/.cache/renders/stuck.look.jpg')));
  assert.deepEqual(await waitForNoHeadlessChildren(), []);

  const next = await lookAtBoard(root, 'fine', { at: [0] }, { pluginRoot });
  assert.ok(next.jpeg.length > 0);
  assert.ok(performance.now() - start < 40_000);
});

test('a linked .look.jpg in the renders directory is replaced, never written through', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  const outside = join(workspace(), 'outside.txt');
  writeFileSync(outside, 'untouched');
  ensureDesignWorkspace(root);
  upsertBoard(root, { id: 'card', w: 200, h: 200, html: '<p>Card</p>' });
  const dir = join(root, '.design/.cache/renders');
  mkdirSync(dir, { recursive: true });
  const target = join(dir, 'card.look.jpg');
  symlinkSync(outside, target);

  const look = await lookAtBoard(root, 'card', { at: [0] }, { pluginRoot });
  assert.equal(readFileSync(outside, 'utf8'), 'untouched');
  const stat = lstatSync(target);
  assert.ok(stat.isFile() && !stat.isSymbolicLink());
  assert.deepEqual(readFileSync(target), look.jpeg);
});

test('a linked renders directory or directory at .look.jpg is rejected without writing outside', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  const outside = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, { id: 'card', w: 200, h: 200, html: '<p>Card</p>' });
  mkdirSync(join(root, '.design/.cache'), { recursive: true });
  symlinkSync(outside, join(root, '.design/.cache/renders'));
  await assert.rejects(lookAtBoard(root, 'card', { at: [0] }, { pluginRoot }), /link/i);
  assert.ok(!existsSync(join(outside, 'card.look.jpg')));

  const root2 = workspace();
  ensureDesignWorkspace(root2);
  upsertBoard(root2, { id: 'card', w: 200, h: 200, html: '<p>Card</p>' });
  mkdirSync(join(root2, '.design/.cache/renders/card.look.jpg'), { recursive: true });
  await assert.rejects(lookAtBoard(root2, 'card', { at: [0] }, { pluginRoot }), /not a regular file/i);
});

function headlessChildren(): string[] {
  const out = execFileSync('ps', ['-axo', 'ppid=,command='], { encoding: 'utf8' });
  const parent = String(process.pid);
  const found: string[] = [];
  for (const line of out.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (match && match[1] === parent && /--headless|chrom|msedge|brave/i.test(match[2]!)) {
      found.push(match[2]!);
    }
  }
  return found;
}

async function waitForNoHeadlessChildren(limitMs = 2_000): Promise<string[]> {
  const deadline = performance.now() + limitMs;
  let leftover = headlessChildren();
  while (leftover.length > 0 && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    leftover = headlessChildren();
  }
  return leftover;
}

test('RawCdpClient.send rejects after close without relaunching and works again after launch', { skip, timeout: 60_000 }, async () => {
  const client = new RawCdpClient({ width: 200, height: 200 });
  try {
    await client.launch();
    assert.ok(headlessChildren().length > 0, 'launched browser must appear as a child process');
    await client.close();
    assert.deepEqual(await waitForNoHeadlessChildren(), []);

    await assert.rejects(
      client.send('Fetch.disable'),
      (err: unknown) => err instanceof Error && err.message === 'Browser is closed',
    );
    assert.deepEqual(headlessChildren(), []);

    await client.launch();
    assert.equal(await client.evaluate<number>('1 + 1'), 2);
  } finally {
    await client.close();
  }
});

test('RawCdpClient.send launches a browser on first use when never launched', { skip, timeout: 60_000 }, async () => {
  const client = new RawCdpClient({ width: 200, height: 200 });
  try {
    const res = await client.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
    assert.ok(typeof res.frameTree?.frame?.id === 'string' && res.frameTree.frame.id.length > 0);
  } finally {
    await client.close();
  }
});

test('a hover transition on a clicked button is not counted as the click effect', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  const buttonCss = `
    button {
      width: 120px;
      height: 48px;
      background: #ddd;
      color: #111;
      border: 1px solid #333;
      transition: background .15s;
    }
    button:hover {
      background: #2563eb;
    }
  `;
  upsertBoard(root, {
    id: 'hover-noop',
    platform: 'web',
    w: 240,
    h: 200,
    html: `<div data-ue-id="panel" style="width:240px;height:200px;background:#fff;padding:12px;box-sizing:border-box">
      <button type="button" data-ue-id="act">Action</button>
    </div>`,
    css: buttonCss,
  });
  upsertBoard(root, {
    id: 'hover-effect',
    platform: 'web',
    w: 240,
    h: 200,
    html: `<div data-ue-id="panel" style="width:240px;height:200px;background:#fff;padding:12px;box-sizing:border-box">
      <button type="button" data-ue-id="act">Action</button>
    </div>`,
    css: buttonCss,
    logicJs: `
      boardRoot.querySelector('[data-ue-id="act"]').addEventListener('click', () => {
        boardRoot.querySelector('[data-ue-id="panel"]').style.background = '#c00';
      });
    `,
  });

  const noopLook = await lookAtBoard(root, 'hover-noop', {
    at: [0],
    steps: [{ click: 'act', waitMs: 100 }],
  }, { pluginRoot });
  assert.deepEqual(noopLook.frames[1], { label: 'click act', changed: 0 });

  const effectLook = await lookAtBoard(root, 'hover-effect', {
    at: [0],
    steps: [{ click: 'act', waitMs: 100 }],
  }, { pluginRoot });
  assert.equal(effectLook.frames[1]!.label, 'click act');
  assert.ok(assertRoundedChange(effectLook.frames[1]!.changed, 'click act') > 0.5);
});

test('a tiny moving dot is not rounded away to still', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'tiny-dot',
    platform: 'web',
    w: 400,
    h: 300,
    html: '<div class="stage"><div class="dot"></div></div>',
    css: `
      html, body { background: #000; }
      .stage { position: relative; width: 400px; height: 300px; background: #000; overflow: hidden; }
      .dot {
        position: absolute;
        left: 20px;
        top: 150px;
        width: 1px;
        height: 1px;
        background: #fff;
        animation: slide 10s linear infinite;
      }
      @keyframes slide {
        from { transform: translateX(0); }
        to { transform: translateX(300px); }
      }
    `,
  });

  const look = await lookAtBoard(root, 'tiny-dot', { at: [0, 0.3] }, { pluginRoot });
  assert.equal(look.still, false);
  assert.deepEqual(look.frames, [
    { label: '0 s', changed: null },
    { label: '0.3 s', changed: 0.0001 },
  ]);
});

test('a faint change below the pixel threshold reports motion, while an unchanged board stays still', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'faint-shift',
    platform: 'web',
    w: 200,
    h: 200,
    html: '<div data-ue-id="bg" style="width:200px;height:200px;background:rgb(100, 100, 100)"></div>',
    logicJs: `
      const bg = boardRoot.querySelector('[data-ue-id="bg"]');
      document.fonts.ready.then(() => {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          setTimeout(() => {
            bg.style.background = 'rgb(103, 103, 103)';
          }, 150);
        }));
      });
    `,
  });
  upsertBoard(root, {
    id: 'faint-still',
    platform: 'web',
    w: 200,
    h: 200,
    html: '<div style="width:200px;height:200px;background:rgb(100, 100, 100)"></div>',
  });

  const moved = await lookAtBoard(root, 'faint-shift', { at: [0, 0.4] }, { pluginRoot });
  assert.equal(moved.still, false);
  assert.deepEqual(moved.frames, [
    { label: '0 s', changed: null },
    { label: '0.4 s', changed: 0.0001 },
  ]);

  const stayed = await lookAtBoard(root, 'faint-still', { at: [0, 0.4] }, { pluginRoot });
  assert.equal(stayed.still, true);
  assert.deepEqual(stayed.frames, [
    { label: '0 s', changed: null },
    { label: '0.4 s', changed: 0 },
  ]);
});
