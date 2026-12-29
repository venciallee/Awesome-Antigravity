/**
 * Plane 1 Open Shadow DOM Board Mounter:
 * - Shared singleton `CSSStyleSheet`s for base cascade, tokens, packs, and live tweaks (P1-2)
 * - Strict 2-pass Read/Write `extractLayersTwoPass()` (eliminates O(N) interleaved reflows)
 * - Cached `lockedUeIds` per board (eliminates per-frame `shadow.querySelector` reads)
 * - Bounded LRU `htmlCache` (prevents unbounded RAM growth across large workspaces & project switches)
 * - Respects active `HydrationPool.getBudget().hydrateFrameBudgetMs` during time-sliced hydration
 */

import type { Rect2D } from '../camera.ts';
import type { HydrationPool, LodTier } from '../lod.ts';
import { CSS_CASCADE_LAYER_ORDER } from './constants.ts';
import {
  classifyLayerKind,
  deriveLayerName,
  fnv1aHash32,
  formatOverrideCssBlock,
  formatTweaksCssBlock,
} from './protocol-adapters.ts';
import type {
  BoardManifestItem,
  CachedBoardHtml,
  LayerNodeSummary,
  MountedBoardState,
  TweakControlSpec,
} from './types.ts';

export interface BoardMounterMountedRecord extends MountedBoardState {
  boardSheet?: CSSStyleSheet;
  overrideSheet?: CSSStyleSheet;
  lockedUeIds: Set<string>;
  layersExtracted: boolean;
  /** The board's own intended surface mode (independent of dark/light IDE shell). */
  naturalSurfaceMode: 'light' | 'dark';
  /** Currently active surface mode (naturalSurfaceMode unless user clicked preview override). */
  resolvedSurfaceMode: 'light' | 'dark';
  /** Original dominant background color from manifest for restoring light/dark canvas backdrop. */
  dominantBg?: string;
  isDeviceFramed: boolean;
}

const DEVICE_FRAME_TAG_SELECTOR = 'ag-miniprogram-frame, ag-ios-frame, ag-android-frame, ag-window-frame';

/**
 * Computes WCAG relative luminance (0 = pure black, 1 = pure white) for common CSS color formats
 * (`#RGB`, `#RRGGBB`, `#RRGGBBAA`, `rgb(...)`, `rgba(...)`, and `white`/`black` keywords).
 * Returns `null` if the string cannot be parsed into an opaque/semi-opaque RGB color.
 */
export function computeCssColorLuminance(rawColor?: string | null): number | null {
  if (!rawColor || typeof rawColor !== 'string') return null;
  const trimmed = rawColor.trim().toLowerCase();
  if (!trimmed || trimmed === 'transparent') return null;
  if (trimmed === 'white') return 1;
  if (trimmed === 'black') return 0;

  let r: number;
  let g: number;
  let b: number;

  const hex3 = /^#([0-9a-f]{3})$/.exec(trimmed);
  const hex6 = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(trimmed);
  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(
    trimmed,
  );

  if (hex3?.[1]) {
    r = Number.parseInt(hex3[1][0]! + hex3[1][0]!, 16) / 255;
    g = Number.parseInt(hex3[1][1]! + hex3[1][1]!, 16) / 255;
    b = Number.parseInt(hex3[1][2]! + hex3[1][2]!, 16) / 255;
  } else if (hex6?.[1]) {
    r = Number.parseInt(hex6[1].slice(0, 2), 16) / 255;
    g = Number.parseInt(hex6[1].slice(2, 4), 16) / 255;
    b = Number.parseInt(hex6[1].slice(4, 6), 16) / 255;
  } else if (rgbMatch) {
    const alphaRaw = rgbMatch[4];
    if (alphaRaw !== undefined) {
      const alpha = alphaRaw.endsWith('%')
        ? Number.parseFloat(alphaRaw) / 100
        : Number.parseFloat(alphaRaw);
      if (Number.isFinite(alpha) && alpha <= 0.01) return null;
    }
    r = Math.max(0, Math.min(255, Number.parseFloat(rgbMatch[1]!))) / 255;
    g = Math.max(0, Math.min(255, Number.parseFloat(rgbMatch[2]!))) / 255;
    b = Math.max(0, Math.min(255, Number.parseFloat(rgbMatch[3]!))) / 255;
  } else {
    return null;
  }

  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/**
 * Resolves a board's intended surface mode WITHOUT letting the IDE's dark/light shell invert it.
 * Priority:
 *  1. Explicit user preview override (only when user clicked the preview theme toggle in Canvas/Tweaks)
 *  2. Explicit `data-surface-mode="light|dark"` (or device-frame `theme`/`appearance`) in board HTML
 *  3. Explicit `board.surfaceMode` in manifest
 *  4. `board.dominantBg` relative luminance (`< 0.4` => `'dark'`, else `'light'`)
 *  5. Fallback `'light'`
 */
export function resolveBoardSurfaceMode(
  board: Pick<BoardManifestItem, 'dominantBg' | 'surfaceMode'>,
  html?: string,
  userOverride?: 'light' | 'dark' | null,
): 'light' | 'dark' {
  if (userOverride === 'light' || userOverride === 'dark') {
    return userOverride;
  }
  if (typeof html === 'string' && html.length > 0) {
    const explicitMode = /\bdata-surface-mode\s*=\s*["'](light|dark)["']/i.exec(html);
    if (explicitMode?.[1]) {
      return explicitMode[1].toLowerCase() === 'dark' ? 'dark' : 'light';
    }
    const frameMode =
      /<ag-(?:ios|android|miniprogram|window)-frame\b[^>]*\b(?:theme|appearance)\s*=\s*["'](light|dark)["']/i.exec(
        html,
      );
    if (frameMode?.[1]) {
      return frameMode[1].toLowerCase() === 'dark' ? 'dark' : 'light';
    }
  }
  if (board.surfaceMode === 'light' || board.surfaceMode === 'dark') {
    return board.surfaceMode;
  }
  const lum = computeCssColorLuminance(board.dominantBg);
  if (lum !== null) {
    return lum < 0.4 ? 'dark' : 'light';
  }
  return 'light';
}

export interface BoardMounterHost {
  worldLayerEl: HTMLElement;
  getZoom: () => number;
  getSurfaceMode: () => 'light' | 'dark';
  getShowRawDom: () => boolean;
  getLocalOverrides: (boardId: string) => ReadonlyMap<string, Record<string, string>> | undefined;
  onBoardMounted?: (boardId: string, mounted: BoardMounterMountedRecord) => void;
  onBoardUnmounted?: (boardId: string) => void;
}

export interface BoardMounterOptions {
  maxHtmlCacheEntries?: number;
}

interface PendingLayerNode {
  el: Element;
  tag: string;
  ueId: string;
  depth: number;
  astPath: string;
  isChrome: boolean;
}

const BASE_HOST_CASCADE_CSS =
  `${CSS_CASCADE_LAYER_ORDER}\n` +
  `:host { display: block; width: 100%; height: 100%; container-type: inline-size; position: relative; }
   :where(ag-ios-frame *, ag-android-frame *) { scrollbar-width: none; }
   :where(ag-ios-frame *, ag-android-frame *)::-webkit-scrollbar { display: none; }`;

function createConstructableSheet(initialCss: string): CSSStyleSheet | null {
  try {
    if (typeof CSSStyleSheet === 'function') {
      const sheet = new CSSStyleSheet();
      if (typeof sheet.replaceSync === 'function') {
        sheet.replaceSync(initialCss);
        return sheet;
      }
    }
  } catch {
    // Environment does not support constructable CSSStyleSheet
  }
  return null;
}

export class BoardMounter {
  private readonly host: BoardMounterHost;
  private readonly hydrationPool: HydrationPool;
  private readonly mountedBoards = new Map<string, BoardMounterMountedRecord>();
  private readonly mountedIdSet = new Set<string>();
  private readonly htmlCache = new Map<string, CachedBoardHtml>();
  private readonly pendingHydrateQueue: string[] = [];

  private maxHtmlCacheEntries: number;
  private tokensCss = '';
  private packCss = '';
  private tweaksCss = '';
  private userSurfaceModeOverride: 'light' | 'dark' | null = null;

  // Shared singleton CSSStyleSheets reused across ALL mounted Shadow DOM artboards
  private readonly sharedBaseSheet: CSSStyleSheet | null;
  private readonly sharedTokensSheet: CSSStyleSheet | null;
  private readonly sharedPackSheet: CSSStyleSheet | null;
  private readonly sharedTweaksSheet: CSSStyleSheet | null;

  constructor(
    host: BoardMounterHost,
    hydrationPool: HydrationPool,
    opts: BoardMounterOptions = {},
  ) {
    this.host = host;
    this.hydrationPool = hydrationPool;
    this.maxHtmlCacheEntries = Math.max(4, opts.maxHtmlCacheEntries ?? 32);

    this.sharedBaseSheet = createConstructableSheet(BASE_HOST_CASCADE_CSS);
    this.sharedTokensSheet = this.sharedBaseSheet ? createConstructableSheet('') : null;
    this.sharedPackSheet = this.sharedBaseSheet ? createConstructableSheet('') : null;
    this.sharedTweaksSheet = this.sharedBaseSheet ? createConstructableSheet('') : null;
  }

  public getSharedStyleSheets(): {
    base: CSSStyleSheet | null;
    tokens: CSSStyleSheet | null;
    pack: CSSStyleSheet | null;
    tweaks: CSSStyleSheet | null;
  } {
    return {
      base: this.sharedBaseSheet,
      tokens: this.sharedTokensSheet,
      pack: this.sharedPackSheet,
      tweaks: this.sharedTweaksSheet,
    };
  }

  public setTokensCss(css: string): void {
    if (this.tokensCss === css) return;
    this.tokensCss = css;
    if (this.sharedTokensSheet) {
      this.sharedTokensSheet.replaceSync(css);
    } else {
      this.syncFallbackSharedStyle('ue-tokens-style', css);
    }
  }

  public setPackCss(css: string): void {
    if (this.packCss === css) return;
    this.packCss = css;
    if (this.sharedPackSheet) {
      this.sharedPackSheet.replaceSync(css);
    } else {
      this.syncFallbackSharedStyle('ue-pack-style', css);
    }
  }

  public setTweaksControls(controls: readonly TweakControlSpec[]): void {
    const css = formatTweaksCssBlock(controls);
    if (this.tweaksCss === css) return;
    this.tweaksCss = css;
    if (this.sharedTweaksSheet) {
      this.sharedTweaksSheet.replaceSync(css);
    } else {
      this.syncFallbackSharedStyle('ue-tweaks-style', css);
    }
  }

  public setMaxHtmlCacheEntries(max: number): number {
    this.maxHtmlCacheEntries = Math.max(4, Math.floor(max));
    let evicted = 0;
    while (this.htmlCache.size > this.maxHtmlCacheEntries) {
      const oldestKey = this.htmlCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.htmlCache.delete(oldestKey);
      evicted++;
    }
    return evicted;
  }

  public setHtmlCache(boardId: string, entry: CachedBoardHtml): void {
    if (this.htmlCache.has(boardId)) {
      this.htmlCache.delete(boardId);
    }
    this.htmlCache.set(boardId, entry);
    while (this.htmlCache.size > this.maxHtmlCacheEntries) {
      const oldestKey = this.htmlCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.htmlCache.delete(oldestKey);
    }
  }

  public getHtmlCache(boardId: string): CachedBoardHtml | undefined {
    const entry = this.htmlCache.get(boardId);
    if (!entry) return undefined;
    // Refresh LRU recency
    this.htmlCache.delete(boardId);
    this.htmlCache.set(boardId, entry);
    return entry;
  }

  public hasHtmlCache(boardId: string): boolean {
    return this.htmlCache.has(boardId);
  }

  public deleteHtmlCache(boardId: string): void {
    this.htmlCache.delete(boardId);
  }

  public getHtmlCacheSize(): number {
    return this.htmlCache.size;
  }

  public getMounted(boardId: string): BoardMounterMountedRecord | undefined {
    return this.mountedBoards.get(boardId);
  }

  public hasMounted(boardId: string): boolean {
    return this.mountedBoards.has(boardId);
  }

  public getMountedIds(): string[] {
    return Array.from(this.mountedBoards.keys());
  }

  public getMountedIdSet(): ReadonlySet<string> {
    return this.mountedIdSet;
  }

  public getMountedCount(): number {
    return this.mountedBoards.size;
  }

  public values(): IterableIterator<BoardMounterMountedRecord> {
    return this.mountedBoards.values();
  }

  /** O(1) cached element lock query (eliminates per-frame `shadow.querySelector`). */
  public isElementLocked(boardId: string, ueId: string): boolean {
    return this.mountedBoards.get(boardId)?.lockedUeIds.has(ueId) ?? false;
  }

  public setElementLockedCached(boardId: string, ueId: string, locked: boolean): void {
    const mounted = this.mountedBoards.get(boardId);
    if (!mounted) return;
    if (locked) {
      mounted.lockedUeIds.add(ueId);
    } else {
      mounted.lockedUeIds.delete(ueId);
    }
  }

  public enqueueHydrate(boardId: string): void {
    if (!this.pendingHydrateQueue.includes(boardId)) {
      this.pendingHydrateQueue.push(boardId);
    }
  }

  public hasPendingHydrations(): boolean {
    return this.pendingHydrateQueue.length > 0;
  }

  public drainHydrationQueue(params: {
    boardsById: Readonly<Record<string, BoardManifestItem>>;
    boardTiers: ReadonlyMap<string, LodTier>;
    selectedBoardId: string | null;
    isGesturing: boolean;
    nowMs: number;
  }): number {
    if (params.isGesturing || this.pendingHydrateQueue.length === 0) return 0;
    const budgetMs = this.hydrationPool.getBudget().hydrateFrameBudgetMs;
    const deadline = performance.now() + budgetMs;
    let hydrated = 0;

    while (this.pendingHydrateQueue.length > 0 && performance.now() < deadline) {
      const boardId = this.pendingHydrateQueue.shift();
      if (!boardId) break;
      const board = params.boardsById[boardId];
      const cached = this.getHtmlCache(boardId);
      if (!board || !cached) continue;
      if (params.boardTiers.get(boardId) !== 'lod2' && boardId !== params.selectedBoardId) continue;

      this.mountBoard(board, cached, params.nowMs);
      hydrated++;
    }
    return hydrated;
  }

  public mountBoard(
    board: BoardManifestItem,
    cached: CachedBoardHtml,
    nowMs: number,
  ): BoardMounterMountedRecord {
    const existing = this.mountedBoards.get(board.id);
    if (existing && existing.contentHash === cached.contentHash) {
      this.hydrationPool.touch(board.id, nowMs);
      return existing;
    }

    if (existing) {
      existing.hostEl.remove();
      this.mountedBoards.delete(board.id);
      this.mountedIdSet.delete(board.id);
    }

    const hostEl = document.createElement('div');
    hostEl.className = 'artboard-host';
    hostEl.dataset.boardId = board.id;
    const isDeviceFramed = /<ag-(?:ios|android|miniprogram|window)-frame\b/i.test(cached.html);
    const naturalSurfaceMode = resolveBoardSurfaceMode(board, cached.html, null);
    const resolvedSurfaceMode = this.userSurfaceModeOverride ?? naturalSurfaceMode;
    if (isDeviceFramed) {
      hostEl.dataset.framed = 'true';
      if (/<ag-(ios|android)-frame\b/i.test(cached.html)) hostEl.dataset.deviceFrame = 'true';
    } else if (board.dominantBg && !this.userSurfaceModeOverride) {
      hostEl.style.background = board.dominantBg;
    }
    hostEl.setAttribute('data-surface-mode', resolvedSurfaceMode);
    hostEl.dataset.naturalSurfaceMode = naturalSurfaceMode;
    hostEl.style.width = `${board.w}px`;
    hostEl.style.height = `${board.h}px`;
    hostEl.style.transform = `translate3d(${board.x}px, ${board.y}px, 0)`;

    const shadow = hostEl.attachShadow({ mode: 'open' });
    const overridesMap = this.host.getLocalOverrides(board.id) ?? new Map<string, Record<string, string>>();
    const overridesCss = formatOverrideCssBlock(overridesMap);
    const wrappedBoardCss = cached.css ? `@layer board {\n${cached.css}\n}` : '';

    const overridesStyleEl = document.createElement('style');
    overridesStyleEl.id = 'ue-overrides';

    let boardSheet: CSSStyleSheet | undefined;
    let overrideSheet: CSSStyleSheet | undefined;
    let usedAdopted = false;

    if (
      this.sharedBaseSheet &&
      this.sharedTokensSheet &&
      this.sharedPackSheet &&
      this.sharedTweaksSheet &&
      'adoptedStyleSheets' in shadow
    ) {
      try {
        boardSheet = createConstructableSheet(wrappedBoardCss) ?? undefined;
        overrideSheet = createConstructableSheet(overridesCss) ?? undefined;
        if (boardSheet && overrideSheet) {
          shadow.adoptedStyleSheets = [
            this.sharedBaseSheet,
            this.sharedTokensSheet,
            this.sharedPackSheet,
            boardSheet,
            overrideSheet,
            this.sharedTweaksSheet,
          ];
          usedAdopted = true;
        }
      } catch {
        usedAdopted = false;
      }
    }

    if (!usedAdopted) {
      const baseStyle = document.createElement('style');
      baseStyle.textContent = BASE_HOST_CASCADE_CSS;
      const tokensStyle = document.createElement('style');
      tokensStyle.id = 'ue-tokens-style';
      tokensStyle.textContent = this.tokensCss;
      const packStyle = document.createElement('style');
      packStyle.id = 'ue-pack-style';
      packStyle.textContent = this.packCss;
      const boardStyle = document.createElement('style');
      boardStyle.id = 'ue-board-style';
      boardStyle.textContent = wrappedBoardCss;
      const tweaksStyle = document.createElement('style');
      tweaksStyle.id = 'ue-tweaks-style';
      tweaksStyle.textContent = this.tweaksCss;
      shadow.append(baseStyle, tokensStyle, packStyle, boardStyle, tweaksStyle);
      overridesStyleEl.textContent = overridesCss;
    }

    const contentWrap = document.createElement('div');
    contentWrap.style.cssText = 'width:100%;height:100%;position:relative;';
    contentWrap.innerHTML = cached.html;
    this.syncFrameElementsSurfaceMode(contentWrap, resolvedSurfaceMode, Boolean(this.userSurfaceModeOverride));
    shadow.appendChild(contentWrap);

    if (!usedAdopted) {
      shadow.appendChild(overridesStyleEl);
    }

    this.host.worldLayerEl.appendChild(hostEl);

    // Defer expensive getComputedStyle/getBoundingClientRect layer extraction until the user
    // actually interacts with or inspects this board (eliminates 80–250ms scroll mount jank).
    const domNodeCount =
      typeof contentWrap.getElementsByTagName === 'function'
        ? Math.max(1, contentWrap.getElementsByTagName('*').length)
        : 1;

    const record: BoardMounterMountedRecord = {
      boardId: board.id,
      hostEl,
      shadow,
      overridesStyleEl,
      boardSheet,
      overrideSheet,
      contentHash: cached.contentHash,
      domNodeCount,
      layers: [],
      localRectsByUeId: new Map(),
      lockedUeIds: new Set(),
      layersExtracted: false,
      naturalSurfaceMode,
      resolvedSurfaceMode,
      dominantBg: board.dominantBg,
      isDeviceFramed,
    };

    this.mountedBoards.set(board.id, record);
    this.mountedIdSet.add(board.id);
    this.hydrationPool.recordMounted(board.id, domNodeCount, cached.contentHash, nowMs);
    this.host.onBoardMounted?.(board.id, record);
    return record;
  }

  public ensureLayersExtracted(board: BoardManifestItem): BoardMounterMountedRecord | undefined {
    const mounted = this.mountedBoards.get(board.id);
    if (!mounted) return undefined;
    if (mounted.layersExtracted) return mounted;
    const res = this.extractLayersTwoPass(board, mounted.hostEl, mounted.shadow);
    mounted.layers = res.layers;
    mounted.localRectsByUeId = res.localRectsByUeId;
    mounted.domNodeCount = res.domNodeCount;
    mounted.lockedUeIds = res.lockedUeIds;
    mounted.layersExtracted = true;
    this.hydrationPool.recordMounted(
      board.id,
      res.domNodeCount,
      mounted.contentHash,
      typeof performance !== 'undefined' ? performance.now() : Date.now(),
    );
    return mounted;
  }

  public unmountBoard(boardId: string): void {
    const mounted = this.mountedBoards.get(boardId);
    if (!mounted) return;
    mounted.hostEl.remove();
    this.mountedBoards.delete(boardId);
    this.mountedIdSet.delete(boardId);
    this.hydrationPool.recordUnmounted(boardId);
    this.host.onBoardUnmounted?.(boardId);
  }

  public updateBoardOverrides(
    boardId: string,
    overrides: ReadonlyMap<string, Record<string, string>>,
  ): void {
    const mounted = this.mountedBoards.get(boardId);
    if (!mounted) return;
    const css = formatOverrideCssBlock(overrides);
    if (mounted.overrideSheet) {
      mounted.overrideSheet.replaceSync(css);
    } else {
      mounted.overridesStyleEl.textContent = css;
    }
  }

  public updateBoardTransform(boardId: string, x: number, y: number, w: number, h: number): void {
    const mounted = this.mountedBoards.get(boardId);
    if (!mounted) return;
    mounted.hostEl.style.width = `${w}px`;
    mounted.hostEl.style.height = `${h}px`;
    mounted.hostEl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }

  /**
   * Explicitly override mounted boards' preview surface mode (ONLY when the user clicks
   * a preview-theme switch inside Canvas/Tweaks; pass `null` to restore each board's natural mode).
   */
  public setUserSurfaceModeOverride(theme: 'light' | 'dark' | null): void {
    this.userSurfaceModeOverride = theme;
    for (const m of this.mountedBoards.values()) {
      const nextMode = theme ?? m.naturalSurfaceMode;
      m.resolvedSurfaceMode = nextMode;
      m.hostEl.setAttribute('data-surface-mode', nextMode);
      if (!m.isDeviceFramed) {
        if (!theme && m.dominantBg) {
          m.hostEl.style.background = m.dominantBg;
        } else if (theme && theme !== m.naturalSurfaceMode) {
          m.hostEl.style.background = '';
        } else if (m.dominantBg) {
          m.hostEl.style.background = m.dominantBg;
        }
      }
      this.syncFrameElementsSurfaceMode(m.shadow, nextMode, theme !== null, theme === null);
    }
  }

  public getUserSurfaceModeOverride(): 'light' | 'dark' | null {
    return this.userSurfaceModeOverride;
  }

  /** Backward-compatible explicit preview override setter. */
  public setSurfaceMode(theme: 'light' | 'dark'): void {
    this.setUserSurfaceModeOverride(theme);
  }

  private syncFrameElementsSurfaceMode(
    root: ParentNode,
    mode: 'light' | 'dark',
    forceOverride: boolean,
    restoreNatural = false,
  ): void {
    if (typeof root.querySelectorAll !== 'function') return;
    const frames = root.querySelectorAll(DEVICE_FRAME_TAG_SELECTOR);
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      if (!frame) continue;
      if (restoreNatural) {
        const authorMode = frame.getAttribute('data-ag-author-surface-mode');
        frame.setAttribute('data-surface-mode', authorMode || mode);
      } else if (forceOverride) {
        frame.setAttribute('data-surface-mode', mode);
      } else {
        const existing = frame.getAttribute('data-surface-mode');
        if (existing === 'light' || existing === 'dark') {
          frame.setAttribute('data-ag-author-surface-mode', existing);
        } else {
          frame.setAttribute('data-surface-mode', mode);
        }
      }
    }
  }

  /**
   * Strict 2-pass Read/Write Shadow DOM layer extractor (P1-2):
   * - Pass 1 (Write-only, 0 layout reads): walks DOM, assigns missing `data-ue-id`, indexes `lockedUeIds`.
   * - Pass 2 (Read-only, 1 layout calc): measures `hostRect` once, then reads all `getComputedStyle` & `getBoundingClientRect`.
   */
  public extractLayersTwoPass(
    board: BoardManifestItem,
    hostEl: HTMLElement,
    shadow: ShadowRoot,
  ): {
    layers: LayerNodeSummary[];
    localRectsByUeId: Map<string, Rect2D>;
    domNodeCount: number;
    lockedUeIds: Set<string>;
  } {
    const pending: PendingLayerNode[] = [];
    const lockedUeIds = new Set<string>();
    const showRawDom = this.host.getShowRawDom();
    let domNodeCount = 0;

    // Pass 1: Pure DOM walk + missing `data-ue-id` writes (ZERO layout/style reads!)
    const walkWritePass = (el: Element, depth: number, pathPrefix: string, idx: number): void => {
      domNodeCount++;
      const tag = el.tagName.toLowerCase();
      if (tag === 'style' || tag === 'script' || tag === 'link' || tag === 'meta' || tag === 'template') {
        return;
      }

      const astPath = pathPrefix ? `${pathPrefix}/${tag}[${idx}]` : `${tag}[${idx}]`;
      const isChrome = el.getAttribute('data-ue-chrome') === 'true';
      let ueId = el.getAttribute('data-ue-id');
      if (!ueId) {
        ueId = `tmp_${fnv1aHash32(`${board.id}:${astPath}`).slice(0, 6)}`;
        el.setAttribute('data-ue-id', ueId);
      }
      if (el.getAttribute('data-ue-locked') === 'true') {
        lockedUeIds.add(ueId);
      }

      pending.push({ el, tag, ueId, depth, astPath, isChrome });

      if (tag === 'svg' && !showRawDom) return;
      const children = el.children;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (child) walkWritePass(child, depth + 1, astPath, i);
      }
    };

    const rootWrap = shadow.querySelector('div');
    if (rootWrap) {
      const kids = rootWrap.children;
      for (let i = 0; i < kids.length; i++) {
        const child = kids[i];
        if (child) walkWritePass(child, 1, '', i);
      }
    }

    // Pass 2: Pure batched Read-only pass (1 single style/layout pass for the whole board)
    const hostRect = hostEl.getBoundingClientRect();
    const z = Math.max(0.001, this.host.getZoom());
    const layers: LayerNodeSummary[] = [];
    const localRectsByUeId = new Map<string, Rect2D>();

    for (let i = 0; i < pending.length; i++) {
      const item = pending[i];
      if (!item) continue;
      const cs = window.getComputedStyle(item.el);
      const r = item.el.getBoundingClientRect();
      const localRect: Rect2D = {
        x: (r.left - hostRect.left) / z,
        y: (r.top - hostRect.top) / z,
        w: r.width / z,
        h: r.height / z,
      };
      localRectsByUeId.set(item.ueId, localRect);

      const kind = classifyLayerKind(item.el, item.tag, cs);
      const isPassThrough =
        !showRawDom &&
        item.tag === 'div' &&
        kind === 'frame' &&
        !item.el.getAttribute('data-ue-name') &&
        cs.backgroundColor === 'rgba(0, 0, 0, 0)' &&
        cs.borderWidth === '0px' &&
        item.el.children.length === 1;

      if (!isPassThrough && !item.isChrome) {
        layers.push({
          ueId: item.ueId,
          boardId: board.id,
          tag: item.tag,
          name: deriveLayerName(item.el, item.tag),
          kind,
          depth: item.depth,
          localRect,
          visible: cs.display !== 'none' && cs.visibility !== 'hidden',
          astPath: item.astPath,
        });
      }
    }

    return { layers, localRectsByUeId, domNodeCount, lockedUeIds };
  }

  /** Unmount all boards and clear caches (e.g., on project switch). */
  public reset(): void {
    for (const id of Array.from(this.mountedBoards.keys())) {
      this.unmountBoard(id);
    }
    this.htmlCache.clear();
    this.pendingHydrateQueue.length = 0;
  }

  public dispose(): void {
    this.reset();
  }

  private syncFallbackSharedStyle(styleId: string, css: string): void {
    for (const mounted of this.mountedBoards.values()) {
      const el = mounted.shadow.getElementById?.(styleId) ?? mounted.shadow.querySelector(`#${styleId}`);
      if (el) el.textContent = css;
    }
  }
}
