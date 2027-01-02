import {flowSnapshot,type FlowSnapshot} from './reflow-study.ts';
import { readInContext } from './reading-context.ts';
import { checkLiveRoles, type ControlEmphasis } from './role-states.ts';
import { rowChanges, sampleRows } from './row-changes.ts';
import { frameFindings } from './frame-facts.ts';
import { visibleBounds } from './geometry.ts';
import { measureMobileText } from './mobile-text.ts';
import { localElement } from '../shared/lookup.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RawCdpClient } from '../export/cdp.ts';
import type { EvalFinding } from './static-probes.ts';

// Observe before any reachability scroll. A below-fold control can still be
// correct for a reading flow. Keep this separate from blocking defects.
export function entryVisibility(root: HTMLElement, lookup: typeof localElement, declared?: string, requireControl = false) {
  const selector = 'button,a[href],input,select,textarea,[role=button],[role=tab],[role=radio],[data-action]';
  const available = (item: HTMLElement) =>
    item.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    !item.closest(':disabled,[inert],[aria-disabled=true]');
  const el = declared
    ? lookup(root, declared)
    : Array.from(root.querySelectorAll<HTMLElement>(
        `[data-composition="action"]:is(${selector}), [data-composition="action"] :is(${selector})`,
      )).find(available);
  if (!el && !declared) return undefined;
  const source = declared ? 'journey' : 'landmark';
  const id = declared || el?.dataset.ueId?.slice(0, 96) || 'action';
  if (!el || !available(el) || (requireControl && (!el.matches(selector) || el.closest('[hidden],[aria-hidden=true]'))))
    return { id, source, state: 'unavailable' };
  const r = el.getBoundingClientRect();
  const top = Math.round(r.top);
  if (r.width <= 0 || r.height <= 0) return { id, source, state: 'unavailable' };
  if (r.top >= innerHeight) return { id, source, state: 'below', top };
  if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1)
    return { id, source, state: 'clipped', top };
  const hit = (x: number, y: number) =>
    el.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height * y));
  const clear = hit(.5, .5) && hit(.15, .5) && hit(.85, .5) && hit(.5, .15) && hit(.5, .85);
  return { id, source, state: clear ? 'visible' : 'obstructed', top };
}

export interface InteractionCheck {
  boardId: string;
  click: string;
  /** On the first step only. Repeat this board's ordered checks at 320px and both text sizes. */
  narrowReplay?: boolean;
  /** Controls the brief explicitly requires on entry, before any reachability scroll. */
  requireOnEntry?: string[];
  /** At most one visible enabled trigger for this decision, consumed by the click. */
  singleUseIntent?: string;
  /** Type in a list filter and verify a matching result before activating it. */
  filter?: { ueId: string; text: string; list: string };
  /** Type a fresh synthetic marker, then verify it in visible content after the click. */
  edit?: { ueId: string; text: string; position?: 'replace' | 'start' | 'end' };
  /** Require a real change to both rendered and unclipped viewport dimensions. */
  resize?: { ueId: string; axis: 'width' | 'height'; minDelta: number };
  /** Stable local ID to retain visually on the same step of a baseline replay. */
  preserveVisual?: string;
  /** Inspect a temporary detail surface and click its dismiss control before continuing. */
  roundTrip?: { panel: string; close: string };
  expect: Array<{
    ueId: string;
    text: string;
    change?: 'appears' | 'updates' | 'unchanged';
    exact?: boolean;
    /** Verify this item in a second capture after scrolling to it. */
    reveal?: boolean;
    alongside?: Array<{ ueId: string; text: string }>;
  }>;
}

export interface InteractionResult {
  radioSetup?: { click:string; screenshot:string };
  boardId: string;
  click: string;
  mode: 'auto' | 'journey';
  narrowScale?: 1 | 2;
  passed: boolean;
  screenshot?: string;
  opening?: { screenshot:string; controls:NonNullable<ReturnType<typeof entryVisibility>>[] };
  filterScreenshot?: string;
  revealed?: { id: string; screenshot: string; context?: 'visible' | 'lost' }[];
  returnScreenshot?: string;
  preserved?: { id: string; screenshot: string };
  effect?: 'feedback-only' | 'control-only' | 'round-trip';
  expansion?: { before: number; after: number; shared: number; addedDetail: number };
  observedRoles?: string[];
  controls?: ControlEmphasis[];
  repair?: {
    target: string;
    kind: 'outside' | 'covered' | 'retained' | 'absent-before';
    readingWindow?: { targets: number; span: number; available: number; clippedBy: 'viewport' | 'container' };
    viewport: number[];
    trigger: number[];
    result: number[];
    before?: number[];
    extra?: 'removed' | 'added' | 'changed';
  };
  detail: string;
}

export function validateChecks(checks: InteractionCheck[], boards: Set<string>): void {
  const valid = (s: unknown) => typeof s === 'string' && s.trim().length > 0;
  if (!Array.isArray(checks) || checks.length > 32) throw new Error('Expected at most 32 interactionChecks');
  const seen = new Set<string>();
  for (const step of checks) {
    if (
      step?.narrowReplay !== undefined &&
      (typeof step.narrowReplay !== 'boolean' || seen.has(step.boardId))
    )
      throw Error('Set narrowReplay on the first interactionCheck of a board only.');
    const required = step?.requireOnEntry;
    if (required !== undefined && (
      seen.has(step.boardId) || !Array.isArray(required) || required.length < 1 || required.length > 8 ||
      required.some(id=>!valid(id)||id.length>160) || new Set(required).size!==required.length
    )) throw Error('Set requireOnEntry to 1–8 distinct control IDs on the first interactionCheck of a board.');
    if (step) seen.add(step.boardId);
    const filter = step?.filter;
    if (
      filter !== undefined &&
      (!valid(filter?.ueId) ||
        !valid(filter?.list) ||
        !valid(filter?.text) ||
        filter.text.length > 80 ||
        new Set([filter.ueId, filter.list, step.click]).size !== 3 ||
        step.edit !== undefined)
    )
      throw Error('Use a short filter query, list and matching row click. Do not combine filter with edit.');
    const edit = step?.edit;
    if (
      edit !== undefined &&
      (!valid(edit?.ueId) ||
        !valid(edit?.text) ||
        edit.text.length > 160 ||
        (edit.position !== undefined && !['replace', 'start', 'end'].includes(edit.position)) ||
        !Array.isArray(step.expect) ||
        !step.expect.some(
          (e) =>
            e?.ueId !== edit.ueId &&
            e?.ueId !== step.click &&
            (e?.change === 'appears' || e?.change === 'updates') &&
            typeof e?.text === 'string' &&
            e.text.includes(edit.text.trim()),
        ))
    ) {
      throw Error(
        'Use a short edit marker and expect it to appear or update on a separate visible result. For a live list search, use filter with ueId, list and text before the row click.',
      );
    }
    const resize = step?.resize;
    if (
      resize !== undefined &&
      (!resize ||
        !valid(resize.ueId) ||
        resize.ueId.length > 160 ||
        resize.ueId === step.click ||
        !['width', 'height'].includes(resize.axis) ||
        !Number.isInteger(resize.minDelta) ||
        Math.abs(resize.minDelta) < 1 ||
        Math.abs(resize.minDelta) > 4096)
    )
      throw Error('Use a distinct resize target, width or height, and a signed 1–4096 CSS pixel minimum.');
    const trip = step?.roundTrip;
    if (
      trip !== undefined &&
      (!trip ||
        typeof trip !== 'object' ||
        Array.isArray(trip) ||
        !valid(trip.panel) ||
        !valid(trip.close) ||
        step.singleUseIntent !== undefined ||
        new Set([step.click, trip.panel, trip.close]).size !== 3)
    ) {
      throw new Error(
        'A roundTrip requires distinct opener, panel and close IDs and cannot consume the opener',
      );
    }
    if (Array.isArray(step?.expect)) for (const e of step.expect) {
      const labels = e?.alongside;
      if (labels === undefined) continue;
      if (!e.reveal || !Array.isArray(labels) || labels.length < 1 || labels.length > 4 ||
          labels.some(l => !valid(l?.ueId) || l.ueId.length > 160 || !valid(l?.text) || l.text.length > 160) ||
          new Set([e.ueId, ...labels.map(l => l.ueId)]).size !== labels.length + 1)
        throw Error('Use alongside only with reveal:true and 1–4 distinct short context labels.');
    }
    if (!boards.has(step?.boardId)) throw new Error('interactionChecks must target a selected HTML board');
    if (
      !valid(step.click) ||
      (step.preserveVisual !== undefined &&
        (!valid(step.preserveVisual) || step.preserveVisual.length > 160)) ||
      (step.singleUseIntent !== undefined &&
        (typeof step.singleUseIntent !== 'string' ||
          !/^[a-zA-Z0-9_-][a-zA-Z0-9._:-]{0,95}$/.test(step.singleUseIntent))) ||
      !Array.isArray(step.expect) ||
      !step.expect.length ||
      step.expect.length > 8 ||
      step.expect.some(
        (e) =>
          !valid(e?.ueId) ||
          !valid(e?.text) ||
          (e.change !== undefined && !['appears', 'updates', 'unchanged'].includes(e.change)) ||
          (e.exact !== undefined && typeof e.exact !== 'boolean') ||
          (e.reveal !== undefined && (typeof e.reveal !== 'boolean' || !!(e.reveal && step.roundTrip))),
      )
    ) {
      throw new Error('Each click needs 1–8 expected visible text values with ueId and text');
    }
  }
}

// CSS can override the native hidden attribute on a parent after a dialog opens.
// Check physical hit testing, including overlay coverage. Do not infer intent from words.
export function exposedHiddenAction() {
  const root = document.getElementById('ag-preview-root') ?? document.body;
  if (!root.querySelector('[hidden]')) return null;
  for (const el of root.querySelectorAll<HTMLElement>(
    'button,a[href],input,select,textarea,[role=button],[data-action]',
  )) {
    if (
      !el.closest('[hidden]:not([hidden="until-found" i])') ||
      el.closest('[inert],:disabled,[aria-disabled=true]') ||
      !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      continue;
    const r = el.getBoundingClientRect();
    const left = Math.max(0, r.left),
      right = Math.min(innerWidth, r.right);
    const top = Math.max(0, r.top),
      bottom = Math.min(innerHeight, r.bottom);
    if (
      right <= left ||
      bottom <= top ||
      !el.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
    )
      continue;
    return (el.dataset.ueId || el.localName).slice(0, 120);
  }
  return null;
}

// Serialized into the preview. Look for the actual glyphs of a requested
// phrase, even when it spans inline elements or occurs more than once.
export function readablePhrase(node: HTMLElement, expected: string, close?: HTMLElement) {
  const visible = (el: Element) =>
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getClientRects().length > 0;
  const normalize = (s: string) => s.replace(/\s+/g, ' ').trim();
  const notice = '[role=status],[role=alert],[role=log]';
  // Map normalized text back to its DOM offsets. A later paragraph in the
  // same text node may be below the fold. Only the requested range counts.
  const spans: { text: Node; offset: number; start: number; end: number }[] = [];
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let value = '';
  let separated = false;
  let previousBlock: Element | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Element) {
      if (n.localName === 'br' && visible(n)) separated = true;
      continue;
    }
    const el = n.parentElement;
    if (!el || !visible(el)) continue;
    // Excluded copy must never bridge two unrelated substrings.
    if (close && (close.contains(el) || el.closest(notice))) {
      value += '\0';
      continue;
    }
    let block = el;
    while (block.parentElement && block !== node && getComputedStyle(block).display === 'inline')
      block = block.parentElement;
    const raw = n.textContent ?? '';
    const transform = getComputedStyle(el).textTransform;
    for (const word of raw.matchAll(/\S+/g)) {
      if (value && (separated || word.index > 0 || block !== previousBlock)) value += ' ';
      previousBlock = block;
      separated = false;
      const start = value.length;
      const wordText = transform === 'uppercase' ? word[0].toUpperCase()
        : transform === 'lowercase' ? word[0].toLowerCase() : word[0];
      value += wordText.length === word[0].length ? wordText : word[0];
      spans.push({ text: n, offset: word.index, start, end: value.length });
    }
    if (/\s$/.test(raw)) separated = true;
  }
  const range = document.createRange();
  const needle = normalize(expected);
  if (!needle || needle.includes('\0')) return false;
  let first = 0;
  for (let at = value.indexOf(needle); at >= 0; at = value.indexOf(needle, at + 1)) {
    const end = at + needle.length;
    while (spans[first]!.end <= at) first++;
    let readable = true;
    for (let i = first; i < spans.length && spans[i]!.start < end; i++) {
      const { text, offset, start, end: stop } = spans[i]!;
      const ink = getComputedStyle(text.parentElement!);
      if (/(?:,|\/)\s*0(?:\.0+)?%?\s*\)$/.test(ink.webkitTextFillColor) && !ink.webkitTextFillColor.startsWith('rgb(')) {
        readable = false;
        break;
      }
      let hit = text.parentElement!;
      while (hit.parentElement && getComputedStyle(hit).pointerEvents === 'none') hit = hit.parentElement;
      range.setStart(text, offset + Math.max(0, at - start));
      range.setEnd(text, offset + Math.min(end, stop) - start);
      const fragments = Array.from(range.getClientRects()).filter(r => r.width > 0);
      readable = fragments.length > 0 && fragments.every(r => {
        if (r.height < 2 || r.top < -1 || r.bottom > innerHeight + 1) return false;
        // Chromium rounds hit tests at inline boundaries. Stay inside the
        // fragment and reject both covering children and clipping parents.
        const dx = Math.min(2, r.width / 2), dy = Math.min(2, r.height / 2);
        return [r.left + dx, r.left + r.width / 2, r.right - dx].every(x =>
          [r.top + dy, r.top + r.height / 2, r.bottom - dy].every(y =>
            document.elementFromPoint(x, y) === hit,
          ),
        );
      });
      if (!readable) break;
    }
    if (readable) return true;
  }
  return false;
}

// Runs inside a disposable preview. Resolve by stable ID again after renders replace nodes.
function inspectActions(lookup: typeof localElement, phrase: typeof readablePhrase) {
  const root = document.getElementById('ag-preview-root')!;
  const visible = (el: Element) =>
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getClientRects().length > 0;
  const enabled = (el: Element) => !el.closest(':disabled,[inert],[aria-disabled=true]');
  const find = (id: string) => lookup(root, id);
  const toggle = (el: Element) =>
    ['aria-checked', 'aria-selected', 'aria-pressed', 'aria-expanded'].find((attr) =>
      /^(true|false)$/.test(el.getAttribute(attr) ?? ''),
    );
  const exclusive = (el: Element) => el.matches('[role=radio],[role=tab],[role=option]');
  const buttons = Array.from(
    root.querySelectorAll<HTMLElement>('[data-action],button,[role=button],[role=radio],[role=tab]'),
  ).filter(
    (el) =>
      visible(el) &&
      enabled(el) &&
      !el.matches('input,textarea,select,a[href]') &&
      !el.parentElement?.closest('[data-action],button,[role=button]') &&
      !(exclusive(el) && el.getAttribute(toggle(el) ?? 'aria-selected') === 'true'),
  );
  const state = () =>
    JSON.stringify([
      root.innerText,
      Array.from(
        root.querySelectorAll(
          '[aria-checked],[aria-selected],[aria-pressed],[aria-expanded],[data-state],[disabled],dialog,details',
        ),
        (el) => [
          el.getAttribute('data-ue-id'),
          el.getAttribute(toggle(el) ?? 'data-state'),
          el.hasAttribute('disabled'),
          el.hasAttribute('open'),
        ],
      ),
    ]);
  const normalize = (s: string) => s.replace(/\s+/g, ' ').trim();
  const notice = '[role=status],[role=alert],[role=log]';
  // Ignore transient feedback and the trigger's own label when looking for
  // changes to other content. This is an observation, never an inferred task.
  function content(trigger: Element | null) {
    const text: string[] = [],
      feedback: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      const value = normalize(n.textContent ?? '');
      if (!el || !value || trigger?.contains(el) || !visible(el)) continue;
      (el.closest(notice) ? feedback : text).push(value);
    }
    return { text: JSON.stringify(text), feedback: JSON.stringify(feedback) };
  }

  function panelText(panel: HTMLElement, node: HTMLElement, close: HTMLElement, expected: string) {
    return panel.contains(node) && !node.closest(notice) && phrase(node, expected, close);
  }
  function point(el: HTMLElement | null) {
    if (!el || !enabled(el) || !visible(el)) return null;
    const r = el.getBoundingClientRect(),
      x = r.x + r.width / 2,
      y = r.y + r.height / 2;
    return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  }
  // An unreflected property can leave a different chart or icon visible,
  // particularly when the controller creates new SVG nodes after startup.
  function staleGraphic() {
    for (const node of root.querySelectorAll('svg,svg *')) {
      if (node.namespaceURI !== 'http://www.w3.org/2000/svg' || !Object.hasOwn(node, 'hidden')) continue;
      const flag = Object.getOwnPropertyDescriptor(node, 'hidden')?.value;
      if (typeof flag !== 'boolean' || flag === node.hasAttribute('hidden')) continue;
      if ((getComputedStyle(node).display === 'none') !== flag)
        return node.closest('[data-ue-id]')?.getAttribute('data-ue-id') || 'svg';
    }
    return null;
  }
  // A short animation on the trigger (such as a disclosure icon) can
  // outlive the text change. Ignore ambient loops and unrelated animations.
  function settling(node: Element | null) {
    const active = (a: Animation) =>
      a.playState === 'running' && Number(a.effect?.getComputedTiming().endTime) < 900;
    if (node?.getAnimations({ subtree: true }).some(active)) return true;
    for (let p = node?.parentElement; p && p !== document.body; p = p.parentElement)
      if (p.getAnimations().some(active)) return true;
    return false;
  }
  // Scrolling an unchanged surface into view is not a resize. A larger
  // scrollHeight inside a fixed frame is not more visible space either.
  function extent(spec?: InteractionCheck['resize']) {
    if (!spec) return null;
    const node = find(spec.ueId);
    if (!node || !visible(node) || node.closest('[hidden],[inert],[aria-hidden=true]')) return null;
    const box = node.getBoundingClientRect();
    let left = Math.max(0, box.left),
      right = Math.min(innerWidth, box.right);
    let top = Math.max(0, box.top),
      bottom = Math.min(innerHeight, box.bottom);
    for (let p = node.parentElement; p; p = p.parentElement) {
      const style = getComputedStyle(p);
      if (style.display === 'contents' || (style.overflowX === 'visible' && style.overflowY === 'visible')) continue;
      const r = p.getBoundingClientRect();
      if (style.overflowX !== 'visible') {
        left = Math.max(left, r.left + p.clientLeft);
        right = Math.min(right, r.left + p.clientLeft + p.clientWidth);
      }
      if (style.overflowY !== 'visible') {
        top = Math.max(top, r.top + p.clientTop);
        bottom = Math.min(bottom, r.top + p.clientTop + p.clientHeight);
      }
    }
    if (
      right <= left ||
      bottom <= top ||
      !node.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
    )
      return null;
    return { box: box[spec.axis], span: spec.axis === 'width' ? right - left : bottom - top };
  }
  // Compare the same complete list items on either side of an expansion.
  // Only count rendered text fragments, never save their contents. Wrapping
  // a text node onto a second line is not an additional detail.
  function listWindow(spec?: InteractionCheck['resize']) {
    if (!spec || spec.minDelta < 1) return;
    const parent = find(spec.ueId);
    if (!parent) return;
    const rows = parent.querySelectorAll<HTMLElement>('[data-ue-id][data-action]');
    if (rows.length < 3 || rows.length > 128) return;
    const groups = new Map<string, HTMLElement[]>();
    for (const el of rows) {
      const action = el.dataset.action;
      if (
        !action ||
        !visible(el) ||
        el.closest('[hidden],[inert],[aria-hidden=true],nav,[role=tablist],[role=toolbar]')
      )
        continue;
      const r = el.getBoundingClientRect();
      if (r.width < Math.min(160, parent.clientWidth * 0.45) || r.height < 24) continue;
      const items = groups.get(action) ?? [];
      items.push(el);
      groups.set(action, items);
    }
    const candidates = [...groups.entries()].filter(([, items]) => items.length >= 3);
    if (candidates.length !== 1) return;
    const [action, items] = candidates[0]!;
    const complete: [string, number][] = [];
    const ids = new Set<string>();
    let end = -Infinity;
    for (const row of items) {
      const id = row.dataset.ueId!,
        b = row.getBoundingClientRect();
      if (!id || ids.has(id) || b.top < end - 1) return;
      ids.add(id);
      end = b.bottom;
      if (
        b.left < 0 ||
        b.right > innerWidth + 1 ||
        b.top < 0 ||
        b.bottom > innerHeight + 1 ||
        ![b.top + 2, b.top + b.height / 2, b.bottom - 2].every((y) =>
          row.contains(document.elementFromPoint(b.left + b.width / 2, y)),
        )
      )
        continue;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      let count = 0;
      for (let n = walker.nextNode(), i = 0; n && i++ < 48; n = walker.nextNode()) {
        const el = n.parentElement;
        if (
          !el ||
          el.closest('[hidden],[aria-hidden=true],style,script') ||
          !n.textContent?.trim() ||
          !visible(el)
        )
          continue;
        range.selectNodeContents(n);
        const fragments = Array.from(range.getClientRects()).filter((r) => r.width > 0);
        if (
          fragments.length &&
          fragments.every(
            (r) =>
              r.left >= b.left - 1 &&
              r.right <= b.right + 1 &&
              r.top >= b.top - 1 &&
              r.bottom <= b.bottom + 1 &&
              row.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)),
          )
        )
          count++;
      }
      if (count) complete.push([id, count]);
    }
    return { action, complete };
  }
  function filteredRows(id: string) {
    const list = find(id);
    if (!list || !visible(list) || list.closest(notice)) return [];
    return Array.from(
      list.querySelectorAll<HTMLElement>(
        'button[data-ue-id],[role=option][data-ue-id],[role=button][data-ue-id],[data-action][data-ue-id]',
      ),
    ).filter(
      (el) =>
        visible(el) &&
        !el.closest('[hidden],[inert],[aria-hidden=true]') &&
        !el.matches('input,textarea,select') &&
        !el.closest(notice),
    );
  }
  // Report CSS coordinates only. Neither the expected copy nor the full
  // before/after text belongs in the repair summary.
  const bounds = (node: HTMLElement | null) => {
    if (!node || !visible(node)) return [];
    const b = node.getBoundingClientRect();
    return [b.left, b.top, b.right, b.bottom].map(n => Math.round(n));
  };
  const matchingIntent = (intent: string) =>
    Array.from(root.querySelectorAll<HTMLElement>('[data-intent]')).filter(
      (el) => el.dataset.intent === intent && visible(el) && enabled(el),
    );
  return {
    bounds,
    filteredRows,
    listWindow,
    extent,
    matchingIntent,
    ids: buttons.map((el) => el.dataset.ueId ?? ''),
    // A default radio is only actionable after leaving it. Never click a
    // hidden, disabled or duplicate peer, or a peer in a nested group.
    defaults() {
      const pairs: [string,string][] = [];
      for (const group of root.querySelectorAll('[role=radiogroup]')) {
        const members = Array.from(group.querySelectorAll<HTMLElement>('[role=radio]'))
          .filter(el => el.closest('[role=radiogroup]') === group);
        const checked = members.filter(el => el.getAttribute('aria-checked') === 'true');
        const current = checked[0], id = current?.dataset.ueId;
        if (checked.length !== 1 || !current || !id || find(id)!==current || !visible(current) || !enabled(current)) continue;
        const other = members.find(el => el.getAttribute('aria-checked')==='false' && buttons.includes(el) &&
          el.dataset.ueId && find(el.dataset.ueId)===el);
        if (other?.dataset.ueId) pairs.push([id,other.dataset.ueId]);
      }
      return pairs;
    },
    locate(id: string, expected: InteractionCheck['expect'], panelId?: string, resize?: InteractionCheck['resize']) {
      const el = find(id);
      if (!el || !visible(el) || !enabled(el)) return null;
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2,
        y = r.top + r.height / 2;
      if (!el.contains(document.elementFromPoint(x, y))) return null;
      const attr = toggle(el);
      const before = state();
      const wanted =
        attr && !(exclusive(el) && el.getAttribute(attr) === 'true')
          ? String(el.getAttribute(attr) !== 'true')
          : null;
      const group = el.closest('[role=radiogroup],[role=tablist]');
      const siblings =
        group && exclusive(el)
          ? Array.from(group.querySelectorAll('[role=radio],[role=tab]'))
              .filter((node) => node !== el)
              .map((node) => node.getAttribute('data-ue-id'))
          : [];
      // Capture only requested target states after bringing the trigger into view.
      const initial = expected.map((c) => {
        if (!c.change) return null;
        const node = find(c.ueId);
        if (!node || !visible(node)) return null;
        if (c.reveal) return normalize(node.innerText ?? node.textContent ?? '');
        const b = node.getBoundingClientRect();
        if (
          b.width <= 0 ||
          b.height <= 0 ||
          b.right <= 0 ||
          b.bottom <= 0 ||
          b.top >= innerHeight ||
          b.left >= innerWidth
        )
          return null;
        return normalize(node.innerText ?? node.textContent ?? '');
      });
      const panel = panelId ? find(panelId) : null;
      return {
        x,
        y,
        attr,
        wanted,
        before,
        siblings,
        initial,
        positions: expected.map(c => bounds(find(c.ueId))),
        trigger: bounds(el),
        pageWidth: document.documentElement.scrollWidth,
        size: extent(resize),
        list: listWindow(resize),
        snapshot: content(el),
        panelWasVisible: !!panel && visible(panel),
      };
    },
    state,
    content,
    panelText,
    settling,
    staleGraphic,
    point,
    find,
    enabled,
    visible,
    normalize,
  };
}

// Distinguish a result a reader can scroll to from a hidden/clipped item.
// Keep ordinary checks in the post-click viewport. Never scroll through
// overflow:hidden to manufacture visibility, or credit pre-existing rows.
async function scrollToResult(lookup: typeof localElement, expected: InteractionCheck['expect'][number]) {
  const root = document.getElementById('ag-preview-root')!;
  const node = lookup(root, expected.ueId);
  if (!node || node.closest('[hidden],[inert],[aria-hidden=true]')) return false;
  const locked: { box: HTMLElement; x: number; y: number }[] = [];
  for (let box = node.parentElement; box; box = box.parentElement) {
    const s = getComputedStyle(box);
    if (s.overflowY === 'hidden' || s.overflowX === 'hidden')
      locked.push({
        box,
        x: s.overflowX === 'hidden' ? box.scrollLeft : NaN,
        y: s.overflowY === 'hidden' ? box.scrollTop : NaN,
      });
  }
  node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  if (
    locked.some(
      ({ box, x, y }) =>
        (Number.isFinite(x) && box.scrollLeft !== x) || (Number.isFinite(y) && box.scrollTop !== y),
    )
  )
    return false;
  if (
    node !== lookup(root, expected.ueId) ||
    !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  )
    return false;
  const normalized = (v: string) => v.replace(/\s+/g, ' ').trim();
  const label = normalized(node.innerText),
    text = normalized(expected.text);
  if (expected.exact ? label !== text : !label.includes(text)) return false;
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let child = walker.nextNode(); child; child = walker.nextNode()) {
    const el = child.parentElement!;
    const start = child.textContent?.indexOf(expected.text) ?? -1;
    if (start < 0 || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const range = document.createRange();
    range.setStart(child, start);
    range.setEnd(child, start + expected.text.length);
    const boxes = Array.from(range.getClientRects()).filter((b) => b.width > 0);
    if (
      boxes.length &&
      boxes.every((b) => {
        const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        return (
          b.height >= 2 &&
          b.left >= -1 &&
          b.right <= innerWidth + 1 &&
          !!hit &&
          node.contains(hit) &&
          (hit.contains(el) || el.contains(hit))
        );
      })
    )
      return true;
  }
  return false;
}

// Reuse the same network and navigation restrictions for clicks and frame replays.
export function isolatePreview(html: string): string {
  return html.replace(
    '<head>',
    `<head>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'">
    <script>
      window.open = () => null;
      document.addEventListener('click', e => { if (e.target.closest('a[href]')) e.preventDefault(); }, true);
      document.addEventListener('submit', e => e.preventDefault(), true);
    </script>`,
  );
}

// Automatic clicks reset the preview. Declared steps share state.
export async function auditActions(
  client: RawCdpClient,
  boardId: string,
  html: string,
  checks: InteractionCheck[],
  flowIds: Set<string>,
  errors: string[],
  findings: EvalFinding[],
  results: InteractionResult[],
  outputDir: string,
  priorAutomatic: ReadonlySet<string> = new Set(),
  narrowScale?: 1 | 2,
  normalOrder?: Map<number, { above: string; below: string; screenshot: string }[]>,
  liveRoles: readonly string[] = [],
  samples?: FlowSnapshot[],
  mobile = false,
): Promise<void> {
  const inspect = '(' + inspectActions.toString() + ')(' + localElement.toString() + ',' + readablePhrase.toString() + ')';
  const isolated = isolatePreview(html);
  const reset = async () => {
    await client.navigate('about:blank');
    errors.length = 0;
    await client.setContent(isolated);
    if (narrowScale === 2) {
      const sample = await client.evaluate<Awaited<ReturnType<typeof measureMobileText>>>(
        '(' + measureMobileText.toString() + ')()',
      );
      if (!sample.sampled || sample.sampled !== sample.scaled)
        errors.push('Text failed to reach the requested scale before narrow replay.');
    }
  };
  const record = (click: string, mode: InteractionResult['mode'], code: string, detail: string) => {
    if (narrowScale) detail = '320px at ' + narrowScale * 100 + '%: ' + detail;
    results.push({ boardId, click, mode, passed: !code, detail, ...(narrowScale ? { narrowScale } : {}) });
    if (code)
      findings.push({
        boardId,
        ueId: click,
        id: code,
        severity: 'P0',
        layer: 3,
        category: 'interaction',
        message: detail,
        fixHint:
          'Check the live preview. onAction passes (event, target). Read target.dataset and update the visible result.',
      });
  };
  await reset();
  if (errors.length) {
    record(
      narrowScale ? checks[0]!.click : '',
      narrowScale ? 'journey' : 'auto',
      'ACTION-ERROR',
      errors.splice(0).join(' ').slice(0, 320),
    );
    return;
  }
  const openingConflict = await frameFindings(client, boardId,
    narrowScale ? 'the opening frame at 320px and ' + narrowScale * 100 + '% text' : 'the opening frame');
  findings.push(...openingConflict);
  const { ids, declared, defaults } = await client.evaluate<{ ids: string[]; declared: string[]; defaults:[string,string][] }>(`(()=>{
    const {ids,find,defaults}=${inspect};
    return {ids,defaults:defaults(),declared:${JSON.stringify(checks.map((s) => s.click))}.map(id=>find(id)?.dataset.ueId??id)};
  })()`);
  const radioPeers = new Map(defaults.filter(([,peer])=>!flowIds.has(peer)));
  ids.push(...radioPeers.keys());
  // Previously, a short component target also ran under its full automatic
  // ID. Repeat that independent observation for legacy comparisons.
  const automatic = narrowScale
    ? []
    : ids.filter((id) => !flowIds.has(id) && (!declared.includes(id) || priorAutomatic.has(id)));
  if (automatic.length > 32)
    record(
      '',
      'auto',
      'ACTION-UNVERIFIED',
      'More than 32 automatic actions. Split this board for complete verification.',
    );
  const independent = automatic.slice(0, 32).map((click) => ({ click, expect: [] }));
  const steps = [...independent, ...checks];
  for (let i = 0; i < steps.length; i++) {
    const { click, expect } = steps[i]!;
    const intent = checks[i - independent.length]?.singleUseIntent;
    const trip = checks[i - independent.length]?.roundTrip;
    const mode = expect.length ? 'journey' : 'auto';
    if (i && (mode === 'auto' || i === independent.length)) await reset();
    const capture = async (suffix = '') => {
      const path = 'steps/step-' + (results.length + 1) + suffix + '.png';
      mkdirSync(join(outputDir, 'steps'), { recursive: true });
      writeFileSync(join(outputDir, path), await client.screenshot({ format: 'png' }));
      return path;
    };
    const filter = checks[i - independent.length]?.filter;
    let opening: InteractionResult['opening'];
    const required = checks[i-independent.length]?.requireOnEntry;
    if (required && !errors.length) {
      const controls = await client.evaluate<NonNullable<InteractionResult['opening']>['controls']>(`(() => {
        const root=document.getElementById('ag-preview-root');
        const observe=${entryVisibility.toString()}, lookup=${localElement.toString()};
        return ${JSON.stringify(required)}.map(id=>observe(root,lookup,id,true));
      })()`);
      const screenshot = await capture('-opening');
      opening = {controls,screenshot};
      for (const c of controls) {
        if (c.state==='visible') continue;
        findings.push({
          id:'ACTION-ENTRY',boardId,ueId:c.id,severity:'P1',layer:3,category:'interaction',
          message: (narrowScale ? '320px at '+narrowScale*100+'% text' : 'Authored viewport')+
            ' — required opening control is '+c.state+' before scrolling. See '+screenshot+'.',
          fixHint:'Inspect the initial frame, fixed chrome and preceding content. Preserve type and target size. A later click only proves reachability.',
        });
      }
    }
    let filterScreenshot: string | undefined;
    let radioSetup: InteractionResult['radioSetup'];
    const blocked = async (code: string, detail: string) => {
      const shot = mode === 'journey' && (checks[0]?.narrowReplay || filter) ? await capture() : undefined;
      record(click, mode, code, detail);
      if (opening) results[results.length - 1]!.opening = opening;
      if (shot) results[results.length - 1]!.screenshot = shot;
      if (filterScreenshot) results[results.length - 1]!.filterScreenshot = filterScreenshot;
      if (radioSetup) results[results.length - 1]!.radioSetup = radioSetup;
    };
    const peer = mode==='auto' ? radioPeers.get(click) : undefined;
    if (peer) {
      const setup = await client.evaluate<{x:number;y:number;wanted:string|null}|null>(
        inspect+'.locate('+JSON.stringify(peer)+',[])');
      if (!setup || setup.wanted!=='true') {
        await blocked('ACTION-BLOCKED','Cannot select a visible alternative before returning to the default radio.');
        continue;
      }
      for (const type of ['mousePressed','mouseReleased']) {
        await client.send('Input.dispatchMouseEvent',{type,x:setup.x,y:setup.y,button:'left',clickCount:1});
      }
      const changed = await client.evaluate<boolean>(`(async()=>{
        const end=performance.now()+1400;
        do {
          await new Promise(resolve=>setTimeout(resolve,45));
          const {find,visible}=${inspect};
          const a=find(${JSON.stringify(click)}),b=find(${JSON.stringify(peer)});
          if(a && b && visible(a) && visible(b) && a.closest('[role=radiogroup]') &&
            a.closest('[role=radiogroup]')===b.closest('[role=radiogroup]') &&
            a.getAttribute('aria-checked')==='false' && b.getAttribute('aria-checked')==='true')return true;
        }while(performance.now()<end);
        return false;
      })()`);
      radioSetup={click:peer,screenshot:await capture('-radio')};
      if (!changed) {
        await blocked('ACTION-STATE','The peer did not release the default radio before the return click.');
        continue;
      }
    }
    if (filter) {
      const before = await client.evaluate<string[] | null>(`(()=>{
        const {find,filteredRows,point}=${inspect};
        const query=${JSON.stringify(filter)},field=find(query.ueId);
        if(!(field instanceof HTMLInputElement) || !['text','search'].includes(field.type) ||
           field.readOnly || field.value===query.text || field.closest('[hidden],[inert],[aria-hidden=true]'))return null;
        field.scrollIntoView({block:'center',behavior:'instant'});
        if(!point(field))return null;
        field.focus({preventScroll:true});field.select();
        return document.activeElement===field?filteredRows(query.list).map(e=>e.dataset.ueId):null;
      })()`);
      if (before) await client.send('Input.insertText', { text: filter.text });
      const matched =
        before &&
        (await client.evaluate<boolean>(`(async()=>{
        const {find,filteredRows,point,normalize}=${inspect};
        const query=${JSON.stringify(filter)},before=new Set(${JSON.stringify(before)}),start=performance.now();
        do {
          await new Promise(r=>setTimeout(r,60));
          const field=find(query.ueId),el=find(${JSON.stringify(click)}),rows=filteredRows(query.list);
          if(field?.value!==query.text || !el || !rows.includes(el) ||
             !normalize(el.innerText).toLowerCase().includes(normalize(query.text).toLowerCase()))continue;
          if(rows.length===before.size&&rows.every(n=>before.has(n.dataset.ueId)))continue;
          el.scrollIntoView({block:'center',behavior:'instant'});
          if(point(el))return true;
        } while(performance.now()-start<1400);
        return false;
      })()`));
      if (!matched) {
        await blocked(
          'ACTION-FILTER',
          'Expected a changed list and an accessible matching row before the click.',
        );
        continue;
      }
      filterScreenshot = await capture('-filter');
    }
    const edit = checks[i - independent.length]?.edit;
    if (edit) {
      const ready = await client.evaluate<boolean>(`(()=>{
        const {find,visible,point}=${inspect};
        const entry=${JSON.stringify(edit)}, field=find(entry.ueId);
        if(!field || !(field instanceof HTMLTextAreaElement ||
            (field instanceof HTMLInputElement && ['text','search'].includes(field.type))) ||
            field.readOnly || !visible(field) || field.closest('[hidden],[inert],[aria-disabled=true]') ||
            field.value.includes(entry.text.trim()))return false;
        field.scrollIntoView({block:'center',behavior:'instant'});
        if(!point(field))return false;
        field.focus({preventScroll:true});
        const start=entry.position==='end'?field.value.length:0;
        field.setSelectionRange(start,entry.position==='start'?0:field.value.length);
        return document.activeElement===field;
      })()`);
      if (ready) await client.send('Input.insertText', { text: edit.text });
      const typed =
        ready &&
        (await client.evaluate<boolean>(`(()=>{
        const f=${inspect}.find(${JSON.stringify(edit.ueId)});
        return !!f && f.value.includes(${JSON.stringify(edit.text.trim())});
      })()`));
      if (!typed) {
        await blocked(
          'ACTION-INPUT',
          'Use a reachable editable text field and a fresh marker that fits its limits.',
        );
        continue;
      }
    }
    const resize = checks[i - independent.length]?.resize;
    const target = await client.evaluate<{
      x: number;
      y: number;
      attr?: string;
      wanted: string | null;
      before: string;
      siblings: string[];
      initial: (string | null)[];
      trigger: number[];
      pageWidth: number;
      positions: number[][];
      snapshot: { text: string; feedback: string };
      panelWasVisible: boolean;
      size: { box: number; span: number } | null;
      list?: {action:string; complete: [string,number][]};
    } | null>(
      inspect +
        '.locate(' +
        JSON.stringify(click) +
        ',' +
        JSON.stringify(expect) +
        ',' +
        JSON.stringify(trip?.panel ?? null) + ',' + JSON.stringify(resize ?? null) +
        ')',
    );
    if (!target || (radioSetup && (target.attr!=='aria-checked' || target.wanted!=='true' || !target.siblings.includes(radioSetup.click)))) {
      await blocked('ACTION-BLOCKED', 'Click target is missing, ambiguous, disabled, hidden or covered.');
      continue;
    }
    if (
      intent &&
      !(await client.evaluate<boolean>(`(() => {
      const {matchingIntent,find}=${inspect};
      const matches=matchingIntent(${JSON.stringify(intent)});
      return matches.length===1 && matches[0]===find(${JSON.stringify(click)});
    })()`))
    ) {
      await blocked(
        'ACTION-INTENT',
        'Expected exactly one available trigger for ' + intent + ' on this screen.',
      );
      continue;
    }
    const beforeRows = mode === 'journey' && /data-design-role|<article\b|<li\b|listitem/i.test(html)
      ? await sampleRows(client) : [];
    const { x, y } = target;
    // A change/blur handler can reset the scrollport before release. Keep
    // the original pointer coordinates and the same outcome assertions.
    let displacement = '';
    // A field's change handler can paint the expected result and replace the
    // pressed descendant without moving the button. Verify actual delivery.
    if (edit || filter) {
      await client.evaluate(`(()=>{
        const target=${inspect}.find(${JSON.stringify(click)});
        let delivered=false;
        const listener=e=>{if(e.isTrusted && e.composedPath().includes(target))delivered=true};
        window.addEventListener('click',listener,true);
        window[Symbol.for('ag.probe.finishClick')]=()=>{
          window.removeEventListener('click',listener,true);
          delete window[Symbol.for('ag.probe.finishClick')];
          return delivered;
        };
      })()`);
    }
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    try {
      if (filter || edit) {
        displacement = await client.evaluate<string>(`(()=>{
          const el=${inspect}.find(${JSON.stringify(click)});
          if (!el || !el.getClientRects().length) return 'Target disappeared after pointer down.';
          const x=${x}, y=${y};
          if(el.contains(document.elementFromPoint(x,y)))return '';
          const box=el.getBoundingClientRect();
          const dx=Math.round(box.left+box.width/2-x), dy=Math.round(box.top+box.height/2-y);
          return 'Target lost the pointer before release (center shift '+dx+', '+dy+' CSS px).';
        })()`);
      }
    } finally {
      await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    }
    const delivered = !(edit || filter) ||
      await client.evaluate<boolean>("window[Symbol.for('ag.probe.finishClick')]?.() === true");
    const verifyOutcome = () => client.evaluate<{
      code: string;
      detail: string;
      effect?: InteractionResult['effect'];
      expansion?: InteractionResult['expansion'];
      repair?: InteractionResult['repair'];
    }>(`(async () => {
      const {find,bounds,visible,state,normalize,matchingIntent,content,panelText,staleGraphic,settling,extent,listWindow} = ${inspect};
      const resize = ${JSON.stringify(resize ?? null)};
      const size = ${JSON.stringify(target.size ?? null)};
      const list = ${JSON.stringify(target.list ?? null)};
      let sample;
      const trip = ${JSON.stringify(trip ?? null)};
      const edit = ${JSON.stringify(edit ?? null)};
      const singleUse = ${JSON.stringify(intent ?? null)};
      const {attr,wanted,before,siblings,initial,snapshot,panelWasVisible,trigger,positions} = ${JSON.stringify(target)};
      const checks = ${JSON.stringify(expect)};
      // Compare post-action boxes in the same scroll area only. Never scroll,
      // change an expectation or store the content being verified.
      function readingWindow(node) {
        const limiter = el => {
          for (let p=el.parentElement; p && p!==document.body; p=p.parentElement) {
            if (['auto','scroll','hidden','clip'].includes(getComputedStyle(p).overflowY) &&
                p.scrollHeight>p.clientHeight+1) return p;
          }
          return null;
        };
        const box=limiter(node);
        let top=0, bottom=innerHeight;
        for (let p=box; p; p=limiter(p)) {
          const r=p.getBoundingClientRect();
          top=Math.max(top,r.top+p.clientTop);
          bottom=Math.min(bottom,r.top+p.clientTop+p.clientHeight);
          if (getComputedStyle(p).position==='fixed') break;
        }
        const items=new Set();
        for (const c of checks) {
          if (c.reveal) continue;
          const el=find(c.ueId);
          if (el && visible(el) && limiter(el)===box) items.add(el);
        }
        const rects=Array.from(items,el=>el.getBoundingClientRect());
        if (rects.length<2) return;
        return {targets:items.size,
          span:Math.ceil(Math.max(...rects.map(r=>r.bottom))-Math.min(...rects.map(r=>r.top))),
          available:Math.max(0,Math.floor(bottom-top)),clippedBy:box?'container':'viewport'};
      }
      const started = performance.now();
      const deadline = started + 1400;
      let result;
      do {
        await new Promise(resolve => setTimeout(resolve, 45));
        const el = find(${JSON.stringify(click)});
        if (wanted && (el?.getAttribute(attr)!==wanted ||
            siblings.some(id=>id && find(id)?.getAttribute(attr)==='true'))) {
          result = {code:'ACTION-STATE',detail:'Expected '+attr+'='+wanted+' and exclusive selection where applicable.'};
          continue;
        }
        if (trip) {
          const panel = find(trip.panel);
          const close = find(trip.close);
          if (panelWasVisible || !panel || !visible(panel) || !close || !panel.contains(close) ||
              !checks.some(c => { const node=find(c.ueId); return node && !close.contains(node) && panelText(panel,node,close,c.text) })) {
            result={code:'ACTION-DESTINATION',detail:'Expected newly opened '+trip.panel+' with its own visible content and dismiss control. A notification or changed button alone is insufficient.'};
            continue;
          }
        }
        if(edit && !checks.some(c=>{
          const result=find(c.ueId);
          if(!result || c.ueId===edit.ueId || c.ueId===${JSON.stringify(click)} ||
             !['appears','updates'].includes(c.change) || !c.text.includes(edit.text.trim()) ||
             result.closest('[role=status],[role=alert],[role=log],input,textarea,button'))return false;
          const walker=document.createTreeWalker(result,NodeFilter.SHOW_TEXT);
          for(let n=walker.nextNode();n;n=walker.nextNode()){
            const at=n.textContent.indexOf(edit.text.trim());
            if(at<0 || n.parentElement.closest('[role=status],[role=alert],[role=log],input,textarea,button') || !visible(n.parentElement))continue;
            const range=document.createRange();range.setStart(n,at);range.setEnd(n,at+edit.text.trim().length);
            const runs=Array.from(range.getClientRects()).filter(r=>r.width>0);
            if(runs.length&&runs.every(r=>{
              const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
              return r.height>=2 && hit && result.contains(hit) && (hit.contains(n.parentElement)||n.parentElement.contains(hit));
            }))return true;
          }
          return false;
        })){
          result={code:'ACTION-EDIT',detail:'The typed marker is absent from visible saved content. A notification or editor value alone does not verify the change.'};
          continue;
        }
        // Describe the first failing predicate without logging any user text.
        let failure,repair;
        for (const [i,c] of checks.entries()) {
          const node = find(c.ueId);
          let reason,kind,extra;
          if (!node) reason = 'target missing';
          else if (!visible(node)) reason = 'target hidden';
          else if (!c.reveal) {
            const rect = node.getBoundingClientRect();
            if (rect.bottom<=0 || rect.right<=0 || rect.top>=innerHeight || rect.left>=innerWidth) {
              reason = 'target outside the viewport after the action';
              kind = 'outside';
            } else {
              const cx = (Math.max(0,rect.left)+Math.min(innerWidth,rect.right))/2;
              const cy = (Math.max(0,rect.top)+Math.min(innerHeight,rect.bottom))/2;
              const front = document.elementFromPoint(cx,cy);
              // A non-interactive label can hit its ancestor. The same hit
              // also occurs when a nested scroller clips the entire label.
              const clip = (${visibleBounds.toString()})(innerWidth,innerHeight)(node,rect);
              if (!clip || cx<clip.left || cx>=clip.right || cy<clip.top || cy>=clip.bottom) {
                reason = 'target center clipped by a containing region';
                kind = 'covered';
              } else if (!front || (!node.contains(front) && !front.contains(node))) {
                reason = 'target covered at its center';
                kind = 'covered';
              }
            }
          }
          if (!reason) {
            const actual = normalize(node.innerText ?? node.textContent ?? '');
            const wantedText = normalize(c.text);
            if (c.exact ? actual!==wantedText : !actual.includes(wantedText)) {
              const folded = actual.toLowerCase(), token = wantedText.toLowerCase();
              reason = c.exact ? 'visible text differs from the exact value' : 'visible text lacks the requested phrase';
              if (c.exact ? folded===token : folded.includes(token))
                reason += ' (case differs; inspect text-transform and the expected capitalization)';
            }
            else if (c.change==='appears' && initial[i]!==null) reason = 'already visible before the action';
            else if ((c.change==='updates' || c.change==='unchanged') && initial[i]===null) {
              reason = 'no visible value before the action for '+c.change;
              if (positions[i].length) kind = 'absent-before';
            }
            else if (c.change==='updates' && initial[i]===actual) reason = ${filter
              ? "'visible value already matched after filtering and did not change on selection. Check the filtered view separately from the row click'"
              : "'visible value did not change'"};
            else if (c.change==='unchanged' && initial[i]!==actual) {
              reason = 'visible value changed unexpectedly';
              if (initial[i].includes(wantedText)) {
                kind = 'retained';
                extra = initial[i].includes(actual) ? 'removed' : actual.includes(initial[i]) ? 'added' : 'changed';
              }
            }
          }
          if (reason) {
            if (kind) repair = {kind,target:c.ueId,viewport:[innerWidth,innerHeight],
              trigger,result:bounds(node),before:positions[i],extra,
              readingWindow:node && (kind==='outside'||kind==='covered') ? readingWindow(node) : undefined};
            failure = 'Expectation on '+c.ueId+' failed: '+reason+'.';
            break;
          }
        }
        if (failure) {
          result = {code:'ACTION-EXPECT',detail:failure,repair};
          continue;
        }
        if (singleUse && matchingIntent(singleUse).length) {
          result = {code:'ACTION-INTENT',detail:'A completed decision remains available: '+singleUse};
          continue;
        }
        const stale=staleGraphic();
        if (stale) {
          result={code:'ACTION-GRAPHIC',detail:'SVG visibility disagrees with the requested state at '+stale+'. Use toggleAttribute("hidden", ...) and a scoped display rule, then check the graphic itself.'};
          continue;
        }
        if (resize) {
          const now = extent(resize);
          const threshold = Math.abs(resize.minDelta), direction = Math.sign(resize.minDelta);
          if (!size || !now || (now.box-size.box)*direction < threshold ||
              (now.span-size.span)*direction < threshold) {
            sample = null;
            const reason = !size || !now ? 'target hidden, missing or covered' :
              'rendered change '+Math.round(now.box-size.box)+'px, visible change '+Math.round(now.span-size.span)+'px';
            result = {code:'ACTION-RESIZE', detail:resize.ueId+' '+resize.axis+
              ' needs a change of '+resize.minDelta+'px: '+reason+'.'};
            continue;
          }
          if (!sample || Math.abs(sample.span-now.span) > 0.5 || Math.abs(sample.box-now.box) > 0.5 ||
              settling(find(resize.ueId))) {
            sample = now;
            result = {code:'ACTION-RESIZE',detail:'The resized surface did not settle.'};
            continue;
          }
        }
        if (!resize && !wanted && state()===before) {
          result = {code:'ACTION-NO-CHANGE',detail:'No visible text or control state changed after click.'};
          continue;
        }
        if (performance.now() - started < (singleUse ? 700 : 120)) continue;
        if(checks.length && performance.now()-started < 900 &&
           (settling(el) || checks.some(c=>settling(find(c.ueId))) ||
            settling(find(${JSON.stringify(checks[i - independent.length]?.preserveVisual ?? '')}))))continue;
        const exposed=(${exposedHiddenAction.toString()})();
        if(exposed){
          result={code:'ACTION-HIDDEN',detail:'A control marked hidden is still clickable: '+exposed+'. Check CSS on the element and its ancestors.'};
          continue;
        }
        const current=content(el);
        if (resize && !trip) {
          const next = list && listWindow(resize);
          let expansion;
          if(next && next.action===list.action){
            const prior=new Map(list.complete);
            const common=next.complete.filter(([id])=>prior.has(id));
            expansion={before:prior.size,after:next.complete.length,shared:common.length,
              addedDetail:common.filter(([id,n])=>n>prior.get(id)).length};
          }
          return {code:'',expansion,detail:'Visible results verified. '+resize.ueId+' '+
            resize.axis+' changed from '+Math.round(size.span)+' to '+Math.round(sample.span)+' CSS px.'};
        }
        if (!trip && current.text === snapshot.text) {
          const feedback = current.feedback !== snapshot.feedback;
          return {code:'',effect:feedback?'feedback-only':'control-only',detail:feedback
            ? 'Feedback text changed. No new destination content verified.'
            : 'Control or state changed. No other text content verified.'};
        }
        return {code:'',detail:checks.length ? 'Visible results verified: '+checks.map(c=>c.ueId).join(', ') : (wanted ? attr+'='+wanted : 'UI changed')};
      } while (performance.now() < deadline);
      return result ?? {code:'ACTION-UNVERIFIED',detail:'Click timed out before observation.'};
    })()`);
    let outcome = await verifyOutcome();
    // A new control can inherit the cursor position of the previous tap.
    // Keep the first result, leave the pointer, then require the same checks
    // again. A hover-only result must not count as a successful mobile tap.
    if (mobile && mode === 'journey' && liveRoles.length && delivered && !outcome.code && !errors.length) {
      const replacement = await client.evaluate<boolean>(`(() => {
        const hit = document.elementFromPoint(${x},${y})?.closest('[data-design-role]');
        const opener = ${inspect}.find(${JSON.stringify(click)});
        return !!hit && hit.matches(':hover') && !hit.matches(':focus-within,:active') &&
          !opener?.contains(hit) && !hit.contains(opener ?? null) &&
          ${JSON.stringify(liveRoles)}.includes(hit.dataset.designRole);
      })()`);
      if (replacement) {
        await client.send('Input.dispatchMouseEvent', { type:'mouseMoved', x:-1, y:-1, button:'none' });
        outcome = await verifyOutcome();
      }
    }
    if (!delivered) {
      const lost = 'The edited field lost focus but the target received no click. Check for replaced descendants on change or blur. ';
      if (!outcome.code) outcome.code = 'ACTION-CLICK-LOST';
      outcome.detail = lost + outcome.detail;
    }
    let preserved: InteractionResult['preserved'];
    const focus = checks[i - independent.length]?.preserveVisual;
    if (focus && !outcome.code && !errors.length) {
      // Capture the visible frame before dismissal, without scrolling or
      // altering the preview. A clipped or occluded sample cannot be a reference.
      const clip = await client.evaluate<{
        x: number;
        y: number;
        width: number;
        height: number;
      } | null>(`(()=>{
        const {find,visible}=${inspect};
        const node=find(${JSON.stringify(focus)});
        if(!node || !visible(node))return null;
        const b=node.getBoundingClientRect(), x=Math.ceil(b.left), y=Math.ceil(b.top);
        const width=Math.floor(b.right)-x, height=Math.floor(b.bottom)-y;
        if(x<0 || y<0 || width<2 || height<2 || x+width>innerWidth || y+height>innerHeight)return null;
        for(const a of [.15,.5,.85])for(const b of [.15,.5,.85]){
          if(!node.contains(document.elementFromPoint(x+width*a,y+height*b)))return null;
        }
        return {x:x+scrollX,y:y+scrollY,width,height};
      })()`);
      if (clip) {
        const screenshot = 'steps/step-' + (results.length + 1) + '-region.png';
        mkdirSync(join(outputDir, 'steps'), { recursive: true });
        writeFileSync(join(outputDir, screenshot), await client.screenshot({ format: 'png', clip }));
        preserved = { id: focus, screenshot };
      } else {
        outcome.code = 'ACTION-REGION';
        outcome.detail = 'Cannot capture the full visible region ' + focus + ' before returning.';
      }
    }
    // Compare the same successful action before dismissal or any reveal
    // scroll. Keep the step index because a journey may reuse the trigger.
    const order = normalOrder && narrowScale && !outcome.code && !errors.length
      ? await client.evaluate<{ above: string; below: string }[]>(`(()=>{
          const {find,visible}=${inspect};
          // A successful action may disable its button while keeping it
          // visible as the selected or confirmed state.
          const rect = el => {
            if(!el || !visible(el))return null;
            const b=el.getBoundingClientRect();
            return el.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2)) ? b : null;
          };
          const trigger=find(${JSON.stringify(click)}), a=rect(trigger), pairs=[];
          if(!a)return [];
          for(const id of ${JSON.stringify([...new Set(expect.filter(e => !e.reveal).map(e => e.ueId))])}) {
            const node=find(id);
            if(!node || trigger.contains(node) || node.contains(trigger))continue;
            const b=rect(node);
            if(!b)continue;
            // Only compare stacked elements sharing a column. A wrapping
            // side-by-side row has no prior vertical order.
            if(Math.min(a.right,b.right)-Math.max(a.left,b.left)<Math.min(a.width,b.width)/2)continue;
            if(a.bottom<=b.top)pairs.push({above:${JSON.stringify(click)},below:id});
            else if(b.bottom<=a.top)pairs.push({above:id,below:${JSON.stringify(click)}});
          }
          return pairs;
        })()`)
      : [];
    let observedRoles: string[] = [];
    let controls: ControlEmphasis[] = [];
    if (mode === 'journey' && !errors.length) {
      const image = 'steps/step-' + (results.length + 1) + '.png';
      if (!outcome.code)
        ({ exposed: observedRoles, controls } = await checkLiveRoles(client, boardId, liveRoles, image, findings));
      const mismatch = await frameFindings(client, boardId, image);
      findings.push(...mismatch);
      if (samples && narrowScale) {
        const list = mismatch.find(f => f.id==='STATE-ROW-OVERLAP')?.ueId;
        const expansion = outcome.code==='ACTION-RESIZE' && resize?.axis==='height' && resize.minDelta>0
          ? resize.ueId : undefined;
        const frame = await flowSnapshot(client, i - independent.length, list, expansion).catch(()=>undefined);
        if (frame) samples.push(frame);
      }
    }
    // Check the actual receipt or panel before a round trip can hide it.
    // Preserve the click outcome and flag page overflow separately. A local
    // scroll area does not widen the document.
    const checkPageWidth = async (phase: string, image?: string) => {
      if (mode !== 'journey' || errors.length) return;
      const [viewport,width] = await client.evaluate<[number,number]>(
        '[document.documentElement.clientWidth,document.documentElement.scrollWidth]',
      );
      if (!viewport || width <= Math.max(viewport,target.pageWidth)+2) return;
      findings.push({
        boardId, ueId: click, id:'STATE-OVERFLOW', severity:'P1', layer:3, category:'layout',
        message:'Document grew from '+target.pageWidth+'px to '+width+'px in a '+viewport+
          'px viewport '+phase+' '+click+(narrowScale?' at '+narrowScale*100+'% text':'')+
          (image?' ('+image+')':'')+'.',
        fixHint:'Inspect wrapping, min-width and the available space after this action. Preserve content and controls. Keep intentional horizontal scrolling local to the object.',
      });
    };
    let opened: string | undefined;
    if (trip && !outcome.code && !errors.length) {
      opened = await capture();
      await checkPageWidth('after opening', opened);
      const dismiss = await client.evaluate<{ x: number; y: number } | null>(`(()=>{
        const {find,point}=${inspect};
        const close=find(${JSON.stringify(trip.close)});
        return find(${JSON.stringify(trip.panel)})?.contains(close) ? point(close) : null;
      })()`);
      if (dismiss) {
        for (const type of ['mousePressed', 'mouseReleased']) {
          await client.send('Input.dispatchMouseEvent', { type, ...dismiss, button: 'left', clickCount: 1 });
        }
      }
      // Never scroll the origin back ourselves, or a broken return would pass.
      const problem = dismiss
        ? await client.evaluate<string>(`(async()=>{
        const {find,point,visible,enabled,settling}=${inspect};
        const started=performance.now();
        do {
          await new Promise(resolve=>setTimeout(resolve,60));
          const panel = find(${JSON.stringify(trip.panel)});
          if (panel && visible(panel)) continue;
          const opener=find(${JSON.stringify(click)});
          if (performance.now()-started<900 && settling(opener)) continue;
          const p=point(opener);
          if (performance.now()-started>=180 && p && Math.abs(p.x-${x})<=2 && Math.abs(p.y-${y})<=2) return '';
        } while(performance.now()-started<1400);
        const panel=find(${JSON.stringify(trip.panel)});
        if (panel && visible(panel)) return 'The panel is still visible after dismissal.';
        const opener=find(${JSON.stringify(click)});
        if (!opener) return 'Original trigger missing or ambiguous after dismissal.';
        if (!visible(opener)) return 'Original trigger hidden after dismissal.';
        if (!enabled(opener)) return 'Original trigger disabled after dismissal.';
        const b=opener.getBoundingClientRect(), cx=b.left+b.width/2, cy=b.top+b.height/2;
        if (cx<0 || cx>=innerWidth || cy<0 || cy>=innerHeight)
          return 'Original trigger center is outside the viewport after dismissal. Restore the previous list scroll position.';
        if (!point(opener)) return 'Original trigger center is covered or clipped after dismissal.';
        const dx=Math.round((cx-${x})*10)/10,dy=Math.round((cy-${y})*10)/10;
        return 'Original trigger is reachable but moved after dismissal (dx '+dx+', dy '+dy+' CSS px). Inspect scroll restoration and any inserted feedback.';
      })()`)
        : 'Dismiss control missing, disabled or covered inside the opened surface.';
      if (problem) {
        outcome.code = 'ACTION-RETURN';
        outcome.detail = problem;
      } else {
        outcome.effect = 'round-trip';
        outcome.detail = 'Verified visible panel content and return to the opener.';
      }
    }
    const changedRows = beforeRows.length && !outcome.code && !errors.length
      ? await sampleRows(client) : [];
    const screenshot =
      mode === 'journey' || radioSetup || outcome.code === 'ACTION-HIDDEN' || outcome.effect === 'feedback-only'
        ? await capture(opened ? '-return' : '')
        : undefined;
    await checkPageWidth(opened ? 'after returning from' : 'after', screenshot);
    const revealed: NonNullable<InteractionResult['revealed']> = [];
    if (!outcome.code && !errors.length) {
      for (const expected of expect.filter((c) => c.reveal)) {
        const context = expected.alongside
          ? await client.evaluate<string>('(' + readInContext.toString() + ')(' + localElement.toString() + ',' +
            visibleBounds.toString() + ',' + JSON.stringify(expected) + ')')
          : '';
        const reached = expected.alongside ? !context : await client.evaluate<boolean>(
          '(' +
            scrollToResult.toString() +
            ')(' +
            localElement.toString() +
            ',' +
            JSON.stringify(expected) +
            ')',
        );
        revealed.push({
          id: expected.ueId,
          screenshot: await capture('-reveal-' + (revealed.length + 1)),
          ...(expected.alongside ? { context: reached ? 'visible' as const : 'lost' as const } : {}),
        });
        // Keep matching frame positions for later rows even if the first one failed.
        if (!reached && !outcome.code) {
          outcome.code = expected.alongside ? 'ACTION-CONTEXT' : 'ACTION-REVEAL';
          outcome.detail = context || 'Expected text could not be reached by scrolling to ' + expected.ueId + '.';
        }
        if (!reached && !expected.alongside) break;
      }
    }
    if (displacement && outcome.code)
      outcome.detail = displacement + ' Check change/blur handlers and scrolling. ' + outcome.detail;
    if (errors.length) record(click, mode, 'ACTION-ERROR', errors.splice(0).join(' ').slice(0, 320));
    else record(click, mode, outcome.code, outcome.detail);
    const result = results[results.length - 1]!;
    if (radioSetup) result.radioSetup = radioSetup;
    if (!result.passed && outcome.repair) result.repair = outcome.repair;
    if (result.passed && outcome.expansion) result.expansion = outcome.expansion;
    if (result.passed && outcome.effect) result.effect = outcome.effect;
    if (revealed.length) result.revealed = revealed;
    if (preserved) result.preserved = preserved;
    if (opening) result.opening = opening;
    if (filterScreenshot) result.filterScreenshot = filterScreenshot;
    if (opened) result.returnScreenshot = screenshot;
    if (opened || screenshot) result.screenshot = opened ?? screenshot;
    if (result.passed && screenshot && changedRows.length)
      findings.push(...rowChanges(beforeRows, changedRows, boardId, screenshot, narrowScale));
    if (result.passed && result.screenshot && !narrowScale && controls.length) result.controls = controls;
    if (result.passed && result.screenshot && observedRoles.length) result.observedRoles = observedRoles;
    if (normalOrder && result.passed && result.screenshot && order.length) {
      const file = result.screenshot;
      if (narrowScale === 1) normalOrder.set(i, order.map(pair => ({ ...pair, screenshot: file })));
      if (narrowScale === 2) {
        const reversed = normalOrder.get(i)?.find(a => order.some(b => a.above === b.below && a.below === b.above));
        if (reversed) findings.push({
          id: 'ACTION-READING-ORDER', severity: 'P2', boardId, ueId: click, category: 'layout', layer: 3,
          message: 'At 320px, ' + reversed.above + ' moves from above ' + reversed.below +
            ' to below it at 200% text. Compare ' + reversed.screenshot + ' and ' + file + '.',
          fixHint: 'Check the visual sequence against keyboard order. Keep the action and result together. Avoid hints that rely on their relative positions.',
        });
      }
    }
  }
}
