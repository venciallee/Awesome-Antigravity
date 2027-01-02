import assert from 'node:assert/strict';
import test from 'node:test';
import { openPreviewPage } from './support/preview-page.ts';

const KEY = 'a1'.repeat(16);
const PAGE = 'http://127.0.0.1:4000/?platform=android&device=emulator-5554';
const DEVICE = { id: 'emulator-5554', name: 'Pixel', platform: 'android', osVersion: 'Android 15', state: 'booted', isSimulator: true };
const REPLIES = {
  '/api/devices': { ok: true, devices: [DEVICE] },
  '/api/status': { ok: true, upstreams: { ios: false, android: false } },
};

/** Everything a user can do on the page that changes something. */
const ACTIONS = [
  `sendKey({ key: 'home' })`,
  `document.getElementById('btn-duo-fold').click()`,
  `triggerSetupAction('boot_device', 'android', 'other')`,
  `ensureServeSimForDevice((activePlatform = 'ios', 'SIM')).then(() => { activePlatform = 'android'; })`,
  `drag([0.8, 0.2])`,
  `drag([0.5, 0.5])`,
  `phoneScreen.children[0].emit('wheel', { deltaX: 0, deltaY: 400, clientX: 100, clientY: 400 })`,
  `notifyWebRtcClose('session', false)`,
  `notifyWebRtcClose('session', true)`,
  `setActiveMode('mobile-use', true, true)`,
  `openSheet('paths'), document.getElementById('cfg-save').onclick()`,
  `openSheet('scenarios'), sheetBody.children[0].onclick()`,
  `sdModelEl.value = 'example', sdGoalEl.value = 'goal', sdStartBtn.click()`,
  `sdSteerInput.value = 'left', sendSkyDiveSteer()`,
  ...['sd-pause', 'sd-stop', 'sd-probe', 'sd-save-cfg'].map((id) => `document.getElementById('${id}').click()`),
  `sdState = { status: 'paused' }, sdPauseBtn.click()`,
  `sdState = { status: 'running' }, drag([0.5, 0.5])`,
  `document.getElementById('keyboard-sink').emit('paste', { clipboardData: { getData: () => 'hi' } })`,
  `activePlatform = 'ios', document.getElementById('keyboard-sink').emit('keydown', { code: 'KeyA', key: 'a' }), activePlatform = 'android'`,
  `refreshCredential()`,
  `currentScope = 'example', removeKey('session')`,
  `retainSimulator({ platform: 'android', id: activeDevice, lifecycle: { held: false } }, {})`,
  `shutdownDevices({ platform: 'android', id: activeDevice, name: 'Pixel' })`,
  `restartMobileUse(), 0`,
];
const DRAG = `globalThis.drag = ([from, to]) => {
  const [screen] = phoneScreen.children;
  const at = (y) => ({ clientX: 100, clientY: y * 844, button: 0, pointerId: 1 });
  screen.emit('pointerdown', at(from));
  screen.emit('pointermove', at((from + to) / 2));
  screen.emit('pointerup', at(to));
}`;

test('the page sends its key with every change, and nowhere else', async () => {
  const page = await openPreviewPage(`${PAGE}#page=${KEY}`, {
    ...REPLIES,
    '/api/status': { ok: true, upstreams: {}, scenarios: [{ id: 'a', name: 'Cart', deepLink: 'demo://cart' }] },
    '/api/touch': { ok: true },
    '/api/skydive/config': { ok: true, config: {} },
  });
  await page.run(DRAG);
  for (const action of ACTIONS) await page.run(action);
  await page.settled(({ path }) => path === '/api/swipe');
  const changes = page.requests.filter(({ method }) => method !== 'GET');
  assert.deepEqual([...new Set(changes.map(({ path }) => path))].sort(), [
    'config', 'duo/posture', 'key', 'keys', 'restart', 'scenario', 'serve-sim/ensure', 'setup/action', 'simulators/retain', 'simulators/shutdown',
    'skydive/config', 'skydive/credential-status', 'skydive/pause', 'skydive/probe', 'skydive/resume', 'skydive/start',
    'skydive/steer', 'skydive/stop', 'swipe', 'tap', 'text', 'touch', 'webrtc/close',
  ].map((path) => `/api/${path}`));
  for (const { path, headers } of changes) assert.deepEqual([path, headers.authorization], [path, `Bearer ${KEY}`]);
  // A program that takes the port after the Hub has ended gets the reads of an open page, but not its key.
  assert.equal(page.requests.some(({ url, method, headers }) => url.includes(KEY) || (method === 'GET' && headers.authorization)), false);
  // A stored key would also be there when another website frames the page.
  assert.equal(page.stored.some((value) => value.includes(KEY)), false);
  assert.equal(page.markup.some((html) => html.includes(KEY)), false);
});

test('requests that replace a failed or unsupported one have the key too', async () => {
  const page = await openPreviewPage(`${PAGE}#page=${KEY}`, REPLIES, 503);
  await page.run(DRAG);
  await page.run(`drag([0.8, 0.2])`);
  await page.run(`globalThis.RTCPeerConnection = class {
    addTransceiver() {} close() {} async setLocalDescription() {}
    async createOffer() { return { sdp: 'v=0' }; }
  }, activeTransport = 'webrtc', renderScreen()`);
  for (const path of ['/api/touch', '/api/swipe', '/api/webrtc/offer']) {
    const sent = page.requests.filter((request) => request.path === path);
    assert.ok(sent.length > 0, path);
    for (const { headers } of sent) assert.equal(headers.authorization, `Bearer ${KEY}`, path);
  }
});

const isSigned = ({ url }: { url: string }) => /[?&]at=\d{13}&sig=[a-f0-9]{64}$/.test(url);

test('the page signs everything it reads, also for images, event streams and downloads', async () => {
  const page = await openPreviewPage(`${PAGE}#page=${KEY}`, REPLIES);
  for (const action of [
    `loadConfig()`, `pollSetupJobs()`, `monitor.open = true, sample()`, `document.getElementById('btn-shot').click()`,
    // The stream fails, so the page asks for single pictures.
    `phoneScreen.children[0].onerror()`,
  ]) await page.run(action);
  await page.tick();
  const reads = page.requests.filter(({ method }) => method === 'GET');
  assert.deepEqual([...new Set(reads.map(({ path }) => path))].sort(), [
    'agent-activity', 'config', 'devices', 'doctor', 'setup/status', 'simulators', 'skydive/events', 'skydive/status', 'snapshot', 'status', 'stream',
  ].map((path) => `/api/${path}`));
  for (const request of reads) assert.ok(isSigned(request), request.url);
  assert.equal(reads.filter(({ path }) => path === '/api/snapshot').length, 2, 'the download and the picture');
});

test('a page without the key asks only which Hub it has, and says how to get access', async () => {
  const page = await openPreviewPage(PAGE, REPLIES);
  for (const action of [
    `sendKey({ key: 'home' })`, `bootstrapAll()`, `loadStatus()`, `connectSkyDiveEvents()`, `monitor.open = true, sample()`,
    `document.getElementById('btn-shot').click()`,
  ]) await page.run(action);
  // Anyone may read this address, and it says nothing about devices.
  assert.deepEqual([...new Set(page.requests.map(({ method, url }) => `${method} ${url}`))], ['GET /api/health']);
  assert.deepEqual(page.requests.filter(({ headers }) => headers.authorization), []);
  assert.deepEqual(page.screen(), ['DIV']);
  assert.match(await page.run('phoneScreen.children[0].innerHTML') as string, /ask your agent to open the preview again/i);
  assert.match(page.text('picker-label'), /no access/i);
});

/** A window from before the shared Hub runs one in its MCP server. It reads today's page from the disk. */
const OLD_HUB = { ok: true, apiVersion: 21, pid: 1, host: '127.0.0.1', port: 4000, upstreams: {} };
const screenHtml = `phoneScreen.children[0].innerHTML`;

test('a page from the Hub of an older window says to restart it, because its links never have a key', async () => {
  const page = await openPreviewPage(PAGE, { ...REPLIES, '/api/health': OLD_HUB });
  const html = await page.run(screenHtml) as string;
  assert.match(html, /restart/i);
  assert.match(html, /MCP/);
  assert.doesNotMatch(html, /no access|incomplete or expired/i, 'a new link from this window would not help');
  assert.match(page.text('picker-label'), /restart/i);

  await page.run(`activeLang = 'zh', renderDevicePicker(), renderScreen()`);
  assert.match(await page.run(screenHtml) as string, /重启[^]*MCP|MCP[^]*重启/);
  assert.match(page.text('picker-label'), /重启/);
});

test('a page without the key does not blame the version of a current or unknown Hub', async () => {
  for (const health of [{ ...OLD_HUB, apiVersion: 26, protocol: 1 }, { ok: true }, null, 'offline']) {
    const page = await openPreviewPage(PAGE, {
      ...REPLIES,
      get '/api/health'() {
        if (health === 'offline') throw new TypeError('fetch failed');
        return health ?? [];
      },
    });
    assert.match(await page.run(screenHtml) as string, /no access/i);
    assert.match(page.text('picker-label'), /no access/i);
  }
});

test('a page with a key does not ask which Hub it has', async () => {
  const page = await openPreviewPage(`${PAGE}#page=${KEY}`, { ...REPLIES, '/api/health': OLD_HUB });
  assert.deepEqual(page.requests.filter(({ path }) => path === '/api/health'), []);
  assert.deepEqual(page.screen(), ['IMG', 'DIV']);
});

const REFUSAL = { ok: false, code: 'PAGE_KEY_REQUIRED', error: 'refused' };

test('a page whose key the Hub refuses stops asking, and says so too', async () => {
  const page = await openPreviewPage(`${PAGE}#page=${KEY}`, { ...REPLIES, POST: REFUSAL });
  assert.deepEqual(page.screen(), ['IMG', 'DIV']);
  await page.run(`sendKey({ key: 'home' })`);
  assert.equal(page.requests.filter(({ path }) => path === '/api/key').length, 1, 'a change is never sent twice');
  assert.deepEqual(page.screen(), ['DIV']);
  const before = page.requests.length;
  await page.run(`bootstrapAll()`);
  assert.equal(page.requests.length, before);

  const refusedRead = await openPreviewPage(`${PAGE}#page=${KEY}`, { ...REPLIES, '/api/status': REFUSAL });
  assert.deepEqual(refusedRead.screen(), ['DIV']);
  assert.match(refusedRead.text('picker-label'), /no access/i);
});

test('an open page says so as soon as the Hub refuses its key', async () => {
  for (const [address, devices] of [[PAGE, [DEVICE]], ['http://127.0.0.1:4000/', []]] as const) {
    const replies: Record<string, unknown> = { ...REPLIES, '/api/devices': { ok: true, devices } };
    const page = await openPreviewPage(`${address}#page=${KEY}`, replies);
    await page.run(`bootstrapAll()`);
    assert.equal(page.screen()[0], devices.length ? 'IMG' : 'DIV');
    await page.run(`connectSkyDiveEvents()`);
    assert.equal(await page.run(`Boolean(sdEventSource)`), true);
    replies['/api/status'] = REFUSAL;
    await page.run(`hubFetch('/api/status')`);
    assert.match(page.text('picker-label'), /no access/i);
    assert.match(await page.run('phoneScreen.children[0].innerHTML') as string, /no access/i);
    assert.equal(await page.run(`Boolean(sdEventSource)`), false, 'the event stream is closed');
  }
});

test('native video is signed like other reads, and ends as soon as the Hub refuses the key', async () => {
  const replies: Record<string, unknown> = {
    ...REPLIES, '/api/devices': { ok: true, devices: [{ ...DEVICE, id: 'SIM', name: 'iPhone', platform: 'ios' }] },
  };
  const page = await openPreviewPage(`http://127.0.0.1:4000/?platform=ios&device=SIM#page=${KEY}`, replies);
  await page.run(`globalThis.VideoDecoder = class {}, globalThis.ResizeObserver = class { observe() {} disconnect() {} }, renderScreen()`);
  assert.equal(page.screen()[0], 'CANVAS');
  const [video, ...more] = page.requests.filter(({ path }) => path === '/api/stream/h264');
  assert.ok(video && isSigned(video), video?.url);
  assert.deepEqual([more, video.headers.authorization], [[], undefined]);
  replies['/api/status'] = REFUSAL;
  await page.run(`hubFetch('/api/status')`);
  assert.equal(await page.run('nativeVideo'), null);
  assert.deepEqual(page.screen(), ['DIV']);
});

test('a read that waited until its signature was too old is signed again', async () => {
  let refusals = 0;
  const page = await openPreviewPage(`${PAGE}#page=${KEY}`, {
    ...REPLIES,
    get '/api/status'() { return refusals-- > 0 ? REFUSAL : REPLIES['/api/status']; },
  });
  const before = page.requests.length;
  refusals = 1;
  await page.run(`hubFetch('/api/status').then((res) => { globalThis.answered = res.status; })`);
  assert.equal(await page.run(`answered`), 200);
  assert.deepEqual(page.requests.slice(before).map(({ path }) => path), ['/api/status', '/api/status']);
  assert.deepEqual(page.screen(), ['IMG', 'DIV'], 'the page still shows the device');
});

test('a tab that gets a link with another key loads the page again', async () => {
  const page = await openPreviewPage(PAGE, REPLIES);
  page.emit('hashchange');
  assert.equal(page.reloads, 0, 'the key is the same');
  await page.run(`window.location.hash = 'page=${KEY}'`);
  page.emit('hashchange');
  assert.equal(page.reloads, 1);
});

test('an address that is signed too late opens nothing', async () => {
  const page = await openPreviewPage(`${PAGE}#page=${KEY}`, REPLIES);
  const opened = (path: string) => page.requests.filter((request) => request.path === path).length;
  await page.run(`disconnectSkyDiveEvents()`);
  const events = opened('/api/skydive/events');
  await page.run(`connectSkyDiveEvents(), disconnectSkyDiveEvents()`);
  assert.equal(opened('/api/skydive/events'), events);
  // The Hub has one event stream for all pages, so a second one would only take its place.
  await page.run(`connectSkyDiveEvents(), connectSkyDiveEvents()`);
  assert.equal(opened('/api/skydive/events'), events + 1);

  const streams = opened('/api/stream');
  await page.run(`renderScreen(), phoneScreen.replaceChildren()`);
  assert.equal(opened('/api/stream'), streams, 'the picture was already removed');
  await page.run(`renderScreen()`);
  assert.equal(opened('/api/stream'), streams + 1);
  const pictures = opened('/api/snapshot');
  await page.run(`phoneScreen.children[0].onerror(), phoneScreen.replaceChildren()`);
  assert.equal(opened('/api/snapshot'), pictures);

  // The stream fails while its address is being signed, so the page already asks for single pictures.
  const before = opened('/api/stream');
  await page.run(`renderScreen(), phoneScreen.children[0].onerror()`);
  assert.deepEqual([opened('/api/stream') - before, opened('/api/snapshot') - pictures], [0, 1]);
});

test('a stream server that the Hub knows is shown in its own frame', async () => {
  const replies = { ...REPLIES, '/api/status': { ok: true, upstreams: { ios: false, android: true } } };
  assert.equal((await openPreviewPage(`${PAGE}#page=${KEY}`, replies)).screen()[0], 'IFRAME');
});

test('the page shows names, paths and messages as text, never as HTML', async () => {
  const hostile = `"'><img src=x onerror=run()>`;
  const job = (action: string, status: string, extra = {}) => ({
    action, status, platform: 'android', label: hostile, lastLine: hostile, error: hostile, ...extra,
  });
  const offline = { ...DEVICE, name: hostile, osVersion: hostile, state: 'shutdown' };
  const replies = {
    '/api/devices': { ok: true, devices: [{ ...DEVICE, name: hostile, osVersion: hostile }, { ...offline, id: 'other' }] },
    '/api/status': {
      ok: true, upstreams: {}, defaultPlatform: hostile, projectName: hostile,
      scenarios: [{ id: 'a', name: hostile, category: hostile, deepLink: 'demo://x' }],
      lastPerf: { a: {
        summary: hostile, updatedAt: hostile,
        metrics: {
          violations: [hostile],
          gfxinfo: { jankyPercent: hostile, jankyFrames: hostile, totalFrames: hostile, p95Ms: hostile, slowUiThreadCount: hostile, slowIssueDrawCommands: hostile },
        },
      } },
    },
    '/api/doctor': { ok: true, report: { checks: ['android', 'ios'].flatMap((platform) => [
      { platform, required: true, name: hostile, available: true, version: hostile },
      { platform, required: true, name: 'adb', available: false, fixCommand: hostile },
    ]) } },
    '/api/config': {
      ok: true, config: { androidSdkRoot: hostile, androidAvdHome: hostile, xcodeDeveloperDir: hostile },
      effectiveEnv: { ANDROID_HOME: hostile, ANDROID_AVD_HOME: hostile, DEVELOPER_DIR: hostile },
    },
  };
  const page = await openPreviewPage(`${PAGE}#page=${KEY}`, replies);
  const views = [
    ...['setup', 'perf', 'scenarios'].map((tab) => `openSheet('${tab}')`),
    `(openSheet('paths'), loadConfig().then(renderSheet))`,
    `renderDevicePicker()`,
    `renderConnectingView(latestDevices[0].name, latestDevices[0].name)`,
    // The start page for a device that is off, and the installer with its jobs in each state.
    `(activeDevice = '', isConnecting = false, renderDisconnectedOrInstallView(), 0)`,
    ...[
      job('boot_device', 'running'),
      job('setup_android_all', 'running'),
      job('setup_android_all', 'error'),
      job('setup_android_all', 'running', { steps: [{ status: 'error', label: hostile, detail: hostile }] }),
    ].map((item) => `(latestDevices = [], latestJobs = [${JSON.stringify(item)}], renderDisconnectedOrInstallView(), 0)`),
    `(activePlatform = 'ios', activeDevice = 'x', latestJobs = [${JSON.stringify({ ...job('install_ios_idb', 'error'), platform: 'ios' })}], renderSetupBanner())`,
    `(sdState = { recentEvents: [{ kind: ${JSON.stringify(hostile)}, at: 'x' }, { kind: 'exec', ok: true, latencyMs: ${JSON.stringify(hostile)}, command: { type: 'x' } }] }, renderSkyDiveTimeline())`,
  ];
  for (const view of views) {
    const before = page.markup.length;
    await page.run(view);
    const added = page.markup.slice(before);
    assert.ok(added.length > 0, `${view} rendered nothing`);
    for (const html of added) {
      assert.equal(/<img|onerror=run\(\)>/.test(html), false, `${view} put text into HTML:\n${html}`);
    }
    assert.ok(added.some((html) => html.includes('&lt;img')), `${view} did not show the text`);
  }
});

test('a project file cannot choose a platform that the page does not know', async () => {
  const page = await openPreviewPage(`http://127.0.0.1:4000/#page=${KEY}`, {
    '/api/devices': { ok: true, devices: [] },
    '/api/status': { ok: true, upstreams: {}, defaultPlatform: 'x"><img src=x>' },
  });
  assert.equal(await page.run('activePlatform'), 'ios');
});

test('the monitor displays launch labels as text and leaves unknown devices out of bulk shutdown', async () => {
  const task = '<img src=invalid onerror=invalid>';
  const lifecycle = { source: { agent: 'Example', project: 'demo', task }, managed: true, idleMs: 1800000,
    startedAt: Date.now() - 3600000, lastActiveAt: Date.now() - 900000, shutdownAt: Date.now() + 900000 };
  const page = await openPreviewPage(PAGE + '&lang=en#page=' + KEY, {
    ...REPLIES, '/api/simulators': { devices: [
      { ...DEVICE, lifecycle },
      { ...DEVICE, id: 'emulator-5556', lifecycle: { managed: false, reason: 'recording' } },
      { ...DEVICE, id: 'emulator-5558', lifecycle: { ...lifecycle, held: true, reason: 'held', shutdownAt: null } },
    ], unavailable: [] },
  });
  await page.run(`windowDevices = async () => ({ own: new Set(['android:emulator-5554', 'android:emulator-5556', 'android:emulator-5558']), other: new Set() });
    monitor.open = true; sample()`);
  const panel = page.text('usage');
  assert.ok(panel.includes(task));
  assert.match(panel, /Last active/);
  assert.match(panel, /Shutdown around/);
  assert.match(panel, /Recording · No auto shutdown/);
  assert.match(panel, /Resume auto shutdown/);
  assert.equal(page.markup.some(html => html.includes(task)), false);
  assert.equal(await page.run("targets.map(d => d.id).join(',')"), DEVICE.id);
});
