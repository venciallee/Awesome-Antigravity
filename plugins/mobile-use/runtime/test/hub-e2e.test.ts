import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { DeviceInfo, MobileDriver } from '../src/drivers/types.ts';
import { resolveSafeUiAssetPath } from '../src/hub/routes/admin-routes.ts';
import { HUB_API_VERSION } from '../src/hub/discovery.ts';
import { startPreviewHub } from '../src/hub/server.ts';
import { encodePng } from '../src/utils/png.ts';
import { pageHeaders } from './support/hub-access.ts';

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

test('resolveSafeUiAssetPath enforces path-traversal protection and extension allowlist', async () => {
  const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'hub', 'ui');
  const cssAsset = resolveSafeUiAssetPath(uiDir, '/ui/styles.css');
  assert.ok(cssAsset);
  assert.equal(cssAsset.contentType, 'text/css; charset=utf-8');

  const jsAsset = resolveSafeUiAssetPath(uiDir, '/ui/js/app.js');
  assert.ok(jsAsset);
  assert.equal(jsAsset.contentType, 'application/javascript; charset=utf-8');

  for (const bad of [
    '/ui/',
    '/ui/../server.ts',
    '/ui/%2e%2e/server.ts',
    '/ui/js/../../server.ts',
    '/ui/js\\app.js',
    '/ui/js/app.js\0.css',
    '/ui/%ZZ',
    '/not-ui/styles.css',
    '/ui/does-not-exist.js',
  ]) {
    assert.equal(resolveSafeUiAssetPath(uiDir, bad), null, `Expected rejection for ${bad}`);
  }

  const { mkdirSync, symlinkSync, writeFileSync } = await import('node:fs');
  const tempRoot = mkdtempSync(join(tmpdir(), 'mobile-use-ui-safe-'));
  const fakeUiDir = join(tempRoot, 'ui');
  const outsideFile = join(tempRoot, 'secret.js');
  try {
    mkdirSync(fakeUiDir, { recursive: true });
    writeFileSync(join(fakeUiDir, 'ok.js'), 'console.log(1);\n');
    writeFileSync(join(fakeUiDir, 'blocked.ts'), 'export const x = 1;\n');
    writeFileSync(outsideFile, 'export const leaked = true;\n');
    symlinkSync(outsideFile, join(fakeUiDir, 'escape.js'));

    assert.ok(resolveSafeUiAssetPath(fakeUiDir, '/ui/ok.js'));
    assert.equal(resolveSafeUiAssetPath(fakeUiDir, '/ui/blocked.ts'), null);
    assert.equal(resolveSafeUiAssetPath(fakeUiDir, '/ui/escape.js'), null);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('Preview Hub UI HTML has valid split script syntax, Auto layout, and runtime DOM bootstrap', async () => {
  const uiDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'hub', 'ui');
  const html = readFileSync(join(uiDir, 'index.html'), 'utf8');
  const css = readFileSync(join(uiDir, 'styles.css'), 'utf8');

  // Ensure native <select id="device-select"> is gone and custom picker exists
  assert.ok(html.includes('href="/ui/styles.css"'), 'External stylesheet link missing');
  assert.ok(!html.includes('id="device-select"'), 'Old native device <select> should be removed');
  assert.ok(!html.includes('pkill -f'), 'End-user UI should not expose raw pkill commands');
  assert.ok(html.includes('id="picker-trigger"'), 'Custom device picker trigger missing');
  assert.ok(html.includes('id="picker-menu"'), 'Custom device picker popover missing');
  assert.ok(html.includes('id="perf-chip-text">Perf<'), 'Perf chip should be clearly labeled Perf');
  assert.ok(
    !html.includes('body[data-mode="auto"] .skydive-panel') &&
      !css.includes('body[data-mode="auto"] .skydive-panel'),
    'Auto mode must keep the clean full-size device stage and NOT show the SkyDive side panel',
  );

  // Verify every referenced /ui/js/*.js script exists and parses cleanly without syntax errors
  const scriptSrcs = [...html.matchAll(/<script\s+src="(\/ui\/js\/[^"]+\.js)"\s*><\/script>/g)].map((m) => m[1]!);
  assert.ok(scriptSrcs.length >= 5, `Expected split UI scripts, found ${scriptSrcs.length}`);
  const scriptContents = scriptSrcs.map((src) => {
    const resolved = resolveSafeUiAssetPath(uiDir, src);
    assert.ok(resolved, `Referenced UI script missing or blocked: ${src}`);
    const code = readFileSync(resolved.filePath, 'utf8');
    assert.ok(!code.includes('pkill -f'), `End-user UI script ${src} should not expose raw pkill commands`);
    assert.doesNotThrow(() => new Function(code), `Syntax error in ${src}`);
    return { src, code };
  });

  // Execute split scripts in load order in a mocked DOM VM to catch runtime ReferenceErrors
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
      style: { setProperty: () => {}, getPropertyValue: () => '' },
      dataset: {},
      offsetWidth: 320,
      naturalWidth: 0,
      naturalHeight: 0,
      children,
      classList: makeClassList(),
      setAttribute: () => {},
      getAttribute: () => '',
      removeAttribute: (key: string) => { delete el[key]; },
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
        ((sel.startsWith('.') ? String(el.innerHTML).includes('class="' + sel.slice(1) + '"') : String(el.innerHTML || '').toLowerCase().includes(`<${sel.toLowerCase()}`)) ? makeEl(sel) : null),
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
  const presetButtons = [...html.matchAll(/data-preset="([^"]+)"/g)].map(([, preset]) => {
    const button = makeEl('button');
    button.dataset = { preset };
    return button;
  });
  const bodyEl = makeEl('body', 'body');
  const docEl = {
    documentElement: makeEl('html', 'html'),
    body: bodyEl,
    hidden: false,
    getElementById: (id: string) => elements.get(id) || makeEl('div', id),
    createElement: (tag: string) => makeEl(tag),
    querySelector: () => makeEl('div'),
    querySelectorAll: (selector: string) => selector === '.sd-preset-btn' ? presetButtons : [],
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
  const location = { search: '?platform=ios&device=SIM-1&app=com.example.reader', href: mockHref + '&app=com.example.reader#page=' + 'a1'.repeat(16), reload: () => {} };
  let focusPreview = () => {};
  const sandbox: Record<string, unknown> = {
    window: {
      location,
      addEventListener: (event: string, fn: () => void) => { if (event === 'focus') focusPreview = fn; },
      history: { replaceState: (_state: unknown, _title: string, url: URL) => { location.href = String(url); } },
      matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    },
    document: docEl,
    crypto,
    navigator: { language: 'zh-CN', clipboard: { writeText: () => {} } },
    localStorage: { getItem: () => null, setItem: () => {} },
    URL,
    URLSearchParams,
    TextEncoder,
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

  const vmContext = vm.createContext(sandbox);
  for (const { src, code } of scriptContents) {
    vm.runInContext(code, vmContext, { filename: src });
  }
  await new Promise((r) => setTimeout(r, 40));
  for (const id of timers) clearTimeout(id);

  const initial = new URL(location.href).searchParams;
  assert.equal(initial.get('app'), 'com.example.reader');
  assert.ok(Number(initial.get('used')) > 0);
  docEl.hidden = true;
  focusPreview();
  assert.equal(new URL(location.href).searchParams.get('used'), initial.get('used'));
  docEl.hidden = false;
  focusPreview();
  assert.ok(Number(new URL(location.href).searchParams.get('used')) > Number(initial.get('used')));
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

  const choose = (name: string) => {
    const button = presetButtons.find(b => (b.dataset as { preset: string }).preset === name);
    assert.ok(button);
    (button.click as () => void)();
  };
  const keyField = elements.get('sd-apikey')!;
  keyField.value = 'previous-fixture';
  choose('openrouter');
  assert.equal(keyField.value, '');
  assert.equal(elements.get('sd-provider')!.value, 'openrouter');
  const picker = elements.get('sd-router-models')!;
  picker.options = [{ value: 'openai/gpt-6.1-terra' }, { value: 'google/gemini-3.8-flash' }];
  choose('openrouter');
  assert.equal(keyField.value, '');
  assert.equal(picker.hidden, false);
  assert.equal(picker.value, 'openai/gpt-6.1-terra');
  assert.equal(elements.get('sd-model')!.hidden, true);
  picker.value = 'google/gemini-3.8-flash';
  (picker.dispatchEvent as Function)({ type: 'change' });
  assert.equal(elements.get('sd-model')!.value, 'google/gemini-3.8-flash');
  assert.equal(elements.get('sd-baseurl')!.value, 'https://openrouter.ai/api/v1');
  assert.equal((elements.get('sd-baseurl-wrap')!.style as { display: string }).display, 'none');
  assert.equal(elements.get('sd-advanced')!.open, true);
  assert.equal(elements.get('sd-router-info')!.hidden, false);
  keyField.value = 'router-fixture';
  choose('deepseek');
  assert.equal(picker.hidden, true);
  assert.equal(elements.get('sd-model')!.hidden, false);
  assert.equal(keyField.value, '');
  assert.equal(elements.get('sd-router-info')!.hidden, true);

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

  const visibility = (hidden: boolean) => {
    docEl.hidden = hidden;
    for (const listener of docListeners.get('visibilitychange') ?? []) listener();
  };
  visibility(true);
  assert.equal(img.src, undefined);
  assert.equal(screenChildren.length, 0);
  visibility(false);
  await new Promise((r) => setTimeout(r, 20));
  const resumed = screenChildren.find((child) => child.tagName === 'IMG');
  assert.ok(resumed && resumed !== img && String(resumed.src).startsWith('/api/stream?'));
  for (const id of timers) clearTimeout(id);

  // Switching to Mobile Use and SkyDive modes must not throw
  (elements.get('mode-mobile')!.click as () => void)();
  assert.equal((bodyEl.dataset as Record<string, string>).mode, 'mobile-use');
  (elements.get('mode-skydive')!.click as () => void)();
  assert.equal((bodyEl.dataset as Record<string, string>).mode, 'skydive');
  (elements.get('mode-auto')!.click as () => void)();
  assert.equal((bodyEl.dataset as Record<string, string>).mode, 'auto');

  const group = initial.get('scope');
  assert.ok(group);
  const held = [group + ':ios:SIM-1', group + ':ios:SIM-1', group + ':watchos:SIM-2',
    'other:watchos:SIM-2', 'other:ios:SIM-3', group + ':android:SIM-4'];
  sandbox.navigator = { locks: { query: async () => ({ held: held.map(name => ({ name: 'mobile:' + name })) }) } };
  const requests: string[] = [];
  let managed: boolean | undefined = true;
  sandbox.fetch = async (url: string, opts: { body: string }) => {
    if (url.endsWith('/shutdown')) {
      const { id } = JSON.parse(opts.body);
      requests.push(id);
      return { ok: id !== 'SIM-4', json: async () => ({ ok: true }) };
    }
    return { json: async () => ({ unavailable: [], devices: ['ios','watchos','ios','android'].map((platform,i) =>
      ({ platform, id: 'SIM-' + (i + 1), name: 'Device ' + (i + 1), usage: null,
        lifecycle: i === 0 && managed === undefined ? undefined : { managed: i === 0 ? managed : true, idleMs: 1800000 } })) }) };
  };
  const pickerRows = () => (elements.get('picker-menu')!.children as any[]).filter(row => row.className === 'picker-running');
  const pickerBrowser = sandbox.window as { confirm: (text: string) => boolean };
  pickerBrowser.confirm = () => true;
  vm.runInContext(`
    latestDevices.push({ id: 'WATCH', name: 'Watch', platform: 'ios', runtime: 'watchos', state: 'booted', isSimulator: true },
      { id: 'PHONE', name: 'Phone', platform: 'ios', state: 'booted', isSimulator: false });
    renderDevicePicker();
  `, vmContext);
  assert.equal(pickerRows()[2].children.length, 1);
  const watchButton = pickerRows()[1].children[1];
  assert.equal(watchButton.className, 'shutdown-one');
  await watchButton.onclick();
  assert.deepEqual(requests, ['WATCH']);
  assert.equal(vm.runInContext('activeDevice', vmContext), 'SIM-1');
  assert.equal(vm.runInContext("latestDevices.find(d => d.id === 'WATCH').state", vmContext), 'shutdown');
  requests.length = 0;
  elements.get('monitor')!.open = true;
  await vm.runInContext('sample()', vmContext);
  const shutdown = elements.get('shutdown')!;
  assert.match(String(shutdown.textContent), /\(2\)/);
  const shutOne = async (index: number) => {
    const rows = (elements.get('usage')!.children as any[]).filter(row => row.className === 'resource-row');
    assert.equal(rows.length, 4);
    const button = rows[index].children[1];
    assert.equal(button.className, 'shutdown-one');
    await button.onclick();
  };
  const browser = sandbox.window as { confirm: (text: string) => boolean };
  browser.confirm = () => false;
  await shutOne(1);
  assert.deepEqual(requests, []);
  browser.confirm = text => text.includes('Device 3');
  await shutOne(2);
  assert.deepEqual(requests, ['SIM-3']);
  browser.confirm = () => false;
  await shutOne(0);
  assert.deepEqual(requests, ['SIM-3', 'SIM-1']);
  requests.length = 0;
  await (shutdown.onclick as Function)();
  assert.deepEqual(requests, ['SIM-1', 'SIM-4']);
  assert.match(String(elements.get('resource-message')!.textContent), /Device 4/);
  managed = false;
  requests.length = 0;
  await vm.runInContext('sample()', vmContext);
  assert.match(String(shutdown.textContent), /\(1\)/);
  let confirmed = false;
  browser.confirm = () => { confirmed = true; return false; };
  await shutOne(0);
  assert.equal(confirmed, true, 'an external device in this window requires confirmation');
  assert.deepEqual(requests, [], 'cancelling never shuts down the external device');
  managed = undefined;
  await vm.runInContext('sample()', vmContext);
  assert.match(String(shutdown.textContent), /\(1\)/, 'a missing lifecycle record cannot authorize a bulk shutdown');
  confirmed = false;
  await shutOne(0);
  assert.equal(confirmed, true);
  assert.deepEqual(requests, []);
  for (const id of timers) clearTimeout(id);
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
    const keys = new Map<string, string>();
    hub = await startPreviewHub({ port: 0, drivers, keyStore: {
      has: async id => keys.has(id), get: async id => keys.get(id),
      set: async (id, key) => { keys.set(id, key); },
      remove: async id => { keys.delete(id); },
    } });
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

    const headers = pageHeaders(hub.baseUrl);
    // First-run setup must work without any pre-existing model credentials.
    for (const route of ['config', 'skydive/status']) {
      const response = await fetch(hub.baseUrl + '/api/' + route, { headers });
      assert.equal(response.status, 200);
      const { config } = await response.json();
      assert.equal((config.skydive ?? config).hasApiKey, false);
    }
    const post = (route: string, body: object) => fetch(hub.baseUrl + '/api/' + route, {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    const endpoint = 'https://example.com/model';
    const other = 'https://example.com/other';
    const saved = await post('skydive/config', { baseUrl: endpoint, apiKey: 'fixture-value' });
    const publicConfig = (await saved.json()).config;
    assert.equal(publicConfig.hasApiKey, true);
    assert.equal('apiKey' in publicConfig, false);
    // A temporary OpenRouter key must not reuse or overwrite the saved provider.
    const previous = readFileSync(join(tmpDir, 'config.json'), 'utf8');
    const router = { provider: 'openrouter', model: 'example/vision' };
    assert.equal((await post('skydive/probe', router)).status, 400);
    const active = await post('skydive/config', { ...router, apiKey: 'router-fixture', persistence: 'session' });
    const selected = (await active.json()).config;
    assert.equal(selected.provider, 'openrouter');
    assert.equal(selected.hasApiKey, true);
    assert.equal(selected.baseUrl, 'https://openrouter.ai/api/v1');
    for (const route of ['config', 'skydive/status', 'status']) {
      const data = await (await fetch(hub.baseUrl + '/api/' + route, { headers })).json();
      const cfg = data.localConfig?.skydive ?? data.config?.skydive ?? data.config;
      assert.equal(cfg.model, router.model);
      assert.ok(!('apiKey' in cfg) && !('apiKeyMasked' in cfg));
      assert.ok(!JSON.stringify(data).includes('router-fixture'));
    }
    assert.equal((await post('skydive/probe', { provider: 'openai-compatible', baseUrl: other })).status, 400);
    assert.equal((await post('config', { skydive: { ...router, apiKey: 'router-fixture' } })).status, 400);
    const restored = await post('skydive/config', { provider: 'openrouter', clearApiKey: true });
    assert.equal((await restored.json()).config.hasApiKey, false);
    await post('skydive/config', { provider: 'openai-compatible', baseUrl: endpoint });
    assert.equal(readFileSync(join(tmpDir, 'config.json'), 'utf8'), previous);
    assert.equal((await post('skydive/probe', router)).status, 400);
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
    const docRes = await (await fetch(`${hub.baseUrl}/api/doctor`, { headers })).json() as { ok: boolean; report: { checks: unknown[] } };
    assert.equal(docRes.ok, true);
    assert.ok(Array.isArray(docRes.report.checks));

    const devRes1 = await (await fetch(`${hub.baseUrl}/api/devices`, { headers })).json() as { ok: boolean; devices: DeviceInfo[] };
    assert.equal(devRes1.ok, true);
    assert.equal(devRes1.devices.length, 1);
    assert.equal(devRes1.devices[0]?.state, 'shutdown');

    // 3. Config GET & POST
    const cfgSave = await (await fetch(`${hub.baseUrl}/api/config`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ preferredPlatform: 'ios', androidSdkRoot: '/tmp/fake-sdk' }),
    })).json() as { ok: boolean; config: { preferredPlatform: string; androidSdkRoot: string } };
    assert.equal(cfgSave.ok, true);
    assert.equal(cfgSave.config.preferredPlatform, 'ios');

    const cfgGet = await (await fetch(`${hub.baseUrl}/api/config`, { headers })).json() as { ok: boolean; config: { androidSdkRoot: string } };
    assert.equal(cfgGet.config.androidSdkRoot, '/tmp/fake-sdk');

    // 4. One-click boot_device via /api/setup/action & /api/setup/status
    const bootRes = await fetch(`${hub.baseUrl}/api/setup/action`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'boot_device', platform: 'ios', deviceId: 'SIM-1' }),
    });
    assert.equal(bootRes.status, 202);
    await new Promise((r) => setTimeout(r, 40));

    const jobsRes = await (await fetch(`${hub.baseUrl}/api/setup/status`, { headers })).json() as { ok: boolean; jobs: Array<{ status: string }> };
    assert.equal(jobsRes.ok, true);
    assert.equal(jobsRes.jobs[0]?.status, 'done');

    const devRes2 = await (await fetch(`${hub.baseUrl}/api/devices`, { headers })).json() as { devices: DeviceInfo[] };
    assert.equal(devRes2.devices[0]?.state, 'booted');

    const events = await fetch(hub.baseUrl + '/api/skydive/events', { headers });
    try {
      assert.equal(events.status, 200);
      assert.equal((await fetch(hub.baseUrl + '/api/skydive/events', { headers })).status, 204);
      assert.equal((await fetch(hub.baseUrl + '/api/skydive/status', { headers })).status, 200);
    } finally {
      await events.body?.cancel();
    }

    // 5. Snapshot, tap, key
    const snapRes = await fetch(`${hub.baseUrl}/api/snapshot?platform=ios&device=SIM-1`, { headers });
    assert.equal(snapRes.status, 200);
    assert.equal(snapRes.headers.get('content-type'), 'image/png');

    const previewUrl = hub.baseUrl + '/api/snapshot?platform=ios&device=SIM-1&format=jpeg&preview=1';
    drivers.get('ios').previewJpeg = async () => Buffer.from([255, 216, 255, 217]);
    assert.deepEqual([...new Uint8Array(await (await fetch(previewUrl, { headers })).arrayBuffer())], [255, 216, 255, 217]);
    drivers.get('ios').previewJpeg = async () => null;
    assert.equal((await fetch(previewUrl, { headers })).status, 200);

    const tapRes = await fetch(`${hub.baseUrl}/api/tap`, {
      method: 'POST',
      headers,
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
        headers,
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
      headers,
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
      headers,
      body: JSON.stringify({ platform: 'ios', deviceId: 'SIM-1', appearance: 'dark' }),
    });
    assert.equal(keyRes.status, 200);
    const stopped: string[] = [];
    drivers.get('ios').shutdownDevice = async id => {
      stopped.push(id);
      iosDevices[0]!.state = 'shutdown';
    };
    iosDevices[0]!.state = 'booted';
    iosDevices.push({ ...iosDevices[0]!, id: 'phone', isSimulator: false });
    const shutdown = (id: string, origin = hub.baseUrl) => fetch(hub.baseUrl + '/api/simulators/shutdown', {
      method: 'POST', headers: { ...headers, origin, 'x-mobile-use': 'shutdown' }, body: JSON.stringify({ platform: 'ios', id }),
    });
    assert.equal((await shutdown('SIM-1', 'https://example.com')).status, 403);
    assert.equal((await shutdown('phone')).status, 409);
    assert.equal((await shutdown('SIM-1')).status, 200);
    assert.equal((await shutdown('SIM-1')).status, 409);
    assert.deepEqual(stopped, ['SIM-1']);
  } finally {
    await hub.close();
    if (prevStateDir === undefined) delete process.env.MOBILE_USE_STATE_DIR;
    else process.env.MOBILE_USE_STATE_DIR = prevStateDir;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
