import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';

const UI_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../src/hub/ui');

export interface PageRequest {
  path: string;
  method: string;
  headers: Record<string, string>;
}

export interface PreviewPage {
  /** Every request that the page sent with fetch or sendBeacon. */
  readonly requests: PageRequest[];
  /** Every value that the page assigned to innerHTML. */
  readonly markup: string[];
  /** Tags of the elements inside the device screen. */
  screen(): string[];
  /** Values that the page put into localStorage or sessionStorage. */
  readonly stored: string[];
  /** The text that an element and its children show. */
  text(id: string): string;
  /** Runs code in the page and waits for its requests. */
  run(code: string): Promise<unknown>;
  /** Waits for a request that the page sends later. */
  settled(isExpected: (request: PageRequest) => boolean): Promise<void>;
}

type Replies = Record<string, unknown>;

const textOf = (element: any): string => [element.textContent, ...element.children.map(textOf)].join('');

/**
 * Runs the page's own scripts without a browser. The elements only remember what was set on them, which is
 * enough to see what the page sends and what it treats as HTML.
 */
export async function openPreviewPage(url: string, replies: Replies = {}, status = 200): Promise<PreviewPage> {
  const requests: PageRequest[] = [];
  const markup: string[] = [];
  const stored: string[] = [];

  const makeElement = (tag: string): any => {
    const classes = new Set<string>();
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    let html = '';
    const element: any = {
      tagName: tag.toUpperCase(), textContent: '', className: '', title: '', value: '', dataset: {},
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
      click: () => element.emit('click'),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 }),
      append: (...items: any[]) => { element.children.push(...items); },
      appendChild: (item: any) => { element.children.push(item); return item; },
      replaceChildren: (...items: any[]) => { element.children = items; },
      querySelector: (selector: string) => {
        const child = element.children.find((item: any) => item.tagName === selector.toUpperCase());
        return child ?? (html ? makeElement('div') : null);
      },
      querySelectorAll: () => [],
      get lastElementChild() { return makeElement('div'); },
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
  const location = new URL(url);
  const store = { getItem: () => null, setItem: (_: string, value: string) => { stored.push(String(value)); } };
  const record = (path: string, method: string, headers: Record<string, string>) => {
    requests.push({ path: path.split('?')[0]!, method, headers });
  };
  const window = {
    location,
    confirm: () => true,
    addEventListener() {},
    history: { replaceState: (_: unknown, __: string, next: URL | string) => { location.href = String(next); } },
  };
  const context = createContext({
    window, location, crypto, URL, URLSearchParams, Blob, AbortController,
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
      const code = options.method === 'POST' ? status : 200;
      const response = { ok: code < 400, status: code, json: async () => structuredClone(reply) };
      return { ...response, clone: () => response };
    },
    EventSource: class { addEventListener() {} close() {} },
    console: { info() {}, warn() {}, error: console.error },
    setTimeout: (run: () => void, ms = 0) => setTimeout(run, ms).unref(),
    clearTimeout,
    setInterval: () => 0,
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
    screen: () => getElementById('phone-screen').children.map((item: any) => item.tagName),
    text: (id) => textOf(getElementById(id)),
    async run(code) {
      const result = await runInContext(code, context);
      await settle();
      return result;
    },
    async settled(isExpected) {
      for (let tries = 0; tries < 50 && !requests.some(isExpected); tries++) await settle();
    },
  };
}
