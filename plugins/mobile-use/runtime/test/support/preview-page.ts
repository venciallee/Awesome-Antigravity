import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';

const UI_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../src/hub/ui');

export interface PageRequest {
  path: string;
  /** The whole address, with its query. */
  url: string;
  method: string;
  headers: Record<string, string>;
}

export interface PreviewPage {
  /** Every request that the page caused: with fetch or sendBeacon, for an image, an event stream or a download. */
  readonly requests: PageRequest[];
  /** Every value that the page assigned to innerHTML. */
  readonly markup: string[];
  /** Tags of the elements inside the device screen. */
  screen(): string[];
  /** Values that the page put into localStorage or sessionStorage. */
  readonly stored: string[];
  /** The text that an element and its children show. */
  text(id: string): string;
  /** How often the page loaded itself again. */
  readonly reloads: number;
  /** Runs everything that the page repeats on a timer once. */
  tick(): Promise<void>;
  /** Tells the page about a browser event, such as `hashchange`. */
  emit(type: string): void;
  /** Runs code in the page and waits for its requests. */
  run(code: string): Promise<unknown>;
  /** Waits for a request that the page sends later. */
  settled(isExpected: (request: PageRequest) => boolean): Promise<void>;
}

type Replies = Record<string, unknown>;

/** The body of an answer that never ends, such as live video. */
const OPEN_STREAM = { getReader: () => ({ read: () => new Promise(() => {}), cancel: async () => {} }) };

const textOf = (element: any): string => [element.textContent, ...element.children.map(textOf)].join('');

/**
 * Runs the page's own scripts without a browser. The elements only remember what was set on them, which is
 * enough to see what the page sends and what it treats as HTML.
 */
export async function openPreviewPage(url: string, replies: Replies = {}, status = 200): Promise<PreviewPage> {
  const requests: PageRequest[] = [];
  const markup: string[] = [];
  const stored: string[] = [];
  const record = (address: string, method: string, headers: Record<string, string>) => {
    requests.push({ path: address.split('?')[0]!, url: address, method, headers });
  };

  const makeElement = (tag: string): any => {
    const classes = new Set<string>();
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    let html = '';
    let src = '';
    const adopt = (items: any[], isConnected: boolean) => { for (const item of items) item.isConnected = isConnected; };
    const element: any = {
      isConnected: false, tagName: tag.toUpperCase(), textContent: '', className: '', title: '', value: '', dataset: {},
      style: { setProperty() {}, getPropertyValue: () => '' },
      children: [] as any[],
      classList: {
        add: (...names: string[]) => names.forEach((name) => classes.add(name)),
        remove: (...names: string[]) => names.forEach((name) => classes.delete(name)),
        toggle: (name: string, on = !classes.has(name)) => (on ? classes.add(name) : classes.delete(name)),
        contains: (name: string) => classes.has(name),
      },
      setAttribute() {}, removeAttribute() {}, remove() {}, contains: () => false,
      addEventListener: (type: string, run: (event: unknown) => void) => {
        listeners.set(type, [...(listeners.get(type) ?? []), run]);
      },
      emit: (type: string, event = {}) => {
        for (const run of listeners.get(type) ?? []) run({ type, preventDefault() {}, stopPropagation() {}, ...event });
      },
      click: () => {
        if (tag === 'a' && element.href) record(element.href, 'GET', {});
        element.emit('click');
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 }),
      append: (...items: any[]) => { adopt(items, true); element.children.push(...items); },
      appendChild: (item: any) => { element.append(item); return item; },
      replaceChildren: (...items: any[]) => { adopt(element.children, false); adopt(items, true); element.children = items; },
      querySelector: (selector: string) => {
        const child = element.children.find((item: any) => (selector.startsWith('.')
          ? item.className.split(' ').includes(selector.slice(1))
          : item.tagName === selector.toUpperCase()));
        return child ?? (html ? makeElement('div') : null);
      },
      querySelectorAll: () => [],
      getContext: () => ({}),
      get lastElementChild() { return makeElement('div'); },
      get src() { return src; },
      set src(value: string) {
        src = String(value);
        if (tag === 'img' && src) record(src, 'GET', {});
      },
      get innerHTML() { return html; },
      set innerHTML(value: string) { html = String(value); markup.push(html); },
    };
    return element;
  };

  const elements = new Map<string, any>();
  const getElementById = (id: string) => {
    if (!elements.has(id)) elements.set(id, makeElement('div'));
    return elements.get(id);
  };
  let reloads = 0;
  const repeated: Array<() => void> = [];
  const pageListeners = new Map<string, Array<() => void>>();
  const location = Object.assign(new URL(url), { reload: () => { reloads += 1; } });
  const store = { getItem: () => null, setItem: (_: string, value: string) => { stored.push(String(value)); } };
  const window = {
    location,
    confirm: () => true,
    addEventListener: (type: string, run: () => void) => {
      pageListeners.set(type, [...(pageListeners.get(type) ?? []), run]);
    },
    history: { replaceState: (_: unknown, __: string, next: URL | string) => { location.href = String(next); } },
  };
  const context = createContext({
    window, location, crypto, URL, URLSearchParams, Blob, AbortController, Response, TextEncoder, performance,
    document: {
      documentElement: makeElement('html'), body: makeElement('body'), hidden: false, getElementById,
      createElement: makeElement, querySelector: () => makeElement('div'), querySelectorAll: () => [], addEventListener() {},
    },
    navigator: {
      language: 'en',
      sendBeacon: (path: string) => { record(path, 'POST', {}); return true; },
    },
    localStorage: store,
    sessionStorage: store,
    fetch: async (path: string, options: { method?: string; headers?: Record<string, string> } = {}) => {
      record(path, options.method ?? 'GET', Object.fromEntries(new Headers(options.headers)));
      const reply = replies[path.split('?')[0]!] ?? (options.method === 'POST' ? replies.POST : undefined) ?? { ok: true };
      const isRefusal = (reply as { code?: string }).code === 'PAGE_KEY_REQUIRED';
      const code = isRefusal ? 403 : options.method === 'POST' ? status : 200;
      const response = { ok: code < 400, status: code, json: async () => structuredClone(reply), body: OPEN_STREAM };
      return { ...response, clone: () => response };
    },
    EventSource: class {
      constructor(address: string) { record(address, 'GET', {}); }
      addEventListener() {}
      close() {}
    },
    console: { info() {}, warn() {}, error: console.error },
    setTimeout: (run: () => void, ms = 0) => setTimeout(run, ms).unref(),
    clearTimeout,
    setInterval: (run: () => void) => repeated.push(run),
    clearInterval() {},
  });
  const html = readFileSync(join(UI_DIR, 'index.html'), 'utf8');
  for (const [, src] of html.matchAll(/<script src="\/ui\/([^"]+)"/g)) {
    runInContext(readFileSync(join(UI_DIR, src!), 'utf8'), context, { filename: src });
  }
  const settle = (): Promise<unknown> => new Promise((done) => setTimeout(done, 30));
  await settle();
  return {
    requests, markup, stored,
    get reloads() { return reloads; },
    async tick() {
      for (const run of repeated) run();
      await settle();
    },
    emit: (type) => { for (const run of pageListeners.get(type) ?? []) run(); },
    screen: () => getElementById('phone-screen').children.map((item: any) => item.tagName),
    text: (id) => textOf(getElementById(id)),
    async run(code) {
      // The page's own timers do not keep the test process running.
      const wait = setInterval(() => {}, 1000);
      try {
        const result = await runInContext(code, context);
        await settle();
        return result;
      } finally {
        clearInterval(wait);
      }
    },
    async settled(isExpected) {
      for (let tries = 0; tries < 50 && !requests.some(isExpected); tries++) await settle();
    },
  };
}
