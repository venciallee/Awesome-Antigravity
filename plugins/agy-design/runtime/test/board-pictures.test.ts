import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { after, test } from 'node:test';
import { getHubBoardPreviews } from '../src/compiler/hub-previews.ts';
import { probeChromium } from '../src/cli/doctor.ts';
import { findChromiumBinary, RawCdpClient } from '../src/export/cdp.ts';
import { addPolicy, BOARD_RENDER_TIMEOUT_MS, renderSavedBoard, storeRender } from '../src/eval/board-render.ts';
import {
  base64Length, MAX_INLINE_BASE64_BYTES, MAX_LONG_EDGE_PX, planEncoding, shareOfBudget,
} from '../src/eval/image-budget.ts';
import { probeResult, savedBoardResult } from '../src/mcp/picture-results.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import type { McpToolResult } from '../src/mcp/server.ts';
import { BROWSER_ENV_VARS, browserFromEnv } from '../src/shared/browser-env.ts';
import { runDesignGc } from '../src/storage/gc.ts';
import { renderStem } from '../src/storage/render-files.ts';
import { ensureDesignWorkspace, listSnapshots, readManifest, upsertBoard } from '../src/storage/workspace.ts';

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

test('a save returns its status and path, the picture, then where to open it', async () => {
  const root = workspace();
  const result = await savedBoardResult(root, 'Saved.', { rev: 1 }, async () => saved, {});
  assert.deepEqual(result.content, [
    { type: 'text', text: 'Saved. render=.design/.cache/renders/a.jpg' },
    { type: 'image', data: jpeg.toString('base64'), mimeType: 'image/jpeg' },
    {
      type: 'text',
      text: `Look at this picture before you change the board again or report it. If you cannot see it here, open it with your file-viewing tool: ${resolve(root, saved.path)}`,
    },
  ]);
  assert.deepEqual(result.structuredContent, { rev: 1 });
});

test('a failed render keeps the save, asks for nothing and gives a short reason on one line', async () => {
  const result = await savedBoardResult(workspace(), 'Saved.', { rev: 1 }, async () => {
    throw new Error('first line\n' + 'x'.repeat(500));
  }, {});
  assert.deepEqual(result.content, [{ type: 'text', text: 'Saved. render=unavailable (first line)' }]);
  assert.equal(result.isError, undefined);
});

test('the off switch leaves the path, removes the picture and asks for nothing', async () => {
  const off = { AGY_DESIGN_INLINE_RENDER: '0' };
  const root = workspace();
  const result = await savedBoardResult(root, 'Saved.', {}, async () => saved, off);
  assert.deepEqual(result.content, [{ type: 'text', text: 'Saved. render=.design/.cache/renders/a.jpg' }]);

  writeFileSync(join(root, 'b.jpg'), jpeg);
  const probe = probeResult(root, 'PASS', 'findings', [{ boardId: 'b', path: 'b.jpg' }], {}, off);
  assert.deepEqual(probe.content, [
    { type: 'text', text: 'PASS' },
    { type: 'text', text: 'Renders: b=b.jpg' },
    { type: 'text', text: 'findings' },
  ]);
  for (const res of [result, probe]) {
    for (const block of res.content) {
      if (block.type === 'text') assert.doesNotMatch(block.text, /open|Look/);
    }
  }
});

test('a probe returns the summary, the pictures in order, where to open them, then the findings', () => {
  const root = workspace();
  writeFileSync(join(root, 'b.jpg'), Buffer.from('b'));
  writeFileSync(join(root, 'a.jpg'), Buffer.from('a'));
  const renders = [{ boardId: 'b', path: 'b.jpg' }, { boardId: 'a', path: 'a.jpg' }];
  const { content } = probeResult(root, 'FAIL', '- [P0] a X: y', renders, {}, {});
  assert.deepEqual(content, [
    { type: 'text', text: 'FAIL' },
    { type: 'image', data: Buffer.from('b').toString('base64'), mimeType: 'image/jpeg' },
    { type: 'image', data: Buffer.from('a').toString('base64'), mimeType: 'image/jpeg' },
    {
      type: 'text',
      text: `Look at these pictures before you judge the findings or report the boards. If you cannot see them here, open them with your file-viewing tool: ${resolve(root, 'b.jpg')}, ${resolve(root, 'a.jpg')}`,
    },
    { type: 'text', text: '- [P0] a X: y' },
  ]);
  assert.deepEqual(probeResult(root, 'PASS', '', [renders[0]!], {}, {}).content, [
    { type: 'text', text: 'PASS' },
    { type: 'image', data: Buffer.from('b').toString('base64'), mimeType: 'image/jpeg' },
    {
      type: 'text',
      text: `Look at this picture before you judge the findings or report the board. If you cannot see it here, open it with your file-viewing tool: ${resolve(root, 'b.jpg')}`,
    },
  ]);
  assert.deepEqual(probeResult(root, 'FAIL', '- x', [], {}, {}).content, [{ type: 'text', text: 'FAIL\n- x' }]);
  assert.deepEqual(probeResult(root, 'PASS', '', [], {}, {}).content, [{ type: 'text', text: 'PASS' }]);
});

test('save and probe tool descriptions say what comes back, without asking to look', () => {
  const tools = new Map(createDesignMcpServer({ pluginRoot }).listTools().map(t => [t.name, t.description]));
  const endings = [
    ['design_upsert_board', /and, for an HTML board, a picture of it with its file path\.$/],
    ['design_patch_board', /Returns a picture of an HTML board with its file path\.$/],
    ['design_probe', /Returns pictures of up to four boards with their file paths\.$/],
  ] as const;
  for (const [name, ending] of endings) {
    const description = tools.get(name)!;
    assert.match(description, ending);
    assert.doesNotMatch(description, /\bLook\b/i);
  }
});

test('storing a render keeps one previous version', () => {
  const root = workspace();
  ensureDesignWorkspace(root);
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
// Long enough for a busy CI machine. Tests of what a picture shows must not depend on the time limit.
const renderTimeoutMs = 60_000;
const patient = { pluginRoot, timeoutMs: renderTimeoutMs };

function client(root: string, opts = {}) {
  const server = createDesignMcpServer({ pluginRoot, defaultWorkspaceRoot: root, renderTimeoutMs, ...opts });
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
  assert.equal(first.content.length, 3);
  const absPath = /^Look at this picture before you change the board again or report it\. If you cannot see it here, open it with your file-viewing tool: (.+)$/.exec(text(first, 2))?.[1];
  assert.equal(absPath, resolve(root, path));
  assert.ok(existsSync(absPath!));
  assert.deepEqual(readFileSync(absPath!), picture!.bytes);

  const { layerHashes } = first.structuredContent as { layerHashes: { html: string } };
  const edited = await call('design_upsert_board', { id: 'a', sourceEdit: { layer: 'html',
    expectedHash: layerHashes.html, replacements: [{ find: '#c00', replace: '#00c' }] } });
  assert.notDeepEqual(pictures(edited)[0]!.bytes, picture!.bytes);
  assert.deepEqual(readFileSync(join(root, path.replace(/\.jpg$/, '.prev.jpg'))), picture!.bytes);

  const long = await call('design_upsert_board', { id: 'long', w: 300, h: 3201, html: '<p>Long</p>' });
  assert.equal(jpegSize(pictures(long)[0]!.bytes).height, MAX_LONG_EDGE_PX);

  const patched = await call('design_patch_board', { boardId: 'a', textPatch: { ueId: 'h', text: 'Another title' } });
  assert.notDeepEqual(pictures(patched)[0]!.bytes, pictures(edited)[0]!.bytes);
  assert.equal(patched.content.length, 3);
  assert.equal(
    text(patched, 2),
    `Look at this picture before you change the board again or report it. If you cannot see it here, open it with your file-viewing tool: ${resolve(root, path)}`,
  );
  assert.deepEqual(readFileSync(resolve(root, path)), pictures(patched)[0]!.bytes);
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
    assert.equal(result.content.length, 1);
    assert.doesNotMatch(text(result), /open|Look/);
    assert.ok(existsSync(join(root, '.design/boards/a.html')));
    assert.equal(result.isError, undefined);
  } finally {
    if (before === undefined) delete process.env.AGY_CHROME_PATH; else process.env.AGY_CHROME_PATH = before;
  }
});

test('a page that never settles is cut off, and the next render still works', { skip, timeout: 120_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, { id: 'stuck', w: 200, h: 200, html: '<p>Stuck</p>', logicJs: 'while (true) {}' });
  upsertBoard(root, { id: 'fine', w: 200, h: 200, html: '<p>Fine</p>' });
  const start = performance.now();
  await assert.rejects(renderSavedBoard(root, 'stuck', { pluginRoot, timeoutMs: 1500 }), /timed out after 1500 ms/);
  assert.ok(performance.now() - start < 2500);
  assert.ok((await renderSavedBoard(root, 'fine', patient)).jpeg.length > 0);
  assert.ok(!existsSync(join(root, '.design/.cache/renders/stuck.jpg')));
});

test('a server cuts a save render off after 8 seconds, or after its own limit', { skip, timeout: 120_000 }, async t => {
  assert.equal(BOARD_RENDER_TIMEOUT_MS, 8_000);
  const start = globalThis.setTimeout;
  // Let the 8 seconds pass in 1.5.
  t.mock.method(globalThis, 'setTimeout', ((run: () => void, ms?: number) => start(run, ms === 8_000 ? 1_500 : ms)) as typeof setTimeout);
  const stuck = { id: 'stuck', html: '<p>Stuck</p>', logicJs: 'while (true) {}' };
  for (const [opts, limit] of [[{ renderTimeoutMs: undefined }, 8_000], [{ renderTimeoutMs: 1_200 }, 1_200]] as const) {
    const result = await client(workspace(), opts)('design_upsert_board', stuck);
    assert.equal(result.isError, undefined, text(result));
    assert.ok(text(result).endsWith(`render=unavailable (timed out after ${limit} ms)`), text(result));
  }
});

// One pixel of #c00.
const redPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4w8AAAAJoAM0l4pxuAAAAAElFTkSuQmCC', 'base64');

test('a render shows local art and the end of an entrance', { skip }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  const render = async (id: string, html: string, css = '') => {
    upsertBoard(root, { id, w: 200, h: 200, html, css });
    return (await renderSavedBoard(root, id, patient)).jpeg;
  };
  const box = (style: string) => `<div style="width:200px;height:200px;${style}"></div>`;
  writeFileSync(join(root, '.design/assets/red.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="#c00"/></svg>');
  const red = await render('red', box('background:#c00'));
  const blank = await render('blank', box(''));
  assert.deepEqual(await render('art', '<img style="display:block" width="200" height="200" src="../assets/red.svg" alt="">'), red);
  assert.deepEqual(await render('enter', box('background:#c00;animation:in 60s both'), '@keyframes in { from { opacity: 0 } }'), red);
  assert.notDeepEqual(red, blank);

  // A controller's image is not inlined. The paused requests answer it.
  writeFileSync(join(root, '.design/assets/red.png'), redPng);
  upsertBoard(root, { id: 'mounted', w: 200, h: 200, html: '<img data-ue-id="i" alt="" style="display:block;width:200px;height:200px">',
    logicJs: "boardRoot.querySelector('img').src = '../assets/red.png';" });
  assert.deepEqual((await renderSavedBoard(root, 'mounted', patient)).jpeg, red);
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
  const { renders } = result.structuredContent as { renders: { path: string }[] };
  assert.equal(
    text(result, 5),
    `Look at these pictures before you judge the findings or report the boards. If you cannot see them here, open them with your file-viewing tool: ${renders.map(r => resolve(root, r.path)).join(', ')}`,
  );
  assert.match(text(result, 6), /^Contact sheet: /);
  assert.equal(result.content.length, 7);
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

/** Listens on 127.0.0.1 with HTTP, TCP and UDP, and records everything that arrives. */
async function listen() {
  const seen: string[] = [];
  const web = createServer((request, response) => {
    seen.push(request.url!);
    response.writeHead(200, { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*' }).end(redPng);
  });
  web.on('upgrade', (request, socket) => { seen.push('upgrade ' + request.url); socket.destroy(); });
  const tcp = createTcpServer(socket => { seen.push('tcp'); socket.on('error', () => {}).destroy(); });
  const udp = createSocket('udp4').on('message', () => seen.push('udp'));
  await Promise.all([
    new Promise<void>(done => web.listen(0, '127.0.0.1', done)),
    new Promise<void>(done => tcp.listen(0, '127.0.0.1', done)),
    new Promise<void>(done => udp.bind(0, '127.0.0.1', done)),
  ]);
  const port = (server: { address(): unknown }) => (server.address() as AddressInfo).port;
  return {
    seen,
    url: `http://127.0.0.1:${port(web)}`,
    rtc: `const peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${port(udp)}' },
      { urls: 'turn:127.0.0.1:${port(tcp)}?transport=tcp', username: 'u', credential: 'c' }] });
      peer.createDataChannel('x'); peer.setLocalDescription();`,
    close() { web.close(); web.closeAllConnections(); tcp.close(); udp.close(); },
  };
}
const busy = 'const until = Date.now() + 500; while (Date.now() < until);';

test('a save never reaches the network, whatever the board tries', { skip, timeout: 120_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  const { seen, url, rtc, close } = await listen();
  const plain = '<p>Board</p>';
  const boards: Record<string, { html: string; logicJs?: string }> = {
    plain: { html: plain },
    loads: { html: `${plain}<img src="${url}/img" alt="" style="width:100px;height:100px">`, logicJs: `fetch('${url}/fetch').catch(() => {});` },
    early: { html: `<!doctype html><html lang="en"><script>fetch('${url}/early').catch(() => {});</script>
      <head><title>Early</title></head><body>${plain}</body></html>` },
    navigates: { html: `<meta http-equiv="refresh" content="0;url=${url}/refresh">${plain}`, logicJs: `location.href = '${url}/href'; ${busy}` },
    calls: { html: plain, logicJs: rtc + busy },
  };
  const call = client(root);
  const shown: Record<string, Buffer> = {};
  try {
    for (const [id, board] of Object.entries(boards)) {
      const result = await call('design_upsert_board', { id, platform: 'web', w: 200, h: 200, ...board });
      assert.equal(result.isError, undefined, text(result));
      shown[id] = pictures(result)[0]!.bytes;
      assert.deepEqual(seen, [], id);
    }
    // Paused requests cancel the navigation. Without them the picture shows an error page.
    assert.deepEqual(shown.navigates, shown.plain);
  } finally {
    close();
  }
});

test('the offline browser alone stops requests, sockets and WebRTC', { skip, timeout: 120_000 }, async () => {
  const { seen, url, rtc, close } = await listen();
  const page = `<!doctype html><img src="${url}/img" alt=""><script>fetch('${url}/fetch').catch(() => {});
    new WebSocket('${url.replace('http', 'ws')}/socket'); ${rtc}</script>`;
  const kinds = () => [...new Set(seen)].sort();
  const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
  const visit = async (offline: boolean, wait: () => Promise<unknown>) => {
    seen.length = 0;
    const browser = new RawCdpClient({ offline });
    try {
      await browser.launch();
      await browser.setContent(page);
      await wait();
      await browser.evaluate('document.images[0].decode().catch(() => {})');
      const width = await browser.evaluate<number>('document.images[0].naturalWidth');
      return { width, kinds: kinds() };
    } finally {
      await browser.close();
    }
  };
  try {
    let needed = 0;
    const untilAllArrived = async () => {
      const start = performance.now();
      while (kinds().length < 5 && performance.now() - start < 30_000) await sleep(20);
      needed = performance.now() - start;
    };
    assert.deepEqual(await visit(false, untilAllArrived),
      { width: 1, kinds: ['/fetch', '/img', 'tcp', 'udp', 'upgrade /socket'] });
    // On a slow machine a leak would also be slow, so wait longer than the open browser needed.
    assert.deepEqual(await visit(true, () => sleep(Math.max(1_000, 2 * needed))), { width: 0, kinds: [] });
  } finally {
    close();
  }
});

test('the content policy applies to a save', { skip }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  const render = async (id: string, logicJs: string) => {
    upsertBoard(root, { id, w: 200, h: 200, html: '<p>Board</p>', logicJs });
    return (await renderSavedBoard(root, id, patient)).jpeg;
  };
  const paint = "document.body.style.background = '#c00'";
  const plain = await render('plain', '');
  assert.notDeepEqual(await render('inline', paint), plain);
  // The compiler refuses eval() and new Function(), so reach the same through a constructor.
  assert.deepEqual(await render('evaluated', `try { (() => {}).constructor("${paint}")(); } catch {}`), plain);
});

/** Runs the real server process, sends the calls one by one and returns their results. */
async function serve(root: string, env: NodeJS.ProcessEnv, calls: [string, Record<string, unknown>][]) {
  const child = spawn(process.execPath, [join(pluginRoot, 'runtime/src/mcp/server.ts')],
    { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.on('error', () => {});
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const results: McpToolResult[] = [];
  try {
    for (const [name, args] of calls) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name, arguments: { workspaceRoot: root, ...args } } }) + '\n');
      const line = await lines.next();
      assert.ok(!line.done, `the server ended during call ${results.length + 1}`);
      results.push(JSON.parse(line.value).result);
    }
    return results;
  } finally {
    child.kill();
  }
}

test('a browser path that cannot run fails neither the save nor the server', { timeout: 30_000 }, async () => {
  const tmp = workspace();
  const broken = join(tmp, 'broken');
  writeFileSync(broken, '#!/nonexistent/interpreter\n');
  chmodSync(broken, 0o755);
  for (const [path, reason] of [[tmp, /not found/], [join(tmp, 'absent'), /not found/], [broken, /could not start/]] as const) {
    const save = (id: string): [string, Record<string, unknown>] => ['design_upsert_board', { id, html: '<p>Saved</p>' }];
    const results = await serve(workspace(), { AGY_CHROME_PATH: path, TMPDIR: tmp, TEMP: tmp }, [save('a'), save('b')]);
    assert.equal(results.length, 2);
    for (const result of results) {
      assert.equal(result.isError, undefined, text(result));
      assert.match(text(result), /render=unavailable \(/);
      assert.match(text(result), reason);
    }
  }
  assert.deepEqual(readdirSync(tmp).filter(name => name.startsWith('agy-cdp-')), []);

  const browser = new RawCdpClient({ chromePath: broken });
  await assert.rejects(browser.launch(), /could not start/);
  assert.equal((browser as unknown as { userDataDir: string | null }).userDataDir, null);
});

test('the browser variables are one ordered list, and the doctor agrees with the renderer', () => {
  assert.deepEqual(BROWSER_ENV_VARS, ['AGY_CHROME_PATH', 'CHROME', 'CHROME_PATH', 'CHROMIUM_PATH']);
  assert.equal(browserFromEnv({}), undefined);
  const before = { ...process.env };
  const dir = workspace();
  try {
    for (const name of BROWSER_ENV_VARS) delete process.env[name];
    for (const name of [...BROWSER_ENV_VARS].reverse()) {
      const path = join(dir, name);
      writeFileSync(path, '#!/bin/sh\necho Browser 1\n');
      chmodSync(path, 0o755);
      process.env[name] = path;
      assert.equal(findChromiumBinary(), path);
      assert.equal(probeChromium().path, path);
    }
    for (const unusable of ['', dir, join(dir, 'absent')]) {
      process.env.AGY_CHROME_PATH = unusable;
      assert.equal(findChromiumBinary(), null);
      assert.equal(probeChromium().available, false);
    }
  } finally {
    for (const name of BROWSER_ENV_VARS) {
      if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    }
  }
});

test('AGY_CHROME_PATH and CHROME decide, CHROME_PATH and CHROMIUM_PATH only count when usable', () => {
  const dir = workspace();
  const [one, two] = ['one', 'two'].map(name => {
    const path = join(dir, name);
    writeFileSync(path, '#!/bin/sh\necho Browser 1\n');
    chmodSync(path, 0o755);
    return path;
  });
  const stale = join(dir, 'absent');
  for (const unusable of [stale, dir, '']) {
    assert.equal(browserFromEnv({ CHROME_PATH: unusable }), undefined);
    assert.equal(browserFromEnv({ CHROMIUM_PATH: unusable }), undefined);
    assert.equal(browserFromEnv({ CHROME_PATH: unusable, CHROMIUM_PATH: two }), two);
    assert.equal(browserFromEnv({ CHROME_PATH: unusable, CHROME: two }), two);
    assert.equal(browserFromEnv({ CHROME: unusable }), null);
    assert.equal(browserFromEnv({ CHROME: unusable, CHROME_PATH: one }), null);
    assert.equal(browserFromEnv({ AGY_CHROME_PATH: unusable, CHROME_PATH: one }), null);
  }
  assert.equal(browserFromEnv({ CHROME_PATH: one, CHROMIUM_PATH: two }), one);
  assert.equal(browserFromEnv({ CHROME_PATH: one, CHROME: two }), two);
});

test('a stale CHROME_PATH leaves automatic discovery on', () => {
  const before = { ...process.env };
  try {
    for (const name of BROWSER_ENV_VARS) delete process.env[name];
    const [found, checked] = [findChromiumBinary(), probeChromium().path];
    process.env.CHROME_PATH = join(workspace(), 'absent');
    assert.equal(findChromiumBinary(), found);
    assert.equal(probeChromium().path, checked);
  } finally {
    for (const name of BROWSER_ENV_VARS) {
      if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    }
  }
});

test('a linked file in the renders directory is replaced, never written through', async () => {
  const root = workspace();
  const outside = join(workspace(), 'outside.txt');
  writeFileSync(outside, 'untouched');
  ensureDesignWorkspace(root);
  const dir = join(root, '.design/.cache/renders');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'a.jpg'), 'chosen bytes');
  for (const name of ['a.prev.jpg', 'b.jpg', 'gone.jpg']) symlinkSync(outside, join(dir, name));
  storeRender(root, 'a', Buffer.from('new a'));
  storeRender(root, 'b', Buffer.from('new b'));
  assert.equal(readFileSync(join(dir, 'a.prev.jpg'), 'utf8'), 'chosen bytes');
  assert.equal(readFileSync(join(dir, 'b.jpg'), 'utf8'), 'new b');
  await runDesignGc(root, { dryRun: false });
  assert.ok(!existsSync(join(dir, 'gone.jpg')));
  assert.equal(readFileSync(outside, 'utf8'), 'untouched');
});

test('a linked renders directory is left alone by saves and garbage collection', { skip }, async () => {
  for (const linked of ['.design/.cache/renders', '.design/.cache']) {
    const root = workspace();
    const outside = workspace();
    ensureDesignWorkspace(root);
    mkdirSync(join(outside, 'renders'));
    const files = ['a.jpg', 'gone.jpg', 'renders/a.jpg', 'renders/gone.jpg'];
    files.forEach(name => writeFileSync(join(outside, name), 'untouched'));
    rmSync(join(root, linked), { recursive: true, force: true });
    symlinkSync(outside, join(root, linked));
    const result = await client(root)('design_upsert_board', { id: 'a', html: '<p>Saved</p>' });
    assert.match(text(result), /render=unavailable \(\.design\/\.cache\/renders is reached through a link\)$/);
    const gc = await runDesignGc(root, { dryRun: false });
    assert.match(gc.warnings.join(), /Left saved renders alone/);
    files.forEach(name => assert.equal(readFileSync(join(outside, name), 'utf8'), 'untouched', linked));
    assert.deepEqual(readdirSync(join(outside, 'renders')).sort(), ['a.jpg', 'gone.jpg']);
  }
});

test('a probe keeps its pictures in its own directory, whatever the board id', { skip, timeout: 120_000 }, async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, { id: 'safe', platform: 'deck', w: 200, h: 200, html: '<p>Safe</p>' });
  // Such an id can come with a workspace that someone else made.
  const id = '../../../../escaped';
  const meta = join(root, '.design/boards/safe.meta.json');
  const canvas = join(root, '.design/canvas.json');
  for (const file of [meta, canvas].filter(existsSync)) {
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll('"safe"', JSON.stringify(id)));
  }
  const before = readdirSync(root);
  const { renders } = (await client(root)('design_probe', { boardIds: [id], layers: [3] }))
    .structuredContent as { renders: { path: string }[] };
  assert.match(renders[0]!.path, /^\.design\/\.eval\/run-\d+-[0-9a-f]{8}\/renders\/-+escaped-[0-9a-f]{8}\.jpg$/);
  assert.ok(existsSync(join(root, renders[0]!.path.replace('/renders/', '/shots/').replace('.jpg', '.png'))));
  assert.deepEqual(readdirSync(root), before);
});

test('garbage collection removes the renders of deleted boards only', async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, { id: 'live.one', html: '<p>Live</p>' });
  upsertBoard(root, { id: '首页', html: '<p>Live</p>' });
  for (const id of ['live.one', '首页', 'gone', '设置']) for (const version of ['old', 'new']) storeRender(root, id, Buffer.from(version));
  const file = (name: string) => join(root, '.design/.cache/renders', name);
  const names = (id: string) => [`${renderStem(id)}.jpg`, `${renderStem(id)}.prev.jpg`];
  const gone = ['设置', 'gone'].flatMap(names).map(name => `.cache/renders/${name}`);
  const dry = await runDesignGc(root);
  assert.deepEqual(dry.candidates.filter(path => path.startsWith('.cache/renders/')), gone);
  assert.ok(existsSync(file('gone.jpg')));
  await runDesignGc(root, { dryRun: false });
  assert.deepEqual(readdirSync(file('')).sort(), ['live.one', '首页'].flatMap(names).sort());
});

test('different boards have different picture names', () => {
  const ids = ['home', '首页', '设置', 'v1.2', 'v1-2', '../up', 'a b', ''];
  const stems = ids.map(renderStem);
  assert.equal(new Set(stems).size, ids.length);
  assert.equal(stems[0], 'home');
  assert.equal(renderStem('v1-2'), 'v1-2');
  assert.match(renderStem('v1.2'), /^v1-2-[0-9a-f]{8}$/);
  for (const stem of stems) assert.match(stem, /^[a-zA-Z0-9_-]+$/);

  const root = workspace();
  ensureDesignWorkspace(root);
  const files = ['首页', '设置'].map(id => storeRender(root, id, Buffer.from(id)));
  assert.deepEqual(files.map(file => readFileSync(join(root, file), 'utf8')), ['首页', '设置']);
  assert.equal(readdirSync(join(root, '.design/.cache/renders')).length, 2);
});

test('the canvas and the project list find the probe picture of the right board', async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  const shots = join(root, '.design/.eval/latest/shots');
  mkdirSync(shots, { recursive: true });
  upsertBoard(root, { id: 'v1.2', html: '<p>Dotted</p>' });
  const found = () => [
    listSnapshots(root, ['v1.2'])[0]!.source,
    getHubBoardPreviews(pluginRoot, [{ projectRoot: root, boardId: 'v1.2' }]).previews[0]!.kind,
  ];
  // The picture of a board called v1-2.
  writeFileSync(join(shots, 'v1-2.png'), 'dashed');
  assert.deepEqual(found(), ['svg-preview', 'dom']);
  writeFileSync(join(shots, `${renderStem('v1.2')}.png`), 'dotted');
  assert.deepEqual(found(), ['eval-shot', 'image']);
});

test('a newer probe picture wins over an older one that is named after the raw id', () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  upsertBoard(root, { id: 'v1.2', html: '<p>Dotted</p>' });
  const shoot = (run: string, name: string) => {
    const dir = join(root, '.design/.eval', run, 'shots');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${name}.png`), run);
  };
  const found = () => [
    listSnapshots(root, ['v1.2'])[0]!,
    getHubBoardPreviews(pluginRoot, [{ projectRoot: root, boardId: 'v1.2' }]).previews[0]!,
  ].map(({ dataUri }) => Buffer.from(dataUri!.split(',')[1]!, 'base64').toString());
  shoot('run-1', 'v1.2');
  assert.deepEqual(found(), ['run-1', 'run-1']);
  shoot('run-2', renderStem('v1.2'));
  assert.deepEqual(found(), ['run-2', 'run-2']);
});

test('garbage collection goes on when renders is a file', async () => {
  const root = workspace();
  ensureDesignWorkspace(root);
  const file = join(root, '.design/.cache/renders');
  mkdirSync(join(root, '.design/.cache'), { recursive: true });
  writeFileSync(file, 'not a directory');
  const gc = await runDesignGc(root, { dryRun: false });
  assert.match(gc.warnings.join(), /Left saved renders alone: .* is not a directory/);
  assert.equal(readFileSync(file, 'utf8'), 'not a directory');
});

test('a directory in the place of a picture fails the picture, not the save', { skip }, async () => {
  for (const name of ['a.jpg', 'a.prev.jpg']) {
    const root = workspace();
    ensureDesignWorkspace(root);
    const dir = join(root, '.design/.cache/renders');
    mkdirSync(join(dir, name), { recursive: true });
    const result = await client(root)('design_upsert_board', { id: 'a', html: '<p>Saved</p>' });
    assert.equal(result.isError, undefined, text(result));
    assert.ok(text(result).endsWith(`render=unavailable (.design/.cache/renders/${name} is not a regular file)`), text(result));
    assert.deepEqual(readdirSync(dir), [name]);
  }
});

test('a new board id cannot be a path, and existing boards keep theirs', async () => {
  const root = workspace();
  const call = client(root, { pictures: false });
  await call('design_upsert_board', { id: 'home', html: '<p>Home</p>' });
  const boards = () => Object.keys(readManifest(root).boards).sort();
  for (const id of ['a/b', '../up', 'a\\b', 'a\0b', '.', '..']) {
    for (const [name, args] of [
      ['design_upsert_board', { id, html: '<p>New</p>' }],
      ['design_copy_board', { sourceBoardId: 'home', newBoardId: id }],
      ['design_branch_board', { sourceBoardId: 'home', newId: id }],
    ] as const) {
      const result = await call(name, args);
      assert.equal(result.isError, true, `${name} ${id}`);
      assert.match(text(result), /Board id .* must not contain/);
    }
  }
  assert.deepEqual(boards(), ['home']);

  for (const id of ['v1.2', '首页', 'a b', '...']) {
    assert.equal((await call('design_upsert_board', { id, html: '<p>New</p>' })).isError, undefined, id);
  }

  const meta = join(root, '.design/boards/home.meta.json');
  const canvas = join(root, '.design/canvas.json');
  for (const file of [meta, canvas].filter(existsSync)) {
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll('"home"', '"old/home"'));
  }
  assert.ok(boards().includes('old/home'));
  upsertBoard(root, { id: 'old/home', html: '<p>Changed</p>' });
});
