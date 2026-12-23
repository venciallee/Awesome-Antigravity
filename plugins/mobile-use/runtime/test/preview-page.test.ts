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
    'config', 'duo/posture', 'key', 'keys', 'restart', 'scenario', 'serve-sim/ensure', 'setup/action', 'simulators/shutdown',
    'skydive/config', 'skydive/credential-status', 'skydive/pause', 'skydive/probe', 'skydive/resume', 'skydive/start',
    'skydive/steer', 'skydive/stop', 'swipe', 'tap', 'text', 'touch', 'webrtc/close',
  ].map((path) => `/api/${path}`));
  for (const { path, headers } of changes) assert.deepEqual([path, headers.authorization], [path, `Bearer ${KEY}`]);
  assert.equal(page.requests.some(({ path, method, headers }) => path.includes(KEY) || (method === 'GET' && headers.authorization)), false);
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

test('a page without the key sends none, and says that it can only show the device', async () => {
  const page = await openPreviewPage(PAGE, REPLIES);
  await page.run(`sendKey({ key: 'home' })`);
  assert.deepEqual(page.requests.filter(({ headers }) => headers.authorization), []);
  assert.match(page.text('setup-banner'), /view only/i);
  assert.ok(page.screen().includes('IMG'), 'the device is still shown');
});

test('a page whose key the Hub refuses says so too', async () => {
  const refusal = { ok: false, code: 'PAGE_KEY_REQUIRED', error: 'refused' };
  const page = await openPreviewPage(`${PAGE}#page=${KEY}`, { ...REPLIES, POST: refusal }, 403);
  assert.equal(page.text('setup-banner'), '');
  await page.run(`sendKey({ key: 'home' })`);
  assert.match(page.text('setup-banner'), /view only/i);
});

test('a page without the key does not show a stream frame, because that takes input itself', async () => {
  const replies = { ...REPLIES, '/api/status': { ok: true, upstreams: { ios: false, android: true } } };
  assert.equal((await openPreviewPage(PAGE, replies)).screen()[0], 'IMG');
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
  const page = await openPreviewPage('http://127.0.0.1:4000/', {
    '/api/devices': { ok: true, devices: [] },
    '/api/status': { ok: true, upstreams: {}, defaultPlatform: 'x"><img src=x>' },
  });
  assert.equal(await page.run('activePlatform'), 'ios');
});
