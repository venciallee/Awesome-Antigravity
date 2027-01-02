import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import type { BoardLook } from '../src/eval/board-look.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { declaresMotion, lookResult, savedBoardResult } from '../src/mcp/picture-results.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import type { McpToolResult } from '../src/mcp/server.ts';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';

const pluginRoot = resolve(import.meta.dirname, '../..');
const skip = !findChromiumBinary();
const dirs: string[] = [];
const workspace = () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-look-tool-'));
  dirs.push(dir);
  return dir;
};
after(() => dirs.forEach(dir => rmSync(dir, { recursive: true, force: true })));

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const saved = { path: '.design/.cache/renders/a.jpg', jpeg };
const renderTimeoutMs = 60_000;
const motionReminder =
  'This board has motion, and a picture shows one moment only. Call design_look to see it over time before you say that the motion works.';

const pictures = (result: McpToolResult) => result.content.flatMap(block =>
  block.type === 'image' ? [{ ...block, bytes: Buffer.from(block.data, 'base64') }] : []);
const text = (result: McpToolResult, at = 0) => {
  const block = result.content[at];
  assert.equal(block?.type, 'text');
  return block.type === 'text' ? block.text : '';
};

function client(root: string, opts = {}) {
  const server = createDesignMcpServer({ pluginRoot, defaultWorkspaceRoot: root, renderTimeoutMs, ...opts });
  return async (name: string, args: Record<string, unknown>) => {
    const reply = await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: { workspaceRoot: root, ...args } },
    });
    return reply!.result as McpToolResult;
  };
}

test('design_look is registered right after design_probe with its expected schema', () => {
  const tools = createDesignMcpServer({ pluginRoot }).listTools();
  const probeIdx = tools.findIndex(t => t.name === 'design_probe');
  const lookIdx = tools.findIndex(t => t.name === 'design_look');
  assert.ok(probeIdx >= 0);
  assert.equal(lookIdx, probeIdx + 1);

  const tool = tools[lookIdx]!;
  assert.equal(tool.title, 'Look at a Board over Time');
  assert.equal(
    tool.description,
    'Take frames of one HTML board over time and after clicks or drags, side by side in one picture, with the share of pixels that changed between frames. Use it on anything that moves or reacts. A still picture cannot show whether motion works.',
  );

  const schema = tool.inputSchema as {
    type: string;
    additionalProperties: boolean;
    required: string[];
    properties: {
      workspaceRoot: { type: string };
      boardId: { type: string };
      at: { type: string; minItems: number; maxItems: number; items: { type: string; minimum: number; maximum: number }; description: string };
      steps: {
        type: string;
        maxItems: number;
        description: string;
        items: {
          type: string;
          additionalProperties: boolean;
          properties: {
            click: { type: string };
            drag: {
              type: string;
              additionalProperties: boolean;
              required: string[];
              properties: { ueId: { type: string }; dx: { type: string }; dy: { type: string } };
            };
            waitMs: { type: string; minimum: number; maximum: number; default: number };
          };
        };
      };
    };
  };

  assert.equal(schema.type, 'object');
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ['boardId']);
  assert.equal(schema.properties.workspaceRoot.type, 'string');
  assert.equal(schema.properties.boardId.type, 'string');

  assert.equal(schema.properties.at.type, 'array');
  assert.equal(schema.properties.at.minItems, 1);
  assert.equal(schema.properties.at.maxItems, 6);
  assert.deepEqual(schema.properties.at.items, { type: 'number', minimum: 0, maximum: 10 });
  assert.equal(schema.properties.at.description, 'Seconds after the board appeared, rising. Default [0, 1, 2, 4].');

  assert.equal(schema.properties.steps.type, 'array');
  assert.equal(schema.properties.steps.maxItems, 6);
  assert.equal(
    schema.properties.steps.description,
    'Done in order on the same page after the last time in "at". One frame after each.',
  );
  assert.equal(schema.properties.steps.items.type, 'object');
  assert.equal(schema.properties.steps.items.additionalProperties, false);
  assert.equal(schema.properties.steps.items.properties.click.type, 'string');
  assert.equal(schema.properties.steps.items.properties.drag.type, 'object');
  assert.equal(schema.properties.steps.items.properties.drag.additionalProperties, false);
  assert.deepEqual(schema.properties.steps.items.properties.drag.required, ['ueId', 'dx', 'dy']);
  assert.equal(schema.properties.steps.items.properties.drag.properties.ueId.type, 'string');
  assert.equal(schema.properties.steps.items.properties.drag.properties.dx.type, 'number');
  assert.equal(schema.properties.steps.items.properties.drag.properties.dy.type, 'number');
  assert.deepEqual(schema.properties.steps.items.properties.waitMs, {
    type: 'integer',
    minimum: 0,
    maximum: 5000,
    default: 400,
  });
});

test('lookResult formats a moving board, a still board, a single frame and <0.1% exactly', () => {
  const root = workspace();
  const path = '.design/.cache/renders/spinner.look.jpg';
  const lookNote = `Look at this picture before you judge the motion or report the board. If you cannot see it here, open it with your file-viewing tool: ${resolve(root, path)}`;

  const moving: BoardLook = {
    path,
    jpeg,
    frames: [
      { label: '0 s', changed: null },
      { label: '1 s', changed: 0.123 },
      { label: '2 s', changed: 0.118 },
      { label: 'click save', changed: 0.04 },
    ],
    still: false,
  };
  const movingRes = lookResult(root, 'spinner', moving, {});
  assert.deepEqual(movingRes.content, [
    {
      type: 'text',
      text: [
        `Looked at board "spinner": 4 frames. strip=${path}`,
        'Changed since the frame before: 1 s 12.3%, 2 s 11.8%, click save 4.0%',
      ].join('\n'),
    },
    { type: 'image', data: jpeg.toString('base64'), mimeType: 'image/jpeg' },
    { type: 'text', text: lookNote },
  ]);
  assert.deepEqual(movingRes.structuredContent, {
    boardId: 'spinner',
    path,
    frames: moving.frames,
    still: false,
  });

  const stillLook: BoardLook = {
    path,
    jpeg,
    frames: [
      { label: '0 s', changed: null },
      { label: '1 s', changed: 0 },
      { label: '2 s', changed: 0 },
    ],
    still: true,
  };
  const stillRes = lookResult(root, 'spinner', stillLook, {});
  assert.deepEqual(stillRes.content, [
    {
      type: 'text',
      text: [
        `Looked at board "spinner": 3 frames. strip=${path}`,
        'Changed since the frame before: 1 s 0.0%, 2 s 0.0%',
        'Nothing moved on its own between these times. If the board is meant to move, it does not.',
      ].join('\n'),
    },
    { type: 'image', data: jpeg.toString('base64'), mimeType: 'image/jpeg' },
    { type: 'text', text: lookNote },
  ]);
  assert.deepEqual(stillRes.structuredContent, {
    boardId: 'spinner',
    path,
    frames: stillLook.frames,
    still: true,
  });

  const single: BoardLook = {
    path,
    jpeg,
    frames: [{ label: '0 s', changed: null }],
    still: false,
  };
  const singleRes = lookResult(root, 'spinner', single, {});
  assert.deepEqual(singleRes.content, [
    { type: 'text', text: `Looked at board "spinner": 1 frame. strip=${path}` },
    { type: 'image', data: jpeg.toString('base64'), mimeType: 'image/jpeg' },
    { type: 'text', text: lookNote },
  ]);

  const tiny: BoardLook = {
    path,
    jpeg,
    frames: [
      { label: '0 s', changed: null },
      { label: '0.5 s', changed: 0.0001 },
      { label: '1 s', changed: 0.0004 },
      { label: '1.5 s', changed: 0.0005 },
      { label: '2 s', changed: 0 },
    ],
    still: false,
  };
  const tinyRes = lookResult(root, 'spinner', tiny, {});
  assert.equal(
    text(tinyRes),
    [
      `Looked at board "spinner": 5 frames. strip=${path}`,
      'Changed since the frame before: 0.5 s <0.1%, 1 s <0.1%, 1.5 s 0.1%, 2 s 0.0%',
    ].join('\n'),
  );
});

test('lookResult with the off switch keeps only the text block and structuredContent', () => {
  const root = workspace();
  const path = '.design/.cache/renders/spinner.look.jpg';
  const look: BoardLook = {
    path,
    jpeg,
    frames: [
      { label: '0 s', changed: null },
      { label: '1 s', changed: 0.25 },
    ],
    still: false,
  };
  const res = lookResult(root, 'spinner', look, { AGY_DESIGN_INLINE_RENDER: '0' });
  assert.deepEqual(res.content, [
    {
      type: 'text',
      text: [
        `Looked at board "spinner": 2 frames. strip=${path}`,
        'Changed since the frame before: 1 s 25.0%',
      ].join('\n'),
    },
  ]);
  assert.doesNotMatch(text(res), /open|Look at this/);
  assert.deepEqual(res.structuredContent, {
    boardId: 'spinner',
    path,
    frames: look.frames,
    still: false,
  });
});

test('declaresMotion matches each motion pattern and ignores transitions and plain prose', () => {
  const matching = [
    ['@keyframes spin { from { transform: rotate(0); } to { transform: rotate(360deg); } }'],
    ['@KEYFRAMES fade { from { opacity: 0; } }'],
    ['.dot { animation: spin 1s linear infinite; }'],
    ['.dot { animation : pulse 2s ease; }'],
    ['.dot { animation-name: bounce; }'],
    ['.dot { animation-name : slide; }'],
    ['requestAnimationFrame(tick);'],
    ['card.animate([{ opacity: 0 }, { opacity: 1 }], 300);'],
    ['el.animate ([{ transform: "scale(1)" }]);'],
    ['<video src="demo.mp4" autoplay muted></video>'],
    ['<VIDEO controls></VIDEO>'],
    ['<p>Static markup</p>', '', 'window.requestAnimationFrame(draw);'],
  ];
  for (const sources of matching) {
    assert.equal(declaresMotion(sources), true, `expected motion in ${JSON.stringify(sources)}`);
  }

  const still = [
    [],
    [''],
    ['button { transition: transform 200ms ease, opacity 150ms; }'],
    ['.btn { animation-duration: 0.01ms; animation-delay: 0ms; }'],
    ['<p>This page explains smooth animation, keyframes, and video playback that animate cleanly.</p>'],
    ['<videocard>Not a video tag</videocard>'],
    ['function animate() { return 1; } animate();'],
  ];
  for (const sources of still) {
    assert.equal(declaresMotion(sources), false, `expected no motion in ${JSON.stringify(sources)}`);
  }
});

test('savedBoardResult appends the motion reminder only when motion is declared and the picture is shown', async () => {
  const root = workspace();
  const baseNote = `Look at this picture before you change the board again or report it. If you cannot see it here, open it with your file-viewing tool: ${resolve(root, saved.path)}`;

  const moving = await savedBoardResult(root, 'Saved.', { rev: 1 }, async () => saved, {}, ['@keyframes a {}']);
  assert.deepEqual(moving.content, [
    { type: 'text', text: 'Saved. render=.design/.cache/renders/a.jpg' },
    { type: 'image', data: jpeg.toString('base64'), mimeType: 'image/jpeg' },
    { type: 'text', text: `${baseNote}\n${motionReminder}` },
  ]);

  const quiet = await savedBoardResult(root, 'Saved.', { rev: 1 }, async () => saved, {}, ['.a { transition: opacity 0.2s; }']);
  assert.equal(text(quiet, 2), baseNote);

  const off = await savedBoardResult(
    root,
    'Saved.',
    { rev: 1 },
    async () => saved,
    { AGY_DESIGN_INLINE_RENDER: '0' },
    ['@keyframes a {}'],
  );
  assert.deepEqual(off.content, [{ type: 'text', text: 'Saved. render=.design/.cache/renders/a.jpg' }]);

  const failed = await savedBoardResult(
    root,
    'Saved.',
    { rev: 1 },
    async () => { throw new Error('browser failed'); },
    {},
    ['@keyframes a {}'],
  );
  assert.deepEqual(failed.content, [{ type: 'text', text: 'Saved. render=unavailable (browser failed)' }]);
});

function errorMessage(result: McpToolResult): string {
  assert.equal(result.isError, true);
  const parsed = JSON.parse(text(result)) as { ok: boolean; code: string; error: string };
  assert.equal(parsed.ok, false);
  assert.deepEqual(result.structuredContent, parsed);
  return parsed.error;
}

test('design_look reports invalid requests, unknown boards, 3D scenes and a missing browser as tool errors', async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, { id: 'card', w: 200, h: 200, html: '<p>Card</p>' });
  upsertBoard(root, { id: 'scene', renderMode: 'webgl-3d', sceneJson: { objects: [] } });
  const call = client(root);

  assert.match(errorMessage(await call('design_look', {})), /boardId is required/);
  assert.match(errorMessage(await call('design_look', { boardId: 'card', at: [2, 1] })), /at must be strictly increasing/);
  assert.match(
    errorMessage(await call('design_look', { boardId: 'card', steps: [{}] })),
    /steps\[0\] must specify exactly one of click and drag/,
  );
  assert.match(errorMessage(await call('design_look', { boardId: 'card', extra: true })), /Unknown key "extra"/);
  assert.match(errorMessage(await call('design_look', { boardId: 'absent', at: [0] })), /board "absent" not found/);
  assert.match(errorMessage(await call('design_look', { boardId: 'scene', at: [0] })), /only HTML boards/i);

  const before = process.env.AGY_CHROME_PATH;
  process.env.AGY_CHROME_PATH = '';
  try {
    assert.match(
      errorMessage(await call('design_look', { boardId: 'card', at: [0] })),
      /Chrome or Chromium not found; set AGY_CHROME_PATH/,
    );
  } finally {
    if (before === undefined) delete process.env.AGY_CHROME_PATH;
    else process.env.AGY_CHROME_PATH = before;
  }
});

test('design_look works end to end on moving, still, single-frame and missing-element boards', { skip, timeout: 120_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'mover',
    platform: 'web',
    w: 200,
    h: 200,
    html: '<div class="stage"><div class="bar"></div><button type="button" data-ue-id="flip">Flip</button></div>',
    css: `
      .stage { position: relative; width: 200px; height: 200px; background: #000; overflow: hidden; }
      .bar { width: 80px; height: 140px; background: #fff; animation: slide 0.8s linear infinite; }
      button { position: absolute; left: 10px; bottom: 10px; width: 80px; height: 32px; }
      @keyframes slide { from { transform: translateX(0); } to { transform: translateX(120px); } }
    `,
    logicJs: `
      boardRoot.querySelector('[data-ue-id="flip"]').addEventListener('click', () => {
        boardRoot.querySelector('.stage').style.background = '#c00';
      });
    `,
  });
  upsertBoard(root, {
    id: 'still',
    platform: 'web',
    w: 200,
    h: 200,
    html: '<div style="width:200px;height:200px;background:#246"></div>',
  });

  const call = client(root);

  // Moving board with timed frames + click step
  const moved = await call('design_look', {
    boardId: 'mover',
    at: [0, 0.3],
    steps: [{ click: 'flip', waitMs: 100 }],
  });
  assert.equal(moved.isError, undefined, text(moved));
  const movedData = moved.structuredContent as {
    boardId: string;
    path: string;
    frames: { label: string; changed: number | null }[];
    still: boolean;
  };
  assert.deepEqual(Object.keys(movedData).sort(), ['boardId', 'frames', 'path', 'still']);
  assert.equal(movedData.boardId, 'mover');
  assert.equal(movedData.still, false);
  assert.equal(movedData.frames.length, 3);
  assert.ok((movedData.frames[1]!.changed ?? 0) > 0);
  assert.ok((movedData.frames[2]!.changed ?? 0) > 0);
  const fmt = (n: number | null) => {
    const pct = (n ?? 0) * 100;
    const rounded = pct.toFixed(1);
    return pct > 0 && rounded === '0.0' ? '<0.1%' : `${rounded}%`;
  };
  assert.equal(moved.content.length, 3);
  assert.equal(
    text(moved, 0),
    [
      `Looked at board "mover": 3 frames. strip=${movedData.path}`,
      `Changed since the frame before: 0.3 s ${fmt(movedData.frames[1]!.changed)}, click flip ${fmt(movedData.frames[2]!.changed)}`,
    ].join('\n'),
  );
  const [stripImg] = pictures(moved);
  assert.ok(stripImg);
  assert.equal(stripImg.mimeType, 'image/jpeg');
  assert.deepEqual(readFileSync(resolve(root, movedData.path)), stripImg.bytes);
  assert.equal(
    text(moved, 2),
    `Look at this picture before you judge the motion or report the board. If you cannot see it here, open it with your file-viewing tool: ${resolve(root, movedData.path)}`,
  );

  // Still board
  const stillRes = await call('design_look', { boardId: 'still', at: [0, 0.2] });
  assert.equal(stillRes.isError, undefined, text(stillRes));
  const stillData = stillRes.structuredContent as { path: string; still: boolean };
  assert.equal(stillData.still, true);
  assert.equal(stillRes.content.length, 3);
  assert.equal(
    text(stillRes, 0),
    [
      `Looked at board "still": 2 frames. strip=${stillData.path}`,
      'Changed since the frame before: 0.2 s 0.0%',
      'Nothing moved on its own between these times. If the board is meant to move, it does not.',
    ].join('\n'),
  );

  // Single frame
  const singleRes = await call('design_look', { boardId: 'still', at: [0] });
  assert.equal(singleRes.isError, undefined, text(singleRes));
  const singleData = singleRes.structuredContent as { path: string; still: boolean };
  assert.equal(singleData.still, false);
  assert.equal(singleRes.content.length, 3);
  assert.equal(text(singleRes, 0), `Looked at board "still": 1 frame. strip=${singleData.path}`);

  // Missing element error
  const missingEl = await call('design_look', { boardId: 'still', at: [0], steps: [{ click: 'no-such-btn', waitMs: 50 }] });
  assert.match(errorMessage(missingEl), /no-such-btn/);

  // Server created with pictures: false still runs design_look and behaves like AGY_DESIGN_INLINE_RENDER=0
  const quietCall = client(root, { pictures: false });
  const quietRes = await quietCall('design_look', { boardId: 'still', at: [0, 0.2] });
  assert.equal(quietRes.isError, undefined, text(quietRes));
  assert.equal(quietRes.content.length, 1);
  assert.equal(pictures(quietRes).length, 0);
  const quietData = quietRes.structuredContent as { path: string; still: boolean };
  assert.ok(existsSync(resolve(root, quietData.path)));
  assert.equal(
    text(quietRes, 0),
    [
      `Looked at board "still": 2 frames. strip=${quietData.path}`,
      'Changed since the frame before: 0.2 s 0.0%',
      'Nothing moved on its own between these times. If the board is meant to move, it does not.',
    ].join('\n'),
  );

  // AGY_DESIGN_INLINE_RENDER=0 through MCP call
  const beforeEnv = process.env.AGY_DESIGN_INLINE_RENDER;
  process.env.AGY_DESIGN_INLINE_RENDER = '0';
  try {
    const offRes = await call('design_look', { boardId: 'still', at: [0] });
    assert.equal(offRes.isError, undefined, text(offRes));
    assert.equal(offRes.content.length, 1);
    assert.equal(pictures(offRes).length, 0);
    assert.doesNotMatch(text(offRes, 0), /open|Look at this/);
  } finally {
    if (beforeEnv === undefined) delete process.env.AGY_DESIGN_INLINE_RENDER;
    else process.env.AGY_DESIGN_INLINE_RENDER = beforeEnv;
  }
});

test('a real save of a board with @keyframes reminds to call design_look, and a still board does not', { skip, timeout: 120_000 }, async () => {
  const root = workspace();
  const call = client(root);

  const animated = await call('design_upsert_board', {
    id: 'pulse',
    platform: 'web',
    w: 200,
    h: 200,
    html: '<div data-ue-id="dot" class="dot"></div>',
    css: '.dot { width: 40px; height: 40px; background: #c00; animation: pulse 1s infinite; } @keyframes pulse { 50% { opacity: 0.3; } }',
  });
  assert.equal(animated.isError, undefined, text(animated));
  assert.equal(animated.content.length, 3);
  const animatedPath = /render=(\S+\.jpg)$/.exec(text(animated, 0))?.[1];
  assert.ok(animatedPath, text(animated, 0));
  assert.equal(
    text(animated, 2),
    `Look at this picture before you change the board again or report it. If you cannot see it here, open it with your file-viewing tool: ${resolve(root, animatedPath)}\n${motionReminder}`,
  );

  // Patching the animated board also carries the reminder
  const patched = await call('design_patch_board', {
    boardId: 'pulse',
    textPatch: { ueId: 'dot', text: 'Go' },
  });
  assert.equal(patched.isError, undefined, text(patched));
  assert.equal(patched.content.length, 3);
  assert.equal(
    text(patched, 2),
    `Look at this picture before you change the board again or report it. If you cannot see it here, open it with your file-viewing tool: ${resolve(root, animatedPath)}\n${motionReminder}`,
  );

  // A still board (even with a CSS transition) gets no motion reminder
  const still = await call('design_upsert_board', {
    id: 'calm',
    platform: 'web',
    w: 200,
    h: 200,
    html: '<button data-ue-id="btn">Save</button>',
    css: 'button { transition: opacity 200ms ease; }',
  });
  assert.equal(still.isError, undefined, text(still));
  assert.equal(still.content.length, 3);
  const stillPath = /render=(\S+\.jpg)$/.exec(text(still, 0))?.[1];
  assert.ok(stillPath, text(still, 0));
  assert.equal(
    text(still, 2),
    `Look at this picture before you change the board again or report it. If you cannot see it here, open it with your file-viewing tool: ${resolve(root, stillPath)}`,
  );
  assert.doesNotMatch(text(still, 2), /design_look/);

  // With pictures off, an animated board save gets no reminder
  const quiet = await client(root, { pictures: false })('design_upsert_board', {
    id: 'pulse-quiet',
    platform: 'web',
    w: 200,
    h: 200,
    html: '<div class="dot"></div>',
    css: '@keyframes spin { to { transform: rotate(360deg); } }',
  });
  assert.equal(quiet.content.length, 1);
  assert.doesNotMatch(text(quiet, 0), /design_look/);
});
