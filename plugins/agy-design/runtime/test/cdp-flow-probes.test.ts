import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import {
  buildDomAuditScript,
  buildFlowStateMachineAuditScript,
  evaluateFlowStateMachinePayload,
} from '../src/eval/cdp-probes.ts';
import type { RawFlowStateMachinePayload } from '../src/eval/cdp-probes.ts';
import type { BoardEntry } from '../src/types.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..', '..');
const FIXTURES_DIR = resolve(PLUGIN_ROOT, 'evals', 'fixtures');

function makeBoard(overrides: Partial<BoardEntry> = {}): BoardEntry {
  return {
    id: 'linear-triage',
    label: '01 Linear Triage',
    file: 'boards/linear-triage.html',
    platform: 'web',
    renderMode: 'shadow-static',
    x: 0,
    y: 0,
    w: 1280,
    h: 800,
    contentHash: 'flow-01',
    ...overrides,
  };
}

interface MockRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface MockEvent {
  type: string;
  key?: string;
  code?: string;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented: boolean;
  preventDefault(): void;
}

class MockKeyboardEvent implements MockEvent {
  type: string;
  key: string;
  code: string;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented = false;
  constructor(type: string, init: { key?: string; code?: string; bubbles?: boolean; cancelable?: boolean } = {}) {
    this.type = type;
    this.key = init.key ?? '';
    this.code = init.code ?? '';
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = Boolean(init.cancelable);
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

type EventListenerFn = (ev: MockEvent) => void;

function matchesSimpleSelector(el: MockElement, simple: string): boolean {
  let rest = simple.trim();
  if (!rest) return false;
  if (rest === '*') return true;

  // Optional leading tag name
  const tagMatch = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(rest);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }

  while (rest.length > 0) {
    if (rest.startsWith('#')) {
      const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m) return false;
      if (el.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith('.')) {
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m) return false;
      const classes = el.className.split(/\s+/).filter(Boolean);
      if (!classes.includes(m[1]!)) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith('[')) {
      const m = /^\[([a-zA-Z0-9_-]+)(?:(\*=|=)["']?([^"'\]]*)["']?)?\]/.exec(rest);
      if (!m) return false;
      const attrName = m[1]!;
      const op = m[2];
      const expected = m[3] ?? '';
      const actual = el.getAttribute(attrName);
      if (actual === null) return false;
      if (op === '=' && actual !== expected) return false;
      if (op === '*=' && !actual.includes(expected)) return false;
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

function matchesSelector(el: MockElement, selectorList: string): boolean {
  const selectors = selectorList
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const sel of selectors) {
    const parts = sel.split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    if (!matchesSimpleSelector(el, parts[parts.length - 1]!)) continue;
    let cur: MockElement | null = el.parentElement;
    let idx = parts.length - 2;
    while (idx >= 0 && cur) {
      if (matchesSimpleSelector(cur, parts[idx]!)) {
        idx -= 1;
      }
      cur = cur.parentElement;
    }
    if (idx < 0) return true;
  }
  return false;
}

class MockElement {
  tagName: string;
  id: string;
  className: string;
  parentElement: MockElement | null = null;
  children: MockElement[] = [];
  attrs: Record<string, string>;
  styles: Record<string, string>;
  rect: MockRect;
  hidden: boolean;
  disabled: boolean;
  open: boolean;
  isConnected = true;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  ownerDoc: MockDocument | null = null;
  private listeners = new Map<string, Set<EventListenerFn>>();

  constructor(
    tagName: string,
    opts: {
      id?: string;
      className?: string;
      attrs?: Record<string, string>;
      styles?: Record<string, string>;
      rect?: { left: number; top: number; width: number; height: number };
      hidden?: boolean;
      disabled?: boolean;
      open?: boolean;
      scrollTop?: number;
      scrollHeight?: number;
      clientHeight?: number;
    } = {},
  ) {
    this.tagName = tagName.toUpperCase();
    this.id = opts.id ?? '';
    this.className = opts.className ?? '';
    this.attrs = { ...(opts.attrs ?? {}) };
    if (this.id) this.attrs['id'] = this.id;
    this.styles = {
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      position: 'static',
      pointerEvents: 'auto',
      ...(opts.styles ?? {}),
    };
    const r = opts.rect ?? { left: 20, top: 20, width: 140, height: 40 };
    this.rect = { ...r, right: r.left + r.width, bottom: r.top + r.height };
    this.hidden = Boolean(opts.hidden);
    this.disabled = Boolean(opts.disabled);
    this.open = Boolean(opts.open);
    this.scrollTop = opts.scrollTop ?? 0;
    this.scrollHeight = opts.scrollHeight ?? r.height;
    this.clientHeight = opts.clientHeight ?? r.height;
  }

  appendChild(child: MockElement): MockElement {
    child.parentElement = this;
    child.setOwnerDoc(this.ownerDoc);
    this.children.push(child);
    return child;
  }

  setOwnerDoc(doc: MockDocument | null): void {
    this.ownerDoc = doc;
    for (const c of this.children) c.setOwnerDoc(doc);
  }

  getAttribute(name: string): string | null {
    if (name === 'id' && this.id) return this.id;
    if (name === 'hidden' && this.hidden) return '';
    if (name === 'open' && this.open) return '';
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name]! : null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
    if (name === 'id') this.id = value;
    if (name === 'hidden') this.hidden = true;
    if (name === 'open') this.open = true;
  }

  removeAttribute(name: string): void {
    delete this.attrs[name];
    if (name === 'hidden') this.hidden = false;
    if (name === 'open') this.open = false;
  }

  getBoundingClientRect(): MockRect {
    return this.rect;
  }

  contains(other: MockElement | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  matches(selector: string): boolean {
    return matchesSelector(this, selector);
  }

  querySelectorAll(selector: string): MockElement[] {
    const out: MockElement[] = [];
    const visit = (node: MockElement): void => {
      for (const child of node.children) {
        if (matchesSelector(child, selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  addEventListener(type: string, fn: EventListenerFn): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: EventListenerFn): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(ev: MockEvent): boolean {
    const set = this.listeners.get(ev.type);
    if (set) {
      for (const fn of Array.from(set)) fn(ev);
    }
    if (ev.bubbles) {
      if (this.parentElement) {
        this.parentElement.dispatchEvent(ev);
      } else if (this.ownerDoc) {
        this.ownerDoc.dispatchEvent(ev);
      }
    }
    return !ev.defaultPrevented;
  }

  click(): void {
    const ev: MockEvent = {
      type: 'click',
      bubbles: true,
      cancelable: true,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    this.dispatchEvent(ev);
  }
}

class MockDocument {
  documentElement: MockElement;
  body: MockElement;
  scrollingElement: MockElement;
  private listeners = new Map<string, Set<EventListenerFn>>();
  private windowRef: MockWindow | null = null;

  constructor(opts: { htmlAttrs?: Record<string, string>; bodyAttrs?: Record<string, string> } = {}) {
    this.documentElement = new MockElement('html', {
      attrs: opts.htmlAttrs,
      rect: { left: 0, top: 0, width: 1280, height: 800 },
    });
    this.body = new MockElement('body', {
      attrs: opts.bodyAttrs,
      rect: { left: 0, top: 0, width: 1280, height: 800 },
    });
    this.documentElement.setOwnerDoc(this);
    this.documentElement.appendChild(this.body);
    this.scrollingElement = this.documentElement;
  }

  bindWindow(win: MockWindow): void {
    this.windowRef = win;
  }

  querySelectorAll(selector: string): MockElement[] {
    const out: MockElement[] = [];
    if (matchesSelector(this.documentElement, selector)) out.push(this.documentElement);
    out.push(...this.documentElement.querySelectorAll(selector));
    return out;
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  getElementById(id: string): MockElement | null {
    return this.querySelector(`#${id}`);
  }

  addEventListener(type: string, fn: EventListenerFn): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: EventListenerFn): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(ev: MockEvent): boolean {
    const set = this.listeners.get(ev.type);
    if (set) {
      for (const fn of Array.from(set)) fn(ev);
    }
    if (ev.bubbles && this.windowRef) {
      this.windowRef.dispatchEvent(ev);
    }
    return !ev.defaultPrevented;
  }
}

class MockWindow {
  scrollY: number;
  private listeners = new Map<string, Set<EventListenerFn>>();

  constructor(initialScrollY = 0) {
    this.scrollY = initialScrollY;
  }

  scrollTo(_x: number, y: number): void {
    this.scrollY = y;
  }

  addEventListener(type: string, fn: EventListenerFn): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: EventListenerFn): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(ev: MockEvent): boolean {
    const set = this.listeners.get(ev.type);
    if (set) {
      for (const fn of Array.from(set)) fn(ev);
    }
    return !ev.defaultPrevented;
  }
}

function runFlowScriptInVm(
  board: BoardEntry,
  doc: MockDocument,
  win = new MockWindow(0),
): RawFlowStateMachinePayload {
  doc.bindWindow(win);
  const script = buildFlowStateMachineAuditScript(board);
  return runInNewContext(script, {
    Element: MockElement,
    KeyboardEvent: MockKeyboardEvent,
    getComputedStyle: (el: MockElement) => el.styles,
    document: doc,
    window: win,
  }) as RawFlowStateMachinePayload;
}

describe('CDP Interactive Flow State-Machine Probes (Leap 2)', () => {
  it('generates syntactically valid JS via new Function across web/ios/android and skips 00-ue-spec-sheet', () => {
    for (const platform of ['web', 'ios', 'android'] as const) {
      const board = makeBoard({ id: `board-${platform}`, platform });
      const js = buildFlowStateMachineAuditScript(board);
      assert.doesNotThrow(
        () => new Function(`return ${js};`),
        `buildFlowStateMachineAuditScript(${platform}) must compile as valid JS`,
      );
    }

    const specBoard = makeBoard({ id: '00-ue-spec-sheet', file: 'boards/00-ue-spec-sheet.html' });
    const specRes = runFlowScriptInVm(specBoard, new MockDocument());
    assert.equal(specRes.findings.length, 0);
    assert.equal(specRes.fiveStateAudit.declared, false);
  });

  it('catches broken Escape dismiss (FLOW-CDP-ESC-01) on trigger-opened Side Peek and already-open dialog', () => {
    const board = makeBoard();

    // Case 1: Trigger opens Side Peek drawer, but no Escape handler closes it
    const doc1 = new MockDocument();
    const list1 = doc1.body.appendChild(
      new MockElement('main', {
        className: 'list-pane',
        rect: { left: 0, top: 0, width: 900, height: 800 },
        scrollTop: 280,
        scrollHeight: 1600,
        clientHeight: 800,
      }),
    );
    const trigger1 = list1.appendChild(
      new MockElement('button', {
        attrs: { 'data-action': 'open-peek', 'data-ue-id': 'btn-open-peek' },
        rect: { left: 40, top: 120, width: 120, height: 36 },
      }),
    );
    const peek1 = doc1.body.appendChild(
      new MockElement('aside', {
        className: 'peek-pane',
        attrs: { 'data-ue-id': 'drawer-peek' },
        styles: { position: 'fixed' },
        rect: { left: 920, top: 0, width: 360, height: 800 },
        hidden: true,
      }),
    );
    trigger1.addEventListener('click', () => {
      peek1.hidden = false;
    });

    const payload1 = runFlowScriptInVm(board, doc1);
    assert.ok(
      payload1.findings.some((f) => f.id === 'FLOW-CDP-ESC-01' && f.ueId === 'drawer-peek'),
      `Expected FLOW-CDP-ESC-01 on broken peek dismiss, got: ${JSON.stringify(payload1.findings)}`,
    );
    const evaluated1 = evaluateFlowStateMachinePayload(board, payload1);
    assert.ok(evaluated1.some((f) => f.id === 'FLOW-CDP-ESC-01' && f.boardId === board.id && f.layer === 3));

    // Case 2: Already-open [role="dialog"] ignores Escape
    const doc2 = new MockDocument();
    doc2.body.appendChild(
      new MockElement('div', {
        attrs: { role: 'dialog', 'aria-modal': 'true', 'data-ue-id': 'stuck-modal' },
        styles: { position: 'fixed' },
        rect: { left: 320, top: 180, width: 640, height: 420 },
      }),
    );
    const payload2 = runFlowScriptInVm(board, doc2);
    assert.ok(
      payload2.findings.some((f) => f.id === 'FLOW-CDP-ESC-01' && f.ueId === 'stuck-modal'),
      `Expected FLOW-CDP-ESC-01 on stuck modal, got: ${JSON.stringify(payload2.findings)}`,
    );
  });

  it('catches scroll loss > 8px (FLOW-CDP-SCROLL-01) and allows drift <= 8px', () => {
    const board = makeBoard();

    const buildScrollScenario = (listDriftPx: number, winDriftPx: number): RawFlowStateMachinePayload => {
      const doc = new MockDocument();
      const win = new MockWindow(240);
      const list = doc.body.appendChild(
        new MockElement('main', {
          className: 'list-pane',
          rect: { left: 0, top: 0, width: 900, height: 800 },
          scrollTop: 360,
          scrollHeight: 2000,
          clientHeight: 800,
        }),
      );
      const trigger = list.appendChild(
        new MockElement('button', {
          attrs: { 'data-action': 'open-drawer', 'data-ue-id': 'btn-drawer' },
          rect: { left: 40, top: 100, width: 120, height: 36 },
        }),
      );
      const drawer = doc.body.appendChild(
        new MockElement('aside', {
          attrs: { 'data-role': 'drawer', 'data-ue-id': 'issue-drawer' },
          styles: { position: 'fixed' },
          rect: { left: 900, top: 0, width: 380, height: 800 },
          hidden: true,
        }),
      );
      trigger.addEventListener('click', () => {
        drawer.hidden = false;
      });
      doc.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape' && !drawer.hidden) {
          drawer.hidden = true;
          list.scrollTop = Math.max(0, list.scrollTop - listDriftPx);
          win.scrollY = Math.max(0, win.scrollY - winDriftPx);
        }
      });
      return runFlowScriptInVm(board, doc, win);
    };

    // Drift 360px on list container -> FLOW-CDP-SCROLL-01
    const resetListPayload = buildScrollScenario(360, 0);
    assert.ok(
      resetListPayload.findings.some((f) => f.id === 'FLOW-CDP-SCROLL-01'),
      `Expected FLOW-CDP-SCROLL-01 on 360px list reset, got: ${JSON.stringify(resetListPayload.findings)}`,
    );
    assert.equal(resetListPayload.findings.some((f) => f.id === 'FLOW-CDP-ESC-01'), false);

    // Drift 9px on window.scrollY -> FLOW-CDP-SCROLL-01
    const winDrift9 = buildScrollScenario(0, 9);
    assert.ok(winDrift9.findings.some((f) => f.id === 'FLOW-CDP-SCROLL-01'));

    // Boundary: exact 8px drift -> PASS (0 findings)
    const drift8 = buildScrollScenario(8, 0);
    assert.equal(drift8.findings.length, 0, `Expected 0 findings at 8px drift boundary, got: ${JSON.stringify(drift8.findings)}`);
  });

  it('catches missing/undersized empty & error recovery CTAs and blocking toast overlaps (FLOW-CDP-STATE-01)', () => {
    const board = makeBoard();

    // 1. Dead-end empty state with no recovery CTA + error state with tiny 16x16px button
    const doc1 = new MockDocument();
    doc1.body.appendChild(
      new MockElement('section', {
        attrs: { 'data-state': 'empty', 'data-ue-id': 'empty-dead-end' },
        rect: { left: 40, top: 40, width: 600, height: 220 },
      }),
    );
    const errPanel = doc1.body.appendChild(
      new MockElement('section', {
        attrs: { 'data-state': 'error', 'data-ue-id': 'err-tiny-cta' },
        rect: { left: 40, top: 300, width: 600, height: 220 },
      }),
    );
    errPanel.appendChild(
      new MockElement('button', {
        attrs: { 'data-ue-id': 'tiny-retry' },
        rect: { left: 60, top: 420, width: 16, height: 16 },
      }),
    );

    const payload1 = runFlowScriptInVm(board, doc1);
    const stateFindings1 = payload1.findings.filter((f) => f.id === 'FLOW-CDP-STATE-01');
    assert.equal(stateFindings1.length, 2, `Expected 2 FLOW-CDP-STATE-01 findings, got: ${JSON.stringify(stateFindings1)}`);
    assert.ok(stateFindings1.some((f) => f.ueId === 'empty-dead-end' && /missing visible recovery CTA/i.test(f.message)));
    assert.ok(stateFindings1.some((f) => f.ueId === 'err-tiny-cta' && /16x16px < 24x24px/i.test(f.message)));

    // 2. Blocking .toast-bar overlapping primary header and CTA
    const doc2 = new MockDocument();
    const hdr = doc2.body.appendChild(
      new MockElement('header', {
        className: 'list-hdr',
        attrs: { 'data-ue-id': 'primary-hdr' },
        rect: { left: 0, top: 0, width: 1280, height: 64 },
      }),
    );
    hdr.appendChild(
      new MockElement('button', {
        className: 'btn-primary',
        attrs: { 'data-ue-id': 'primary-cta' },
        rect: { left: 1080, top: 12, width: 140, height: 40 },
      }),
    );
    doc2.body.appendChild(
      new MockElement('div', {
        className: 'toast-bar',
        attrs: { role: 'status', 'data-ue-id': 'blocking-toast' },
        styles: { position: 'fixed' },
        rect: { left: 960, top: 8, width: 280, height: 48 },
      }),
    );

    const payload2 = runFlowScriptInVm(board, doc2);
    assert.ok(
      payload2.findings.some((f) => f.id === 'FLOW-CDP-STATE-01' && f.ueId === 'blocking-toast' && /occludes primary/i.test(f.message)),
      `Expected FLOW-CDP-STATE-01 for blocking toast, got: ${JSON.stringify(payload2.findings)}`,
    );
  });

  it('catches incomplete 5-state lifecycle contracts (FLOW-CDP-STATE-01) and unreachable switch states', () => {
    const board = makeBoard({ id: 'p9-incomplete' });
    const doc = new MockDocument();
    const main = doc.body.appendChild(
      new MockElement('main', {
        attrs: { 'data-flow-contract': '5-state', 'data-ue-id': 'five-root' },
        rect: { left: 0, top: 0, width: 1280, height: 800 },
      }),
    );
    main.appendChild(
      new MockElement('article', {
        attrs: { 'data-state': 'ideal', 'data-ue-id': 'st-ideal' },
        rect: { left: 20, top: 60, width: 320, height: 180 },
      }),
    );
    const emptyCard = main.appendChild(
      new MockElement('article', {
        attrs: { 'data-state': 'empty', 'data-ue-id': 'st-empty' },
        rect: { left: 360, top: 60, width: 320, height: 180 },
      }),
    );
    emptyCard.appendChild(
      new MockElement('button', {
        rect: { left: 380, top: 180, width: 140, height: 40 },
      }),
    );
    main.appendChild(
      new MockElement('article', {
        attrs: { 'data-state': 'loading', 'data-ue-id': 'st-loading' },
        rect: { left: 700, top: 60, width: 320, height: 180 },
      }),
    );
    // Broken dead switch for 'error' (clicking does not render [data-state="error"])
    main.appendChild(
      new MockElement('button', {
        attrs: { 'data-target-state': 'error', 'data-ue-id': 'dead-switch-err' },
        rect: { left: 20, top: 10, width: 90, height: 32 },
      }),
    );

    const payload = runFlowScriptInVm(board, doc);
    assert.equal(payload.fiveStateAudit.declared, true);
    assert.deepEqual(Array.from(payload.fiveStateAudit.missingStates), ['calibrating', 'error']);
    assert.ok(
      payload.findings.some(
        (f) => f.id === 'FLOW-CDP-STATE-01' && f.message.includes('calibrating') && f.message.includes('error'),
      ),
      `Expected missing [calibrating, error], got: ${JSON.stringify(payload.findings)}`,
    );
  });

  it('passes clean Linear/Notion Side Peek and P9 5-state mock DOMs with 0 findings', () => {
    const board = makeBoard({ id: 'clean-linear-p9' });

    // 1. Clean interactive Linear/Notion Side Peek + non-blocking bottom toast + preserved scroll
    const linearDoc = new MockDocument();
    const linearWin = new MockWindow(180);
    const hdr = linearDoc.body.appendChild(
      new MockElement('header', {
        className: 'list-hdr',
        attrs: { 'data-ue-id': 'lin-hdr' },
        rect: { left: 232, top: 0, width: 1048, height: 56 },
      }),
    );
    hdr.appendChild(
      new MockElement('button', {
        className: 'btn-primary',
        attrs: { 'data-ue-id': 'lin-new-issue' },
        rect: { left: 1120, top: 10, width: 120, height: 36 },
      }),
    );
    const list = linearDoc.body.appendChild(
      new MockElement('main', {
        className: 'list-pane',
        attrs: { 'data-ue-id': 'lin-list' },
        rect: { left: 232, top: 56, width: 688, height: 744 },
        scrollTop: 420,
        scrollHeight: 1800,
        clientHeight: 744,
      }),
    );
    const openPeekBtn = list.appendChild(
      new MockElement('button', {
        attrs: { 'data-action': 'open-peek', 'data-ue-id': 'lin-open-peek' },
        rect: { left: 260, top: 120, width: 96, height: 32 },
      }),
    );
    const peek = linearDoc.body.appendChild(
      new MockElement('aside', {
        className: 'peek-pane',
        attrs: { 'data-ue-id': 'lin-peek' },
        styles: { position: 'fixed' },
        rect: { left: 920, top: 0, width: 360, height: 800 },
        hidden: true,
      }),
    );
    openPeekBtn.addEventListener('click', () => {
      peek.hidden = false;
    });
    linearDoc.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !peek.hidden) {
        peek.hidden = true;
        ev.preventDefault();
      }
    });
    const toast = linearDoc.body.appendChild(
      new MockElement('div', {
        className: 'toast-bar',
        attrs: { role: 'status', 'data-ue-id': 'lin-toast' },
        styles: { position: 'fixed' },
        rect: { left: 24, top: 736, width: 290, height: 44 },
      }),
    );
    toast.appendChild(
      new MockElement('button', {
        attrs: { 'data-action': 'undo', 'data-ue-id': 'lin-toast-undo' },
        rect: { left: 230, top: 742, width: 72, height: 32 },
      }),
    );

    const linearPayload = runFlowScriptInVm(board, linearDoc, linearWin);
    assert.equal(linearPayload.overlayChecks.length, 1);
    assert.equal(linearPayload.overlayChecks[0]?.closedOnEscape, true);
    assert.equal(linearPayload.overlayChecks[0]?.scrollDriftPx, 0);
    assert.equal(linearPayload.findings.length, 0, `Clean Linear Side Peek must have 0 findings, got: ${JSON.stringify(linearPayload.findings)}`);
    assert.equal(evaluateFlowStateMachinePayload(board, linearPayload).length, 0);

    // 2. Clean interactive tabbed P9 5-state contract (1 rendered + 4 reachable via switch controls)
    const fiveDoc = new MockDocument();
    const shell = fiveDoc.body.appendChild(
      new MockElement('main', {
        attrs: { 'data-flow-contract': '5-state', 'data-ue-id': 'p9-tabs-root' },
        rect: { left: 0, top: 0, width: 1280, height: 800 },
      }),
    );
    const states = ['ideal', 'empty', 'calibrating', 'loading', 'error'] as const;
    const panels = new Map<string, MockElement>();
    for (const s of states) {
      const panel = shell.appendChild(
        new MockElement('section', {
          attrs: { 'data-state': s, 'data-ue-id': `panel-${s}` },
          rect: { left: 40, top: 100, width: 900, height: 320 },
          hidden: s !== 'ideal',
        }),
      );
      if (s === 'empty' || s === 'error') {
        panel.appendChild(
          new MockElement('button', {
            attrs: { 'data-action': s === 'empty' ? 'connect-stream' : 'retry-sync', 'data-ue-id': `cta-${s}` },
            rect: { left: 60, top: 340, width: 148, height: 40 },
          }),
        );
      }
      panels.set(s, panel);
    }
    const switchTo = (target: string): void => {
      for (const [k, p] of panels.entries()) {
        p.hidden = k !== target;
      }
    };
    for (let i = 0; i < states.length; i += 1) {
      const s = states[i]!;
      const btn = shell.appendChild(
        new MockElement('button', {
          attrs:
            i % 2 === 0
              ? { 'data-target-state': s, 'data-ue-id': `tab-${s}` }
              : { 'data-action': `switch-state-${s}`, 'data-ue-id': `tab-${s}` },
          rect: { left: 40 + i * 120, top: 24, width: 108, height: 36 },
        }),
      );
      btn.addEventListener('click', () => switchTo(s));
    }

    const fivePayload = runFlowScriptInVm(board, fiveDoc);
    assert.equal(fivePayload.fiveStateAudit.declared, true);
    assert.deepEqual(Array.from(fivePayload.fiveStateAudit.renderedStates), ['ideal']);
    assert.deepEqual(Array.from(fivePayload.fiveStateAudit.reachableViaControlStates), [
      'empty',
      'calibrating',
      'loading',
      'error',
    ]);
    assert.deepEqual(Array.from(fivePayload.fiveStateAudit.missingStates), []);
    assert.equal(fivePayload.findings.length, 0, `Clean 5-state tabbed board must have 0 findings, got: ${JSON.stringify(fivePayload.findings)}`);
    assert.equal(evaluateFlowStateMachinePayload(board, fivePayload).length, 0);

    // 2b. Clean static docked Linear Side Peek (mirrors gold-linear-command-flow.html -> 0 false positives)
    const staticLinearDoc = new MockDocument();
    staticLinearDoc.body.appendChild(
      new MockElement('header', {
        className: 'list-hdr',
        attrs: { 'data-ue-id': 'lin-list-hdr' },
        rect: { left: 232, top: 0, width: 688, height: 56 },
      }),
    );
    staticLinearDoc.body.appendChild(
      new MockElement('aside', {
        className: 'peek-pane',
        attrs: { 'aria-label': 'Side peek details', 'data-ue-id': 'lin-peek' },
        styles: { position: 'static' },
        rect: { left: 920, top: 0, width: 360, height: 800 },
      }),
    );
    const staticToast = staticLinearDoc.body.appendChild(
      new MockElement('div', {
        className: 'toast-bar',
        attrs: { role: 'status', 'data-ue-id': 'lin-toast' },
        styles: { position: 'fixed' },
        rect: { left: 24, top: 736, width: 290, height: 44 },
      }),
    );
    staticToast.appendChild(
      new MockElement('button', {
        className: 'toast-undo',
        attrs: { 'data-action': 'undo', 'data-ue-id': 'lin-toast-undo' },
        rect: { left: 224, top: 742, width: 76, height: 32 },
      }),
    );
    const staticLinearPayload = runFlowScriptInVm(board, staticLinearDoc);
    assert.equal(staticLinearPayload.findings.length, 0, `Static docked .peek-pane must have 0 findings, got: ${JSON.stringify(staticLinearPayload.findings)}`);

    // 3. Actionable empty state with exempt calibrating & locked sibling cards (0 false positives)
    const emptyDoc = new MockDocument();
    const heroEmpty = emptyDoc.body.appendChild(
      new MockElement('section', {
        attrs: { 'data-state': 'empty', 'data-ue-id': 'hero-empty' },
        rect: { left: 40, top: 80, width: 960, height: 280 },
      }),
    );
    heroEmpty.appendChild(
      new MockElement('button', {
        attrs: { 'data-action': 'connect-account', 'data-ue-id': 'cta-connect' },
        rect: { left: 420, top: 290, width: 160, height: 44 },
      }),
    );
    emptyDoc.body.appendChild(
      new MockElement('article', {
        attrs: { 'data-state': 'empty', 'data-empty-reason': 'calibrating', 'data-ue-id': 'card-cal' },
        rect: { left: 40, top: 400, width: 300, height: 140 },
      }),
    );
    emptyDoc.body.appendChild(
      new MockElement('article', {
        attrs: { 'data-state': 'empty', 'data-empty-reason': 'locked', 'data-ue-id': 'card-locked' },
        rect: { left: 360, top: 400, width: 300, height: 140 },
      }),
    );
    const emptyPayload = runFlowScriptInVm(board, emptyDoc);
    assert.equal(emptyPayload.findings.length, 0, `Exempt calibrating/locked empty cards must have 0 findings, got: ${JSON.stringify(emptyPayload.findings)}`);
  });

  it('evaluateFlowStateMachinePayload honors custom thresholds and deduplicates findings deterministically', () => {
    const board = makeBoard({ id: 'eval-pure-unit' });
    const synthetic: RawFlowStateMachinePayload = {
      overlayChecks: [
        {
          surfaceUeId: 'peek-1',
          surfaceSelector: '.peek-pane',
          openedByTrigger: true,
          wasInitiallyOpen: false,
          closedOnEscape: true,
          escapeHandled: true,
          windowScrollBefore: 100,
          windowScrollAfter: 106,
          listScrollBefore: 0,
          listScrollAfter: 0,
          scrollDriftPx: 6,
        },
      ],
      edgeStateChecks: [
        {
          state: 'error',
          ueId: 'err-box',
          hasRecoveryCta: true,
          ctaWidth: 28,
          ctaHeight: 28,
          ctaClickable: true,
        },
      ],
      feedbackOverlaps: [],
      fiveStateAudit: {
        declared: false,
        requiredStates: ['ideal', 'empty', 'calibrating', 'loading', 'error'],
        renderedStates: [],
        reachableViaControlStates: [],
        missingStates: [],
      },
      findings: [],
    };

    // Default thresholds (8px drift, 24px CTA) -> 0 findings
    assert.equal(evaluateFlowStateMachinePayload(board, synthetic).length, 0);

    // Stricter thresholds (4px drift, 32px CTA) -> catches both FLOW-CDP-SCROLL-01 and FLOW-CDP-STATE-01
    const strict = evaluateFlowStateMachinePayload(board, synthetic, {
      maxScrollDriftPx: 4,
      minRecoveryCtaPx: 32,
    });
    const ids = new Set(strict.map((f) => f.id));
    assert.ok(ids.has('FLOW-CDP-SCROLL-01'));
    assert.ok(ids.has('FLOW-CDP-STATE-01'));
  });
  it('preserves buildDomAuditScript compatibility and compiles cleanly across all 18 Gold fixture metadata entries', () => {
    const goldFiles = readdirSync(FIXTURES_DIR)
      .filter((f) => f.startsWith('gold-') && f.endsWith('.html'))
      .sort();
    assert.equal(goldFiles.length, 18, 'Expected 18 Gold benchmark fixtures');
    for (const file of goldFiles) {
      const id = file.replace(/\.html$/, '');
      const platform = file.includes('-ios-')
        ? 'ios'
        : file.includes('-android-')
          ? 'android'
          : file.includes('-miniprogram')
            ? 'miniprogram'
            : file.includes('-deck-')
              ? 'deck'
              : 'web';
      const board = makeBoard({ id, file: `boards/${file}`, platform });
      const domJs = buildDomAuditScript(board, [], []);
      const flowJs = buildFlowStateMachineAuditScript(board);
      assert.doesNotThrow(() => new Function(`return ${domJs};`), `buildDomAuditScript must parse for ${file}`);
      assert.doesNotThrow(() => new Function(`return ${flowJs};`), `buildFlowStateMachineAuditScript must parse for ${file}`);
    }
  });
});
