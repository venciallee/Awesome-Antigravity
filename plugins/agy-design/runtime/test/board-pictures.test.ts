import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { addPolicy, renderSavedBoard, storeRender } from '../src/eval/board-render.ts';
import {
  base64Length, MAX_INLINE_BASE64_BYTES, MAX_LONG_EDGE_PX, planEncoding, shareOfBudget,
} from '../src/eval/image-budget.ts';
import { probeResult, savedBoardResult } from '../src/mcp/picture-results.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import type { McpToolResult } from '../src/mcp/server.ts';
import { runDesignGc } from '../src/storage/gc.ts';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';

const pluginRoot = resolve(import.meta.dirname, '../..');
const skip = !findChromiumBinary();
const dirs: string[] = [];
const workspace = () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pictures-'));
  dirs.push(dir);
  return dir;
};
after(() => dirs.forEach(dir => rmSync(dir, { recursive: true, force: true })));

/** Runs the plan against a made-up encoder and returns every encoding that it asked for. */
function encodeAll(size: { width: number; height: number }, share: number, bytesPerPixel: number) {
  const steps: { quality: number; scale: number; bytes: number }[] = [];
  for (;;) {
    const plan = planEncoding(size, steps.map(s => s.bytes), share);
    if (plan.kind !== 'encode') return { steps, outcome: plan.kind };
    const bytes = Math.ceil(size.width * plan.scale * size.height * plan.scale * bytesPerPixel * plan.quality / 80);
    steps.push({ quality: plan.quality, scale: plan.scale, bytes });
  }
}

test('a picture that fits is encoded once, at quality 80 and up to twice its size', () => {
  for (const [width, height, scale] of [[300, 200, 2], [390, 844, 1568 / 844], [1440, 900, 1568 / 1440]] as const) {
    const { steps, outcome } = encodeAll({ width, height }, MAX_INLINE_BASE64_BYTES, 0.2);
    assert.equal(outcome, 'accept');
    assert.deepEqual(steps.map(({ quality, scale }) => ({ quality, scale })), [{ quality: 80, scale }]);
  }
});

test('the long edge is limited in both orientations', () => {
  for (const size of [{ width: 3136, height: 1000 }, { width: 1000, height: 3136 }]) {
    const { steps } = encodeAll(size, MAX_INLINE_BASE64_BYTES, 0.01);
    assert.equal(steps[0]!.scale, MAX_LONG_EDGE_PX / 3136);
  }
});

test('quality is lowered before scale', () => {
  const { steps, outcome } = encodeAll({ width: 1440, height: 900 }, 200_000, 0.6);
  assert.equal(outcome, 'accept');
  const firstSmaller = steps.findIndex(s => s.scale < steps[0]!.scale);
  assert.ok(firstSmaller > 1);
  const qualities = steps.slice(0, firstSmaller).map(s => s.quality);
  assert.deepEqual(qualities, [...qualities].sort((a, b) => b - a));
  const lowest = qualities.at(-1);
  assert.ok(steps.slice(firstSmaller).every(s => s.quality === lowest));
  assert.ok(steps.at(-1)!.bytes <= 200_000);
});

test('pictures share the budget and never exceed it, or are left out', () => {
  for (const count of [1, 2, 3, 4]) {
    const share = shareOfBudget(count);
    assert.ok(share * count <= MAX_INLINE_BASE64_BYTES);
    for (const density of [0.01, 0.5, 4, 500]) {
      const { steps, outcome } = encodeAll({ width: 1440, height: 900 }, share, density);
      if (outcome === 'accept') assert.ok(steps.at(-1)!.bytes <= share);
      else assert.ok(steps.every(s => s.bytes > share));
    }
  }
  assert.equal(encodeAll({ width: 1440, height: 900 }, 10, 500).outcome, 'omit');
  assert.equal(base64Length(4), Buffer.alloc(4).toString('base64').length);
});

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const saved = { path: '.design/.cache/renders/a.jpg', jpeg };

test('a save returns its status and path, then the picture', async () => {
  const result = await savedBoardResult('Saved.', { rev: 1 }, async () => saved, {});
  assert.deepEqual(result.content, [
    { type: 'text', text: 'Saved. render=.design/.cache/renders/a.jpg' },
    { type: 'image', data: jpeg.toString('base64'), mimeType: 'image/jpeg' },
  ]);
  assert.deepEqual(result.structuredContent, { rev: 1 });
});

test('a failed render keeps the save and gives a short reason on one line', async () => {
  const result = await savedBoardResult('Saved.', { rev: 1 }, async () => {
    throw new Error('first line\n' + 'x'.repeat(500));
  }, {});
  assert.deepEqual(result.content, [{ type: 'text', text: 'Saved. render=unavailable (first line)' }]);
  assert.equal(result.isError, undefined);
});

test('the off switch leaves the path and removes the picture', async () => {
  const off = { AGY_DESIGN_INLINE_RENDER: '0' };
  const result = await savedBoardResult('Saved.', {}, async () => saved, off);
  assert.deepEqual(result.content, [{ type: 'text', text: 'Saved. render=.design/.cache/renders/a.jpg' }]);

  const root = workspace();
  writeFileSync(join(root, 'b.jpg'), jpeg);
  const probe = probeResult(root, 'PASS', 'findings', [{ boardId: 'b', path: 'b.jpg' }], {}, off);
  assert.deepEqual(probe.content.map(c => c.type === 'text' ? c.text : c.type), ['PASS', 'Renders: b=b.jpg', 'findings']);
});

test('a probe returns the summary, the pictures in order, then the findings', () => {
  const root = workspace();
  writeFileSync(join(root, 'b.jpg'), Buffer.from('b'));
  writeFileSync(join(root, 'a.jpg'), Buffer.from('a'));
  const renders = [{ boardId: 'b', path: 'b.jpg' }, { boardId: 'a', path: 'a.jpg' }];
  const { content } = probeResult(root, 'FAIL', '- [P0] a X: y', renders, {}, {});
  assert.deepEqual(content, [
    { type: 'text', text: 'FAIL' },
    { type: 'image', data: Buffer.from('b').toString('base64'), mimeType: 'image/jpeg' },
    { type: 'image', data: Buffer.from('a').toString('base64'), mimeType: 'image/jpeg' },
    { type: 'text', text: '- [P0] a X: y' },
  ]);
  assert.deepEqual(probeResult(root, 'FAIL', '- x', [], {}, {}).content, [{ type: 'text', text: 'FAIL\n- x' }]);
  assert.deepEqual(probeResult(root, 'PASS', '', [], {}, {}).content, [{ type: 'text', text: 'PASS' }]);
});

test('storing a render keeps one previous version', () => {
  const root = workspace();
  const files = ['one', 'two', 'three'].map(text => storeRender(root, 'a.b', Buffer.from(text)));
  assert.equal(new Set(files).size, 1);
  assert.equal(readFileSync(join(root, files[0]!), 'utf8'), 'three');
  assert.equal(readFileSync(join(root, files[0]!.replace(/\.jpg$/, '.prev.jpg')), 'utf8'), 'two');
});

/** Width and height from the JPEG frame header. */
function jpegSize(bytes: Buffer) {
  for (let at = 2; at < bytes.length; at += 2 + bytes.readUInt16BE(at + 2)) {
    const marker = bytes[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xc2) return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
  }
  throw new Error('No JPEG frame header');
}

const pictures = (result: McpToolResult) => result.content.flatMap(block =>
  block.type === 'image' ? [{ ...block, bytes: Buffer.from(block.data, 'base64') }] : []);
const text = (result: McpToolResult, at = 0) => {
  const block = result.content[at];
  assert.equal(block?.type, 'text');
  return block.type === 'text' ? block.text : '';
};
function client(root: string, opts = {}) {
  const server = createDesignMcpServer({ pluginRoot, defaultWorkspaceRoot: root, ...opts });
  return async (name: string, args: Record<string, unknown>) => {
    const reply = await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name, arguments: { workspaceRoot: root, ...args } } });
    return reply!.result as McpToolResult;
  };
}

test('saving, editing and patching a board return its picture', { skip }, async () => {
  const root = workspace();
  const call = client(root);
  const first = await call('design_upsert_board', { id: 'a', platform: 'web', w: 400, h: 300,
    html: '<main data-ue-id="m" style="height:300px;background:#c00"><h1 data-ue-id="h">One</h1></main>' });
  const path = /render=(\S+\.jpg)$/.exec(text(first))?.[1];
  assert.ok(path, text(first));
  const [picture, ...others] = pictures(first);
  assert.equal(others.length, 0);
  assert.equal(picture!.mimeType, 'image/jpeg');
  assert.deepEqual([...picture!.bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.ok(picture!.data.length <= MAX_INLINE_BASE64_BYTES);
  assert.deepEqual(jpegSize(picture!.bytes), { width: 800, height: 600 });
  assert.deepEqual(readFileSync(join(root, path)), picture!.bytes);

  const { layerHashes } = first.structuredContent as { layerHashes: { html: string } };
  const edited = await call('design_upsert_board', { id: 'a', sourceEdit: { layer: 'html',
    expectedHash: layerHashes.html, replacements: [{ find: '#c00', replace: '#00c' }] } });
  assert.notDeepEqual(pictures(edited)[0]!.bytes, picture!.bytes);
  assert.deepEqual(readFileSync(join(root, path.replace(/\.jpg$/, '.prev.jpg'))), picture!.bytes);

  const long = await call('design_upsert_board', { id: 'long', w: 300, h: 3201, html: '<p>Long</p>' });
  assert.equal(jpegSize(pictures(long)[0]!.bytes).height, MAX_LONG_EDGE_PX);

  const patched = await call('design_patch_board', { boardId: 'a', textPatch: { ueId: 'h', text: 'Another title' } });
  assert.notDeepEqual(pictures(patched)[0]!.bytes, pictures(edited)[0]!.bytes);
});

test('a scene is saved without a render, and hosts can opt out', async () => {
  const root = workspace();
  const scene = await client(root)('design_upsert_board', { id: 's', renderMode: 'webgl-3d', sceneJson: { objects: [] } });
  assert.equal(scene.isError, undefined, text(scene));
  assert.doesNotMatch(text(scene), /render=/);
  const quiet = await client(root, { pictures: false })('design_upsert_board', { id: 'q', html: '<p>Quiet</p>' });
  assert.doesNotMatch(text(quiet), /render=/);
  assert.equal(quiet.content.length, 1);
});

test('a missing browser does not fail the save', async () => {
  const root = workspace();
  const before = process.env.AGY_CHROME_PATH;
  process.env.AGY_CHROME_PATH = '';
  try {
    const result = await client(root)('design_upsert_board', { id: 'a', html: '<p>Saved</p>' });
    assert.match(text(result), /render=unavailable \(Chrome or Chromium not found; set AGY_CHROME_PATH\)$/);
    assert.ok(existsSync(join(root, '.design/boards/a.html')));
    assert.equal(result.isError, undefined);
  } finally {
    if (before === undefined) delete process.env.AGY_CHROME_PATH; else process.env.AGY_CHROME_PATH = before;
  }
});

test('a page that never settles is cut off, and the next render still works', { skip, timeout: 30_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, { id: 'stuck', w: 200, h: 200, html: '<p>Stuck</p>', logicJs: 'while (true) {}' });
  upsertBoard(root, { id: 'fine', w: 200, h: 200, html: '<p>Fine</p>' });
  const start = performance.now();
  await assert.rejects(renderSavedBoard(root, 'stuck', { pluginRoot, timeoutMs: 1500 }), /timed out after 1500 ms/);
  assert.ok(performance.now() - start < 2500);
  assert.ok((await renderSavedBoard(root, 'fine', { pluginRoot })).jpeg.length > 0);
  assert.ok(!existsSync(join(root, '.design/.cache/renders/stuck.jpg')));
});

test('a render shows local art and the end of an entrance, and loads nothing remote', { skip }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  const render = async (id: string, html: string, css = '') => {
    upsertBoard(root, { id, w: 200, h: 200, html, css });
    return (await renderSavedBoard(root, id, { pluginRoot })).jpeg;
  };
  const box = (style: string) => `<div style="width:200px;height:200px;${style}"></div>`;
  writeFileSync(join(root, '.design/assets/red.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="#c00"/></svg>');
  const red = await render('red', box('background:#c00'));
  const blank = await render('blank', box(''));
  assert.deepEqual(await render('art', '<img style="display:block" width="200" height="200" src="../assets/red.svg" alt="">'), red);
  assert.deepEqual(await render('enter', box('background:#c00;animation:in 60s both'), '@keyframes in { from { opacity: 0 } }'), red);
  assert.deepEqual(await render('remote', box('background:url(http://127.0.0.1:9/x.png)')), blank);
});

test('a probe returns at most four pictures in the requested order, within the budget', { skip, timeout: 120_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  const ids = ['a', 'b', 'c', 'd', 'e'];
  ids.forEach((id, i) => upsertBoard(root, { id, platform: 'deck', w: 300 + i * 20, h: 200, html: `<h1>${id}</h1>` }));
  const result = await client(root)('design_probe', { boardIds: [...ids].reverse(), layers: [3] });
  assert.match(text(result), /^(PASS|FAIL) \[CDP[^\n]*$/);
  const shown = pictures(result);
  assert.deepEqual(shown.map(p => jpegSize(p.bytes).width), [760, 720, 680, 640]);
  assert.ok(shown.reduce((sum, p) => sum + p.data.length, 0) <= MAX_INLINE_BASE64_BYTES);
  assert.match(text(result, 5), /^Contact sheet: /);
  assert.equal(result.content.length, 6);
  assert.ok(!JSON.stringify(result.structuredContent).includes(shown[0]!.data));
});

test('the content policy comes before any script and keeps the doctype first', () => {
  for (const doctype of ['', '<!doctype html>', '<!-- note -->\n<!DOCTYPE html>']) {
    const rest = '<html lang="en"><script>early()</script><head><title>x</title></head></html>';
    const page = addPolicy(doctype + rest, '<base href="https://example.com/">');
    assert.ok(page.startsWith(doctype + '<meta http-equiv="Content-Security-Policy"'));
    assert.ok(page.endsWith('<base href="https://example.com/">' + rest));
  }
});

test('a save never reaches the network, whatever the board tries', { skip, timeout: 60_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  const requests: string[] = [];
  const web = createServer((request, response) => { requests.push(request.url!); response.end(); });
  await new Promise<void>(done => web.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  const wait = 'const until = Date.now() + 300; while (Date.now() < until);';
  const boards: Record<string, { html: string; logicJs?: string }> = {
    fetches: { html: `<img src="${url}/img" alt=""><p>Loads</p>`, logicJs: `fetch('${url}/fetch').catch(() => {});` },
    early: { html: `<!doctype html><html lang="en"><script>fetch('${url}/early').catch(() => {});
      new Image().src = '${url}/early-img'; new WebSocket('${url.replace('http', 'ws')}/early-ws');</script>
      <head><title>Early</title></head><body><p>Early</p></body></html>` },
    navigates: { html: `<meta http-equiv="refresh" content="0;url=${url}/refresh"><p>Navigates</p>`,
      logicJs: `location.href = '${url}/href'; ${wait}` },
    opens: { html: '<p>Opens</p>', logicJs: `window.open('${url}/open'); ${wait}` },
  };
  const call = client(root);
  try {
    for (const [id, board] of Object.entries(boards)) {
      const result = await call('design_upsert_board', { id, platform: 'web', w: 200, h: 200, ...board });
      assert.equal(result.isError, undefined, text(result));
      assert.match(text(result), / render=/);
      assert.deepEqual(requests, [], id);
    }
    // A cancelled navigation leaves the board in place instead of photographing an error page.
    const still = await call('design_upsert_board', { id: 'still', platform: 'web', w: 200, h: 200, html: '<p>Navigates</p>' });
    const moved = readFileSync(join(root, '.design/.cache/renders/navigates.jpg'));
    assert.deepEqual(moved, pictures(still)[0]!.bytes);
  } finally {
    web.close();
  }
});

test('garbage collection removes the renders of deleted boards only', async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, { id: 'live.one', html: '<p>Live</p>' });
  for (const id of ['live.one', 'gone']) for (const version of ['old', 'new']) storeRender(root, id, Buffer.from(version));
  const file = (name: string) => join(root, '.design/.cache/renders', name);
  const gone = ['.cache/renders/gone.jpg', '.cache/renders/gone.prev.jpg'];
  const dry = await runDesignGc(root);
  assert.deepEqual(dry.candidates.filter(path => path.startsWith('.cache/renders/')), gone);
  assert.ok(existsSync(file('gone.jpg')));
  await runDesignGc(root, { dryRun: false });
  assert.ok(!existsSync(file('gone.jpg')) && !existsSync(file('gone.prev.jpg')));
  assert.ok(existsSync(file('live-one.jpg')) && existsSync(file('live-one.prev.jpg')));
});
