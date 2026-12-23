import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import vm from 'node:vm';
import { encodePacket } from '../src/hub/video-hub.ts';

type Handler = (event: Record<string, unknown>) => unknown;
interface Request { path: string; body: Record<string, any> }

const script = (name: string) => readFileSync(fileURLToPath(new URL(`../src/hub/ui/js/${name}.js`, import.meta.url)), 'utf8');
const settle = () => new Promise((resolve) => setTimeout(resolve, 15));

class FakeElement {
  dataset: Record<string, string> = {};
  style: Record<string, unknown> = { setProperty: () => {}, getPropertyValue: () => '' };
  value = '';
  textContent = '';
  clientWidth = 400;
  clientHeight = 800;
  offsetHeight = 800;
  readonly classes = new Set<string>();
  readonly handlers = new Map<string, Handler>();
  readonly classList = {
    add: (...names: string[]) => names.forEach((name) => this.classes.add(name)),
    remove: (...names: string[]) => names.forEach((name) => this.classes.delete(name)),
    toggle: (name: string, on?: boolean) => { (on ?? !this.classes.has(name)) ? this.classes.add(name) : this.classes.delete(name); },
    contains: (name: string) => this.classes.has(name),
  };
  addEventListener(type: string, handler: Handler) { this.handlers.set(type, handler); }
  fire(type: string, event: Record<string, unknown> = {}) {
    let prevented = false;
    this.handlers.get(type)?.({ preventDefault: () => { prevented = true; }, ...event });
    return prevented;
  }
  querySelector() { return null; }
  appendChild() {}
  append() {}
  replaceChildren() {}
  remove() {}
  focus() { this.fire('focus'); }
}

/** Loads UI scripts as the page does: one global scope, in order. */
function loadUi(names: string[], options: { respond?: (request: Request) => { ok: boolean; status: number }; platform?: string } = {}) {
  const elements = new Map<string, FakeElement>();
  const byId = (id: string) => {
    if (!elements.has(id)) elements.set(id, new FakeElement());
    return elements.get(id)!;
  };
  const requests: Request[] = [];
  const toasts: string[] = [];
  const context = vm.createContext({
    window: { matchMedia: () => ({ matches: false }) },
    document: { getElementById: byId, createElement: () => new FakeElement(), hidden: false },
    // There is no plain fetch: without the page's key, the Hub refuses what these scripts send.
    hubFetch: async (path: string, init: { body: string }) => {
      const request = { path, body: JSON.parse(init.body) };
      requests.push(request);
      await Promise.resolve();
      return { json: async () => ({}), ...(options.respond?.(request) ?? { ok: true, status: 200 }) };
    },
    showToast: (text: string) => toasts.push(text),
    sdText: (zh: string) => zh,
    setTip: () => {}, sendKey: () => {}, triggerScreenTick: () => {},
    t: () => ({
      livePreview: 'live', keyboardReady: 'ready', noDeviceToast: 'none', hardwareKeys: { home: '主屏幕' },
      agent: { swipe: '滑动', type: '输入文字', key: '按键', tap: '点击', think: '正在思考', done: '已完成', failed: (label: string) => `${label}失败`, apps: {} },
    }),
    phoneFrame: byId('phone-frame'), phoneScreen: byId('phone-screen'), duoFoldBtn: null, watchCrownBtn: byId('crown'),
    activePlatform: options.platform ?? 'ios', activeDevice: 'SIM-1', activeLang: 'zh', latestDevices: [],
    devicePlatform: () => options.platform ?? 'ios',
    explicitUrlTransport: '', console: { warn: () => {} },
    clamp: (value: number, min: number, max: number) => Math.max(min, Math.min(max, value)),
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
  });
  for (const name of names) vm.runInContext(script(name).replace(/^const clamp =.*$/m, ''), context, { filename: name });
  return { byId, requests, toasts, run: <T>(code: string) => vm.runInContext(code, context) as T };
}

const typing = (platform?: string, respond?: (request: Request) => { ok: boolean; status: number }) => {
  const ui = loadUi(['touch-input', 'keyboard-input'], { platform, respond });
  return { ...ui, sink: ui.byId('keyboard-sink') };
};
const down = (code: string, key: string, more = {}) => ({ code, key, ...more });
/** Collects the page's intervals in `timers`, by their length, so that a test can run them. */
const MANUAL_INTERVALS = 'globalThis.timers = new Map(); globalThis.setInterval = (run, ms) => { timers.set(ms, run); return ms; };'
  + 'globalThis.clearInterval = (ms) => { timers.delete(ms); };';
const sentKeys = (requests: Request[]) => requests.filter(({ path }) => path === '/api/keys')
  .flatMap(({ body }) => body.events as Array<{ usage: number; down: boolean }>)
  .map(({ usage, down: isDown }) => `${isDown ? '+' : '-'}${usage}`).join(' ');

test('Typing sends real key presses in order, and a held key only once', async () => {
  const { sink, requests } = typing();
  assert.equal(sink.fire('keydown', down('ShiftLeft', 'Shift')), true);
  sink.fire('keydown', down('KeyA', 'A'));
  sink.fire('keydown', down('KeyA', 'A', { repeat: true }));
  sink.fire('keyup', down('KeyA', 'A'));
  sink.fire('keyup', down('ShiftLeft', 'Shift'));
  await settle();
  assert.equal(sentKeys(requests), '+225 +4 -4 -225');
  assert.ok(requests.length < 4, 'fast typing shares requests');
});

test('A key that is held keeps telling the Hub that it is there, until it goes up or a request fails', async () => {
  let ok = true;
  const { sink, requests, run } = typing('ios', () => ({ ok, status: ok ? 200 : 409 }));
  run(MANUAL_INTERVALS);
  const report = async () => {
    run('[...timers.values()].forEach((report) => report())');
    await settle();
  };
  sink.fire('keydown', down('ShiftLeft', 'Shift'));
  await settle();
  assert.ok(run<number[]>('[...timers.keys()]').every((ms) => ms < 3000), 'the Hub waits three seconds');
  await report();
  assert.equal(sentKeys(requests), '+225 +225');
  assert.equal(new Set(requests.map(({ body }) => body.keyboardId)).size, 1);
  assert.ok(requests[0]!.body.keyboardId);
  sink.fire('keyup', down('ShiftLeft', 'Shift'));
  await settle();
  await report();
  assert.equal(sentKeys(requests), '+225 +225 -225');

  ok = false;
  sink.fire('keydown', down('KeyA', 'a'));
  await settle();
  await report();
  sink.fire('keyup', down('KeyA', 'a'));
  await settle();
  assert.equal(sentKeys(requests), '+225 +225 -225 +4 -4');
});

test('A finger or inserted text would wait for a held key of its own page, so the key goes up first', async () => {
  const { sink, requests, byId, run } = typing();
  run("globalThis.media = document.getElementById('media'); media.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 200 });"
    + "bindPreviewInteractions(media, () => ({ width: 100, height: 200 }), null)");
  sink.fire('keydown', down('ShiftLeft', 'Shift'));
  await settle();
  byId('media').fire('pointerdown', { button: 0, clientX: 50, clientY: 50, pointerId: 1 });
  await settle();
  assert.equal(sentKeys(requests), '+225 -225');
  byId('media').fire('pointerup', { clientX: 50, clientY: 50, pointerId: 1 });
  sink.fire('keydown', down('KeyB', 'b'));
  await settle();
  sink.fire('paste', { clipboardData: { getData: () => '你好' } });
  await settle();
  assert.equal(sentKeys(requests), '+225 -225 +5 -5');
  assert.equal(requests.at(-1)!.path, '/api/text');
});

test('Whole swipes of the wheel release held keys too', async () => {
  const { sink, requests, byId, run } = typing('ios', ({ path }) => (path === '/api/touch' ? { ok: false, status: 503 } : { ok: true, status: 200 }));
  run("globalThis.media = document.getElementById('media'); media.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 200 });"
    + "bindPreviewInteractions(media, () => ({ width: 100, height: 200 }), null)");
  const wheel = { clientX: 50, clientY: 50, deltaX: 0, deltaY: 40, deltaMode: 0 };
  byId('media').fire('wheel', wheel);
  await settle();
  sink.fire('keydown', down('ShiftLeft', 'Shift'));
  await settle();
  byId('media').fire('wheel', wheel);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(requests.map(({ path }) => path).filter((path) => path !== '/api/touch'), ['/api/keys', '/api/keys', '/api/swipe']);
  assert.equal(sentKeys(requests), '+225 -225');
});

test('Losing focus releases the keys that are down', async () => {
  const { sink, requests, byId } = typing();
  sink.fire('focus');
  assert.ok(byId('phone-frame').classes.has('typing'));
  sink.fire('keydown', down('KeyB', 'b'));
  sink.fire('blur');
  await settle();
  assert.equal(sentKeys(requests), '+5 -5');
  assert.equal(byId('phone-frame').classes.has('typing'), false);
});

test('Chinese input stays with the Mac until it commits, then arrives whole', async () => {
  const { sink, requests } = typing();
  sink.fire('keydown', down('KeyN', 'Process', { keyCode: 229 }));
  sink.fire('compositionstart');
  assert.equal(sink.fire('keydown', down('KeyI', 'i', { isComposing: true })), false);
  sink.value = '你好';
  sink.fire('input');
  sink.fire('compositionend', { data: '你好' });
  sink.fire('input');
  await settle();
  assert.deepEqual(requests.map(({ path, body }) => [path, body.text]), [['/api/text', '你好']]);
  assert.equal(sink.value, '');
});

test('Paste inserts text, and editing shortcuts go to the device', async () => {
  const { sink, requests } = typing();
  assert.equal(sink.fire('paste', { clipboardData: { getData: () => 'a b' } }), true);
  assert.equal(sink.fire('keydown', down('KeyV', 'v', { metaKey: true })), false, 'the browser turns this into a paste');
  assert.equal(sink.fire('keydown', down('KeyA', 'a', { metaKey: true })), true);
  assert.equal(sink.fire('keydown', down('Tab', 'Tab')), false, 'Tab still moves the focus');
  await settle();
  assert.equal(requests[0]!.body.text, 'a b');
  assert.equal(sentKeys(requests), '+227 +4 -4 -227');
});

test('Android and devices without a live keyboard receive text', async () => {
  const android = typing('android');
  for (const key of ['h', 'i']) android.sink.fire('keydown', down('', key));
  android.sink.fire('keydown', down('Enter', 'Enter'));
  await settle();
  assert.equal(android.requests.filter(({ path }) => path === '/api/text').map(({ body }) => body.text).join(''), 'hi');
  assert.equal(android.requests.at(-1)!.body.key, 'enter');

  const old = typing('ios', ({ path }) => (path === '/api/keys' ? { ok: false, status: 503 } : { ok: true, status: 200 }));
  for (const [code, key] of [['ShiftLeft', 'Shift'], ['KeyA', 'A'], ['KeyB', 'b'], ['Enter', 'Enter']] as const) {
    old.sink.fire('keydown', down(code, key));
    old.sink.fire('keyup', down(code, key));
  }
  await settle();
  const received = old.requests.filter(({ path }) => path !== '/api/keys').map(({ body }) => body.text ?? body.key);
  assert.equal(received.join('|'), 'Ab|enter', 'what was typed before the switch is not lost');
  old.sink.fire('keydown', down('KeyC', 'c'));
  await settle();
  assert.equal(old.requests.at(-1)!.body.text, 'c');
  assert.deepEqual(old.toasts, []);
});

test('Moves merge while a request is out, and a failed gesture stops', async () => {
  const live = typing();
  await live.run<Promise<void>>(`(async () => {
    const touch = createTouchChannel(); touch.begin();
    touch.send('down', .1, .1);
    for (let i = 2; i <= 9; i++) touch.send('move', i / 10, .1);
    await touch.send('up', .9, .1);
  })()`);
  assert.deepEqual(live.requests.map(({ body }) => [body.phase, body.x]), [['down', 0.1], ['move', 0.9], ['up', 0.9]]);

  const failing = typing('ios', () => ({ ok: false, status: 503 }));
  const gesture = await failing.run<Promise<{ ok: boolean; canFallback: boolean }>>(`(async () => {
    const touch = createTouchChannel(); const gesture = touch.begin();
    touch.send('down', .1, .1); touch.send('move', .2, .1); await touch.send('up', .2, .1);
    return gesture;
  })()`);
  assert.equal(failing.requests.length, 1);
  assert.deepEqual([gesture.ok, gesture.canFallback], [false, true]);
});

test('Each gesture has its own id, and a failed move still lifts the finger', async () => {
  const { requests, run } = typing('ios', ({ body }) => (body.phase === 'move' ? { ok: false, status: 503 } : { ok: true, status: 200 }));
  await run<Promise<void>>(`(async () => {
    const touch = createTouchChannel();
    for (const x of [.1, .5]) {
      touch.begin();
      touch.send('down', x, .1); await touch.send('move', x, .2); touch.send('move', x, .3); await touch.send('up', x, .3);
    }
  })()`);
  assert.deepEqual(requests.map(({ body }) => body.phase), ['down', 'move', 'up', 'down', 'move', 'up']);
  const ids = requests.map(({ body }) => body.gestureId);
  assert.equal(new Set(ids).size, 2);
  assert.deepEqual(ids, [ids[0], ids[0], ids[0], ids[3], ids[3], ids[3]]);
});

test('Scrolling does nothing while the pointer is pressed, and works again after', async () => {
  const { requests, run, byId } = typing();
  run("globalThis.media = document.getElementById('media'); media.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 200 });"
    + "bindPreviewInteractions(media, () => ({ width: 100, height: 200 }), null)");
  const at = { button: 0, clientX: 50, clientY: 50, pointerId: 1 };
  const wheel = { clientX: 50, clientY: 50, deltaX: 0, deltaY: 20, deltaMode: 0 };
  byId('media').fire('pointerdown', at);
  assert.equal(byId('media').fire('wheel', wheel), true, 'the page itself must not scroll');
  await settle();
  byId('media').fire('pointerup', at);
  await settle();
  assert.deepEqual(requests.map(({ body }) => body.phase), ['down', 'up']);
  byId('media').fire('wheel', wheel);
  await settle();
  assert.equal(requests[2]!.body.phase, 'down');
});

test('A finger that rests keeps telling the Hub that it is there', async () => {
  const { requests, run, byId } = typing();
  run(MANUAL_INTERVALS
    + "globalThis.media = document.getElementById('media'); media.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 200 });"
    + "bindPreviewInteractions(media, () => ({ width: 100, height: 200 }), null)");
  const at = { button: 0, clientX: 50, clientY: 50, pointerId: 1 };
  byId('media').fire('pointerdown', at);
  await settle();
  const reportEvery = run<number[]>('[...timers.keys()]');
  assert.equal(reportEvery.length, 1);
  assert.ok(reportEvery[0]! < 3000, 'the Hub waits three seconds');
  run('[...timers.values()].forEach((report) => report())');
  await settle();
  byId('media').fire('pointerup', at);
  await settle();
  assert.deepEqual(requests.map(({ body }) => [body.phase, body.x, body.y]), [['down', .5, .25], ['move', .5, .25], ['up', .5, .25]]);
  assert.equal(run<number>('timers.size'), 0);
});

test('Input stays with the device it was meant for when the preview switches', async () => {
  const { sink, requests, run } = typing('android');
  for (const key of 'pass') sink.fire('keydown', down('', key));
  run("activeDevice = 'SIM-2'");
  sink.fire('keydown', down('', 'x'));
  await settle();
  const received = (id: string) => requests.filter(({ body }) => body.deviceId === id).map(({ body }) => body.text).join('');
  assert.deepEqual([received('SIM-1'), received('SIM-2')], ['pass', 'x']);

  const ios = typing();
  ios.sink.fire('keydown', down('KeyB', 'b'));
  ios.run("activeDevice = 'SIM-2'");
  ios.sink.fire('blur');
  await settle();
  assert.deepEqual(ios.requests.map(({ body }) => body.deviceId), ['SIM-1', 'SIM-1'], 'the key goes up where it went down');
});

test('Command lets go of held keys, and shortcuts with more modifiers stay with the browser', async () => {
  const { sink, requests } = typing();
  sink.fire('keydown', down('KeyB', 'b'));
  sink.fire('keydown', down('MetaLeft', 'Meta', { metaKey: true }));
  assert.equal(sink.fire('keydown', down('KeyC', 'C', { metaKey: true, shiftKey: true })), false);
  await settle();
  assert.equal(sentKeys(requests), '+5 -5');
});

test('A picture that goes away lifts the finger on its own device', async () => {
  const { requests, run, byId } = typing();
  run("globalThis.media = document.getElementById('media'); media.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 200 });"
    + "bindPreviewInteractions(media, () => ({ width: 100, height: 200 }), null)");
  const at = { button: 0, clientX: 50, clientY: 50, pointerId: 1 };
  byId('media').fire('pointerdown', at);
  run("activeDevice = 'SIM-2'; endPreviewTouch()");
  byId('media').fire('pointerup', at);
  await settle();
  assert.deepEqual(requests.map(({ body }) => [body.phase, body.deviceId]), [['down', 'SIM-1'], ['cancel', 'SIM-1']]);
});

test('The old picture does not undo a fold that has just begun', async () => {
  const { run } = loadUi(['touch-input', 'duo-fold', 'device-frame']);
  run("globalThis.duoPosture ??= 'folded'; phoneFrame.dataset.duoLive = activeDevice; globalThis.sizes = [];"
    + 'adaptFrameToDevice = (w, h) => { sizes.push(w >= h); duoPosture = w >= h ? "unfolded" : "folded"; };');
  await run<Promise<void>>('toggleDuoFold()');
  run('adaptToLivePicture(100, 200); adaptToLivePicture(200, 100); adaptToLivePicture(100, 200)');
  assert.deepEqual([...run<boolean[]>('sizes')], [true, true, false]);
});

test('The player finds packets in any split of the stream', () => {
  const { run } = loadUi(['video-player']);
  const bytes = Buffer.concat([encodePacket(1, Buffer.from([9])), encodePacket(3, Buffer.from([7, 8]))]);
  const read = run<(bytes: Buffer, step: number) => Array<[number, number[]]>>(`((bytes, step) => {
    const seen = []; const push = createPacketReader(({ type, data }) => seen.push([type, Array.from(data)]));
    for (let at = 0; at < bytes.length; at += step) push(Uint8Array.from(bytes.subarray(at, at + step)));
    return seen;
  })`);
  for (const step of [1, 5, 14, bytes.length]) assert.equal(JSON.stringify(read(bytes, step)), '[[1,[9]],[3,[7,8]]]');
});

test('Every frame takes the exact shape of the live picture', () => {
  const { run } = loadUi(['duo-fold', 'device-frame']);
  const resolve = run<(name: string, platform: string, w: number, h: number, posture?: string) => Record<string, any>>('resolveDeviceFrame');
  const cases: Array<[string, string, number, number, string]> = [
    ['iPhone 18 Pro', 'ios', 1206, 2622, 'phone'], ['iPhone 18 Pro', 'ios', 2622, 1206, 'phone'],
    ['iPad Pro 13-inch (M5)', 'ios', 2064, 2752, 'tablet'], ['iPad Pro 13-inch (M5)', 'ios', 2752, 2064, 'tablet'],
    ['Apple Watch Ultra 3 (49mm)', 'watchos', 422, 514, 'watch-ultra'], ['Apple Watch Series 11 (46mm)', 'watchos', 416, 496, 'watch'],
    ['Pixel 10 Pro', 'android', 1080, 2424, 'phone'], ['Pixel Tablet', 'android', 1600, 2560, 'tablet'],
    ['My renamed tablet', 'ios', 1640, 2360, 'tablet'],
  ];
  for (const [name, platform, w, h, form] of cases) {
    const frame = resolve(name, platform, w, h);
    assert.equal(frame.form, form, name);
    assert.ok(Math.abs(frame.screen[0] / frame.screen[1] - w / h) < 1e-9, name);
    assert.equal(Boolean(frame.landscape), w > h, name);
  }
  assert.ok(resolve('iPhone Duo', 'ios', 1398, 2034, 'folded').screen[0] < resolve('iPhone Duo', 'ios', 2852, 2006, 'unfolded').screen[0]);
});

test('The fold starts at the closed size, ends at rest and never jumps', () => {
  const { run } = loadUi(['duo-fold', 'device-frame']);
  const path = run<Array<{ transform: string }>>('foldPath(1.8)').map(({ transform }) => {
    const [, scale, shift] = /scale\(([\d.]+)\) translateX\(calc\((-?[\d.]+)/.exec(transform)!;
    return { scale: Number(scale), shift: Number(shift) };
  });
  assert.deepEqual([path[0]!.scale, path[0]!.shift], [1.8, -221]);
  assert.ok(Math.abs(path.at(-1)!.scale - 1) < 1e-9 && path.at(-1)!.shift === 0);
  for (let i = 1; i < path.length; i += 1) assert.ok(Math.abs(path[i]!.scale - path[i - 1]!.scale) < 0.12);
});

test('The pill names the action from start to end, and says when it failed', () => {
  const { run, byId } = loadUi(['agent-presence']);
  const receive = run<(activity: object) => void>('agentPresence.receive');
  const base = { platform: 'ios', deviceId: 'SIM-1' };
  const pill = byId('agent-pill');
  const text = byId('agent-pill-text');
  receive({ ...base, seq: 1, id: 'a', action: 'swipe', state: 'start', x: 0.5, y: 0.8, toX: 0.5, toY: 0.3 });
  assert.deepEqual([pill.dataset.state, text.textContent, byId('phone-frame').dataset.agent], ['active', '滑动 ↑', 'active']);
  receive({ ...base, seq: 2, id: 'a', action: 'swipe', state: 'end', ok: true });
  assert.deepEqual([pill.dataset.state, text.textContent], ['done', '滑动 ↑']);
  receive({ ...base, seq: 3, id: 'b', action: 'type', state: 'end', ok: false });
  assert.deepEqual([pill.dataset.state, text.textContent], ['failed', '输入文字失败']);
  receive({ ...base, deviceId: 'SIM-2', seq: 4, id: 'c', action: 'tap', state: 'start' });
  assert.equal(pill.dataset.state, 'failed', 'another device does not show here');
  run('agentPresence.reset()');
  assert.equal(pill.dataset.state, 'off');
});
