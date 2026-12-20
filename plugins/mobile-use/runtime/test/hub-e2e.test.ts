import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { DeviceInfo, MobileDriver } from '../src/drivers/types.ts';
import { HUB_API_VERSION, startPreviewHub } from '../src/hub/server.ts';
import { encodePng } from '../src/utils/png.ts';

function makeFakeDriver(platform: 'ios' | 'android', devices: DeviceInfo[]): MobileDriver {
  return {
    platform,
    capabilities: {
      streamProxy: false,
      nativeGfxInfo: platform === 'android',
      animationHitchesTrace: platform === 'ios',
      networkFaultInjection: platform === 'android',
      permissionFaultInjection: true,
      memoryWarningInjection: true,
      appearanceToggle: true,
    },
    async listDevices() {
      return devices;
    },
    async bootDevice(deviceId?: string) {
      const target = devices.find((d) => !deviceId || d.id === deviceId) ?? devices[0];
      if (!target) throw new Error(`No ${platform} device available`);
      target.state = 'booted';
      return target;
    },
    async getScreenSize() {
      return { width: 390, height: 844 };
    },
    async appAction(_deviceId, req) {
      return { action: req.action, target: req.target, detail: 'ok' };
    },
    async isAppRunning() {
      return true;
    },
    async takeScreenshot(_deviceId, outputPath) {
      const png = encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(200) });
      const { writeFileSync } = await import('node:fs');
      writeFileSync(outputPath, png);
    },
    async getRawUiTree() {
      return [];
    },
    async tapPoint() {},
    async swipe() {},
    async typeText() {},
    async pressKey(_deviceId, key, appearance) {
      return `${key ?? ''}:${appearance ?? ''}`;
    },
    async getRawLogs() {
      return '';
    },
    async injectFault(_deviceId, req) {
      return { fault: req.fault, applied: true, supported: true, detail: 'ok' };
    },
  };
}

test('Preview Hub UI HTML has valid inline script syntax, Auto layout, and runtime DOM bootstrap', async () => {
  const htmlPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'hub', 'ui', 'index.html');
  const html = readFileSync(htmlPath, 'utf8');

  // Ensure native <select id="device-select"> is gone and custom picker exists
  assert.ok(!html.includes('id="device-select"'), 'Old native device <select> should be removed');
  assert.ok(!html.includes('pkill -f'), 'End-user UI should not expose raw pkill commands');
  assert.ok(html.includes('id="picker-trigger"'), 'Custom device picker trigger missing');
  assert.ok(html.includes('id="picker-menu"'), 'Custom device picker popover missing');
  assert.ok(html.includes('id="perf-chip-text">Perf<'), 'Perf chip should be clearly labeled Perf');
  assert.ok(
    !html.includes('body[data-mode="auto"] .skydive-panel'),
    'Auto mode must keep the clean full-size device stage and NOT show the SkyDive side panel',
  );

  // Verify inline <script> parses cleanly without syntax errors
  const match = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(match && match[1], 'Inline <script> block missing');
  assert.doesNotThrow(() => new Function(match[1]!));

  // Execute inline <script> in a mocked DOM VM to catch runtime ReferenceErrors (e.g. undefined caches)
  const vm = await import('node:vm');
  const elements = new Map<string, Record<string, unknown>>();
  const makeClassList = () => {
    const set = new Set<string>();
    return {
      add: (...cs: string[]) => cs.forEach((c) => set.add(c)),
      remove: (...cs: string[]) => cs.forEach((c) => set.delete(c)),
      toggle: (c: string, force?: boolean) => (force === undefined ? (set.has(c) ? (set.delete(c), false) : (set.add(c), true)) : (force ? (set.add(c), true) : (set.delete(c), false))),
      contains: (c: string) => set.has(c),
    };
  };
  const makeEl = (tag = 'div', id = '') => {
    const listeners = new Map<string, Array<(...a: unknown[]) => void>>();
    const children: Array<Record<string, unknown>> = [];
    const el: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      id,
      className: '',
      textContent: '',
      innerHTML: '',
      value: '',
      src: '',
      alt: '',
      title: '',
      disabled: false,
      style: {},
      dataset: {},
      offsetWidth: 320,
      naturalWidth: 0,
      naturalHeight: 0,
      children,
      classList: makeClassList(),
      setAttribute: () => {},
      getAttribute: () => '',
      addEventListener: (ev: string, fn: (...a: unknown[]) => void) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev)!.push(fn);
      },
      dispatchEvent: (ev: { type: string }) => {
        for (const fn of listeners.get(ev.type) || []) fn(ev);
      },
      click: () => {
        for (const fn of listeners.get('click') || []) fn({ stopPropagation() {}, preventDefault() {} });
      },
      appendChild: (c: Record<string, unknown>) => { children.push(c); return c; },
      append: (...cs: Array<Record<string, unknown>>) => { children.push(...cs); },
      replaceChildren: (...cs: Array<Record<string, unknown>>) => { children.length = 0; children.push(...cs); },
      querySelector: (sel: string) =>
        children.find((c) => String(c.tagName || '').toLowerCase() === sel.toLowerCase()) ||
        (String(el.innerHTML || '').toLowerCase().includes(`<${sel.toLowerCase()}`) ? makeEl(sel) : null),
      querySelectorAll: () => [],
      contains: () => false,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 }),
      remove: () => {},
      lastElementChild: { textContent: '' },
    };
    if (id) elements.set(id, el);
    return el;
  };

  const docListeners = new Map<string, Array<(...a: unknown[]) => void>>();
  const bodyEl = makeEl('body', 'body');
  const docEl = {
    documentElement: makeEl('html', 'html'),
    body: bodyEl,
    hidden: false,
    getElementById: (id: string) => elements.get(id) || makeEl('div', id),
    createElement: (tag: string) => makeEl(tag),
    querySelector: () => makeEl('div'),
    querySelectorAll: () => [],
    addEventListener: (ev: string, fn: (...a: unknown[]) => void) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev)!.push(fn);
    },
  };

  const mockDevices = [
    { id: 'SIM-1', name: 'iPhone 18 Pro', platform: 'ios', osVersion: 'iOS 27.3', state: 'booted', isSimulator: true },
    { id: 'SIM-2', name: 'iPhone Duo', platform: 'ios', osVersion: 'iOS 27.3', state: 'shutdown', isSimulator: true },
    { id: 'SIM-3', name: 'Apple Watch Ultra 3 (49mm)', platform: 'ios', osVersion: 'watchOS 27.3', state: 'shutdown', isSimulator: true },
  ];
  const mockFetch = async (url: string) => {
    let data: unknown = { ok: true };
    if (url.startsWith('/api/devices')) data = { ok: true, devices: mockDevices };
    else if (url.startsWith('/api/status')) data = { ok: true, upstreams: { ios: false, android: false }, diagnostics: { stream: { mode: 'mjpeg', activeStreams: 1, fps: 30, framesTotal: 10, droppedFrames: 0, lastFrameBytes: 40960, lastFrameAt: new Date().toISOString(), lastError: null } } };
    else if (url.startsWith('/api/doctor')) data = { ok: true, report: { ready: { ios: true, android: false }, checks: [{ name: 'idb', platform: 'ios', available: true }] } };
    else if (url.startsWith('/api/config')) data = { ok: true, config: { executionMode: 'auto', preferredPlatform: 'auto' }, effectiveEnv: {} };
    else if (url.startsWith('/api/serve-sim/ensure')) data = { ok: true, available: false };
    else if (url.startsWith('/api/skydive/status')) data = { ok: true, session: { status: 'idle', stats: {}, recentEvents: [] }, config: { provider: 'gemini-live', hasApiKey: false } };
    return { ok: true, status: 200, json: async () => data };
  };

  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const runtimeErrors: unknown[] = [];
  const mockHref = ['http:', '', '127.0.0.1:3847', '?platform=ios&device=SIM-1'].join('/');
  const sandbox: Record<string, unknown> = {
    window: {
      location: { search: '?platform=ios&device=SIM-1', href: mockHref, reload: () => {} },
      history: { replaceState: () => {} },
      matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    },
    document: docEl,
    navigator: { language: 'zh-CN', clipboard: { writeText: () => {} } },
    localStorage: { getItem: () => null, setItem: () => {} },
    URL,
    URLSearchParams,
    fetch: mockFetch,
    EventSource: class { addEventListener() {} close() {} },
    console: { info: () => {}, warn: () => {}, error: (...a: unknown[]) => runtimeErrors.push(a) },
    setTimeout: (fn: () => void, ms?: number) => {
      const id = setTimeout(fn, ms ?? 0);
      timers.push(id);
      return id;
    },
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
  };

  vm.runInNewContext(match[1]!, sandbox);
  await new Promise((r) => setTimeout(r, 40));
  for (const id of timers) clearTimeout(id);

  assert.equal(runtimeErrors.length, 0, `Unexpected runtime errors: ${JSON.stringify(runtimeErrors)}`);
  const phoneFrame = elements.get('phone-frame')!;
  const phoneScreen = elements.get('phone-screen')!;
  assert.equal((phoneFrame.classList as { contains: (c: string) => boolean }).contains('has-live'), true, 'phone-frame must enter has-live state after bootstrap');
  const screenChildren = phoneScreen.children as Array<Record<string, unknown>>;
  const img = screenChildren.find((c) => c.tagName === 'IMG');
  assert.ok(img, 'phone-screen must mount live <img> element');
  assert.ok(String(img.src).startsWith('/api/stream?platform=ios&device=SIM-1'), `Expected MJPEG stream src, got: ${String(img.src)}`);
  if (typeof img.onload === 'function') (img.onload as () => void)();
  assert.equal((img.classList as { contains: (c: string) => boolean }).contains('loaded'), true, 'img should mark loaded on onload');

  const phases: Array<{ phase: string; y: number }> = [];
  sandbox.fetch = async (_url: string, opts: { body: string }) => {
    phases.push(JSON.parse(opts.body));
    return { ok: true };
  };
  let now = 100;
  sandbox.Date = { now: () => now += 20 };
  const pointer = (type: string, clientY: number) =>
    (img.dispatchEvent as Function)({ type, clientY, clientX: 100, button: 0, preventDefault() {} });
  pointer('pointerdown', 600);
  pointer('pointermove', 550);
  pointer('pointermove', 400);
  pointer('pointermove', 250);
  pointer('pointerup', 200);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(phases.map((p) => p.phase), ['down', 'move', 'up']);
  assert.equal(phases[1].y, 250 / 844);
  for (const id of timers) clearTimeout(id);

  // Switching to Mobile Use and SkyDive modes must not throw
  (elements.get('mode-mobile')!.click as () => void)();
  assert.equal((bodyEl.dataset as Record<string, string>).mode, 'mobile-use');
  (elements.get('mode-skydive')!.click as () => void)();
  assert.equal((bodyEl.dataset as Record<string, string>).mode, 'skydive');
  (elements.get('mode-auto')!.click as () => void)();
  assert.equal((bodyEl.dataset as Record<string, string>).mode, 'auto');
});

test('Preview Hub end-to-end HTTP endpoints (health, doctor, devices, config, setup, tap, key, snapshot)', async (t) => {
  const prevStateDir = process.env.MOBILE_USE_STATE_DIR;
  const tmpDir = mkdtempSync(join(tmpdir(), 'mobile-use-e2e-'));
  process.env.MOBILE_USE_STATE_DIR = tmpDir;

  const iosDevices: DeviceInfo[] = [
    { id: 'SIM-1', name: 'iPhone 18 Pro', platform: 'ios', osVersion: 'iOS 27.3', state: 'shutdown', isSimulator: true },
  ];
  const drivers = new DriverRegistry([
    makeFakeDriver('ios', iosDevices),
    makeFakeDriver('android', []),
  ]);

  let hub;
  try {
    hub = await startPreviewHub({ port: 0, drivers });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EPERM' || code === 'EACCES') {
      t.skip('Local sandbox forbids TCP listen(); run outside sandbox or on Cloud VM for live socket test.');
      if (prevStateDir === undefined) delete process.env.MOBILE_USE_STATE_DIR;
      else process.env.MOBILE_USE_STATE_DIR = prevStateDir;
      rmSync(tmpDir, { recursive: true, force: true });
      return;
    }
    throw err;
  }

  try {
    // 1. HTML page & health
    const htmlRes = await fetch(`${hub.baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.ok((await htmlRes.text()).includes('picker-trigger'));

    const health = await (await fetch(`${hub.baseUrl}/api/health`)).json() as { ok: boolean; apiVersion: number };
    assert.equal(health.ok, true);
    assert.equal(health.apiVersion, HUB_API_VERSION);

    // First-run setup must work without any pre-existing model credentials.
    for (const route of ['config', 'skydive/status']) {
      const response = await fetch(hub.baseUrl + '/api/' + route);
      assert.equal(response.status, 200);
      const { config } = await response.json();
      assert.equal((config.skydive ?? config).hasApiKey, false);
    }
    const post = (route: string, body: object) => fetch(hub.baseUrl + '/api/' + route, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const endpoint = 'https://example.com/model';
    const other = 'https://example.com/other';
    const saved = await post('skydive/config', { baseUrl: endpoint, apiKey: 'fixture-value' });
    const publicConfig = (await saved.json()).config;
    assert.equal(publicConfig.hasApiKey, true);
    assert.equal('apiKey' in publicConfig, false);
    const mismatch = await post('skydive/start', {
      platform: 'ios', deviceId: 'SIM-1', goal: 'test', config: { baseUrl: other },
    });
    assert.equal(mismatch.status, 400);
    const same = await post('skydive/config', { fps: 3 });
    assert.equal((await same.json()).config.hasApiKey, true);
    const cleared = await post('skydive/config', { clearApiKey: true });
    assert.equal((await cleared.json()).config.hasApiKey, false);
    await post('skydive/config', { baseUrl: endpoint, apiKey: 'fixture-value' });
    const switched = await post('config', { skydive: { baseUrl: other } });
    assert.equal((await switched.json()).config.skydive.hasApiKey, false);

    // 2. Doctor & devices
    const docRes = await (await fetch(`${hub.baseUrl}/api/doctor`)).json() as { ok: boolean; report: { checks: unknown[] } };
    assert.equal(docRes.ok, true);
    assert.ok(Array.isArray(docRes.report.checks));

    const devRes1 = await (await fetch(`${hub.baseUrl}/api/devices`)).json() as { ok: boolean; devices: DeviceInfo[] };
    assert.equal(devRes1.ok, true);
    assert.equal(devRes1.devices.length, 1);
    assert.equal(devRes1.devices[0]?.state, 'shutdown');

    // 3. Config GET & POST
    const cfgSave = await (await fetch(`${hub.baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ preferredPlatform: 'ios', androidSdkRoot: '/tmp/fake-sdk' }),
    })).json() as { ok: boolean; config: { preferredPlatform: string; androidSdkRoot: string } };
    assert.equal(cfgSave.ok, true);
    assert.equal(cfgSave.config.preferredPlatform, 'ios');

    const cfgGet = await (await fetch(`${hub.baseUrl}/api/config`)).json() as { ok: boolean; config: { androidSdkRoot: string } };
    assert.equal(cfgGet.config.androidSdkRoot, '/tmp/fake-sdk');

    // 4. One-click boot_device via /api/setup/action & /api/setup/status
    const bootRes = await fetch(`${hub.baseUrl}/api/setup/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'boot_device', platform: 'ios', deviceId: 'SIM-1' }),
    });
    assert.equal(bootRes.status, 202);
    await new Promise((r) => setTimeout(r, 40));

    const jobsRes = await (await fetch(`${hub.baseUrl}/api/setup/status`)).json() as { ok: boolean; jobs: Array<{ status: string }> };
    assert.equal(jobsRes.ok, true);
    assert.equal(jobsRes.jobs[0]?.status, 'done');

    const devRes2 = await (await fetch(`${hub.baseUrl}/api/devices`)).json() as { devices: DeviceInfo[] };
    assert.equal(devRes2.devices[0]?.state, 'booted');

    // 5. Snapshot, tap, key
    const snapRes = await fetch(`${hub.baseUrl}/api/snapshot?platform=ios&device=SIM-1`);
    assert.equal(snapRes.status, 200);
    assert.equal(snapRes.headers.get('content-type'), 'image/png');

    const previewUrl = hub.baseUrl + '/api/snapshot?platform=ios&device=SIM-1&format=jpeg&preview=1';
    drivers.get('ios').previewJpeg = async () => Buffer.from([255, 216, 255, 217]);
    assert.deepEqual([...new Uint8Array(await (await fetch(previewUrl)).arrayBuffer())], [255, 216, 255, 217]);
    drivers.get('ios').previewJpeg = async () => null;
    assert.equal((await fetch(previewUrl)).status, 200);

    const tapRes = await fetch(`${hub.baseUrl}/api/tap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform: 'ios', deviceId: 'SIM-1', x: 0.5, y: 0.5 }),
    });
    assert.equal(tapRes.status, 200);

    const phases: string[] = [];
    Object.assign(drivers.get('android'), {
      async sendTouch(_id: string, phase: string) { phases.push(phase); return true; },
    });
    for (const phase of ['down', 'move', 'up', 'invalid']) {
      const touch = await fetch(hub.baseUrl + '/api/touch', {
        method: 'POST',
        body: JSON.stringify({ platform: 'android', deviceId: 'emulator-5554', phase, x: 0.5, y: 0.6 }),
      });
      assert.equal(touch.status, phase === 'invalid' ? 400 : 200);
    }
    assert.deepEqual(phases, ['down', 'move', 'up']);

    // Idle emulators can withhold AVC frames until the first interaction.
    const { PassThrough } = await import('node:stream');
    const stdout = new PassThrough();
    const still = encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(200) });
    Object.assign(drivers.get('android'), {
      async startMjpegStream() { return Object.assign(stdout, { stdout, kill: () => stdout.destroy() }); },
      async previewPng() { return still; },
    });
    const stream = await fetch(hub.baseUrl + '/api/stream?platform=android&device=emulator-5554', {
      signal: AbortSignal.timeout(3000),
    });
    const reader = stream.body!.getReader();
    let buffered = '';
    const readUntil = async (marker: string) => {
      while (!buffered.includes(marker)) {
        const chunk = await reader.read();
        assert.ok(!chunk.done);
        buffered += Buffer.from(chunk.value!).toString('latin1');
      }
    };
    await readUntil('Content-Type: image/png');
    await readUntil(still.toString('latin1') + '\r\n--frame');
    stdout.write(Buffer.from([255, 216, 255, 217]));
    await readUntil('Content-Type: image/jpeg');
    await reader.cancel();

    const keyRes = await fetch(`${hub.baseUrl}/api/key`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform: 'ios', deviceId: 'SIM-1', appearance: 'dark' }),
    });
    assert.equal(keyRes.status, 200);
  } finally {
    await hub.close();
    if (prevStateDir === undefined) delete process.env.MOBILE_USE_STATE_DIR;
    else process.env.MOBILE_USE_STATE_DIR = prevStateDir;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
