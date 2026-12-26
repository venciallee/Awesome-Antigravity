/**
 * AGY Design — Mobile & Responsive Studio UE Controller (`runtime/ui/mobile-ui.ts`).
 *
 * Clean UE separation: owns DOM chrome for
 * - Transient top-right floating zoom badge (`#zoom-badge`)
 * - Floating horizontal scrollable element context property bar (`#context-prop-bar`) + inline token picker (`#context-prop-popover`)
 * - Bottom floating 7-tool pill dock (`#mobile-tool-dock`)
 * - Half-sheet drawers (`#mobile-half-sheet`: Pages, Tweaks, Comments, Share)
 * - 1/N Focus Pager & Interactive Play Mode (`#focus-pager-overlay`)
 * - Crash / Offline Retry Banner (`#canvas-error-banner`)
 *
 * Zero external CDN, zero browser storage, zero dynamic eval.
 */

import type { CameraState, Point2D, Rect2D, ViewportSize } from './camera.ts';
import { clampNumber, projectWorldRectToScreen } from './camera.ts';
import type { FlowEdge } from './flow-layer.ts';
import { escapeHtml } from './ue/dom-utils.ts';

export type MobileSheetKind = 'pages' | 'tweaks' | 'comments' | 'share';
export type MobileInsertKind = 'text' | 'frame' | 'rect' | 'sticky';

export interface MobileBoardSummary {
  id: string;
  label: string;
  platform: string;
  x: number;
  y: number;
  w: number;
  h: number;
  dominantBg?: string;
  hidden?: boolean;
  status?: string;
  contentHash: string;
}

export interface MobileTweakControl {
  key: string;
  label: string;
  cssVar?: string;
  type: 'color' | 'range' | 'select' | 'boolean' | 'text';
  value: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: string[];
}

export interface MobileCommentSummary {
  id: string;
  screenLabel: string;
  ueId: string;
  text: string;
  resolved: boolean;
}

export interface MobileUiHost {
  getViewportSize: () => ViewportSize;
  getCameraState: () => CameraState;
  getVisibleBoards: () => MobileBoardSummary[];
  getBoardById: (boardId: string) => MobileBoardSummary | undefined;
  getSelectedBoardId: () => string | null;
  getSelectedUeId: () => string | null;
  getSelectedElement: () => { board: MobileBoardSummary; localRect: Rect2D; el: HTMLElement } | null;
  getTokensCss: () => string;
  getPackCss: () => string;
  getTweaksCss: () => string;
  getTweaksControls: () => MobileTweakControl[];
  getComments: () => MobileCommentSummary[];
  getFlowEdgesForBoard: (boardId: string) => FlowEdge[];
  getCachedBoardHtml: (boardId: string) => { html: string; css: string } | undefined;
  getThumbnailDataUri: (boardId: string) => string | undefined;
  isBoardMounted: (boardId: string) => boolean;
  fetchBoardHtml: (boardId: string) => Promise<void>;
  onSelectAndPanBoard: (boardId: string) => void;
  onSetTool: (tool: 'select' | 'hand' | 'comment') => void;
  onArmInsertTool: (kind: MobileInsertKind | null) => void;
  onInsertElement: (boardId: string, kind: MobileInsertKind) => void;
  onApplyStyle: (boardId: string, ueId: string, styles: Record<string, string>, flush: 'immediate' | 'debounced') => void;
  onToggleLock: (boardId: string, ueId: string, nextLocked: boolean) => void;
  onDeleteElement: (boardId: string, ueId: string) => void;
  onApplyTweak: (key: string, value: string | number | boolean, flush: 'immediate' | 'debounced') => void;
  onExportFormat: (format: string) => void;
  onRetryLoad: () => void;
  onShowToast: (msg: string) => void;
  onRequestRender: () => void;
}

export class MobileUiController {
  private readonly host: MobileUiHost;
  private readonly ac = new AbortController();
  private activePropPopover: 'fill' | 'size' | 'radius' | 'padding' | null = null;
  private activeSheet: MobileSheetKind | null = null;
  private contextBarOpen = false;
  private cachedContextBarWidth = 340;
  private lastContextBarTop = 64;
  private pagerOpen = false;
  private pagerPlayMode = false;
  private pagerBoardId: string | null = null;
  private pagerTouchStart: Point2D | null = null;
  private zoomBadgeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(host: MobileUiHost) {
    this.host = host;
    this.bindControls();
  }

  public dispose(): void {
    this.ac.abort();
    if (this.zoomBadgeTimer) {
      clearTimeout(this.zoomBadgeTimer);
      this.zoomBadgeTimer = null;
    }
  }

  public isFocusPagerOpen(): boolean {
    return this.pagerOpen;
  }

  public isHalfSheetOpen(): boolean {
    return this.activeSheet !== null;
  }

  public syncPagerCounterBadge(): void {
    const mobilePagerBtn = document.getElementById('btn-mobile-pager');
    if (!mobilePagerBtn) return;
    const boards = this.host.getVisibleBoards();
    const sel = this.host.getSelectedBoardId();
    const idx = sel ? Math.max(0, boards.findIndex((b) => b.id === sel)) : 0;
    mobilePagerBtn.textContent = boards.length > 0 ? `${idx + 1}/${boards.length}` : '0/0';
  }

  public showZoomBadge(z: number): void {
    const pct = `${Math.round(z * 100)}%`;
    const resetBtn = document.getElementById('btn-zoom-reset');
    if (resetBtn) resetBtn.textContent = pct;
    const badge = document.getElementById('zoom-badge');
    if (!badge) return;
    badge.textContent = pct;
    badge.dataset.visible = 'true';
    if (this.zoomBadgeTimer) clearTimeout(this.zoomBadgeTimer);
    this.zoomBadgeTimer = setTimeout(() => {
      badge.dataset.visible = 'false';
    }, 1200);
  }

  public showErrorBanner(detail: string): void {
    const banner = document.getElementById('canvas-error-banner');
    const detailEl = document.getElementById('canvas-error-detail');
    if (detailEl) detailEl.textContent = detail;
    if (banner) banner.dataset.open = 'true';
  }

  public hideErrorBanner(): void {
    const banner = document.getElementById('canvas-error-banner');
    if (banner) banner.dataset.open = 'false';
  }

  public syncMobileToolDockActive(activeKey: string): void {
    const btns = document.querySelectorAll<HTMLElement>('#mobile-tool-dock [data-mobile-tool]');
    for (let i = 0; i < btns.length; i++) {
      btns[i]!.dataset.active = String(btns[i]!.dataset.mobileTool === activeKey);
    }
  }

  public closeContextPropPopover(): void {
    this.activePropPopover = null;
    const pop = document.getElementById('context-prop-popover');
    if (pop) pop.dataset.open = 'false';
  }

  public handleEscape(): boolean {
    let handled = false;
    if (this.activePropPopover) {
      this.closeContextPropPopover();
      handled = true;
    }
    if (this.activeSheet) {
      this.closeHalfSheet();
      handled = true;
    }
    if (this.pagerOpen) {
      this.closeFocusPager();
      handled = true;
    }
    return handled;
  }

  public handleViewportResize(): void {
    if (this.pagerOpen) {
      this.renderFocusPagerBoard();
    }
  }

  // --------------------------------------------------------------------------
  // Floating Horizontal Scrollable Context Property Bar + Inline Token Picker
  // --------------------------------------------------------------------------

  private extractTokenColorSwatches(): Array<{ label: string; value: string }> {
    const found: Array<{ label: string; value: string }> = [];
    const seen = new Set<string>();
    const tokensCss = this.host.getTokensCss();
    const re = /(--[a-zA-Z0-9_-]+)\s*:\s*(#[0-9a-fA-F]{3,8}|rgba?\([^)]+\))\s*;/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(tokensCss)) !== null && found.length < 10) {
      const name = m[1]!;
      const val = m[2]!.trim();
      if (seen.has(val.toLowerCase())) continue;
      seen.add(val.toLowerCase());
      found.push({ label: name, value: `var(${name}, ${val})` });
    }
    const defaults = [
      { label: 'Obsidian', value: '#18181B' },
      { label: 'Paper', value: '#FFFFFF' },
      { label: 'Surface', value: '#F4F4F5' },
      { label: 'Muted', value: '#71717A' },
      { label: 'Cobalt', value: '#2563EB' },
      { label: 'Emerald', value: '#16A34A' },
      { label: 'Amber', value: '#D97706' },
      { label: 'Crimson', value: '#DC2626' },
    ];
    for (const d of defaults) {
      if (found.length >= 10) break;
      if (!seen.has(d.value.toLowerCase())) {
        seen.add(d.value.toLowerCase());
        found.push(d);
      }
    }
    return found;
  }

  /**
   * Sync context property bar DOM labels/swatches from `getComputedStyle(el)`.
   * Call ONLY when selection or element styles change — never on per-frame pan/zoom.
   */
  public syncContextPropertyBarContent(): void {
    const bar = document.getElementById('context-prop-bar') as HTMLDivElement | null;
    if (!bar) return;
    const appEl = document.getElementById('app');
    const sel = this.host.getSelectedElement();
    if (!sel || this.pagerOpen) {
      this.contextBarOpen = false;
      bar.dataset.open = 'false';
      if (appEl) appEl.dataset.contextBarOpen = 'false';
      this.closeContextPropPopover();
      return;
    }

    const { el } = sel;
    const cs = window.getComputedStyle(el);
    const isContainer = el.children.length > 1;
    const fontSize = Math.round(parseFloat(cs.fontSize) || 15);
    const tag = el.tagName.toLowerCase();
    const typeLabel = isContainer
      ? 'Mixed ▾'
      : /^h[1-3]$/.test(tag)
        ? `Heading ${fontSize} ▾`
        : `Body ${fontSize} ▾`;

    const typePill = document.getElementById('prop-type-pill');
    if (typePill) typePill.textContent = typeLabel;

    const swatch = document.getElementById('prop-fill-swatch') as HTMLSpanElement | null;
    const isTextLeaf = el.children.length === 0 && (el.textContent?.trim().length ?? 0) > 0;
    const currentColor = isTextLeaf ? cs.color : cs.backgroundColor;
    if (swatch) {
      swatch.style.background =
        currentColor && currentColor !== 'rgba(0, 0, 0, 0)' ? currentColor : 'transparent';
    }

    const lockBtn = document.getElementById('prop-lock-btn');
    if (lockBtn) lockBtn.dataset.active = String(el.getAttribute('data-ue-locked') === 'true');

    this.contextBarOpen = true;
    bar.dataset.open = 'true';
    if (appEl) appEl.dataset.contextBarOpen = 'true';
    const measuredW = bar.offsetWidth;
    if (measuredW > 0) this.cachedContextBarWidth = measuredW;
  }

  /**
   * Cheap per-frame repositioning via GPU-composited `translate3d`.
   * Zero `getComputedStyle()` calls, zero layout reflow during pan/zoom.
   */
  public positionContextPropertyBar(): void {
    const bar = document.getElementById('context-prop-bar') as HTMLDivElement | null;
    if (!bar) return;
    const sel = this.host.getSelectedElement();
    if (!sel || !this.contextBarOpen || this.pagerOpen) {
      bar.dataset.open = 'false';
      return;
    }

    const { board, localRect } = sel;
    const vp = this.host.getViewportSize();
    const screenBox = projectWorldRectToScreen(
      { x: board.x + localRect.x, y: board.y + localRect.y, w: localRect.w, h: localRect.h },
      this.host.getCameraState(),
    );
    const topSafe = 60;
    const bottomSafe = vp.h - 118;
    let topPos = screenBox.y - 54;
    if (topPos < topSafe) {
      topPos = Math.min(bottomSafe, screenBox.y + screenBox.h + 12);
    }
    topPos = clampNumber(topPos, topSafe, Math.max(topSafe, bottomSafe));
    const maxBarW = Math.max(120, vp.w - 20);
    const barW = Math.min(this.cachedContextBarWidth || maxBarW, maxBarW);
    const leftPos = clampNumber(
      screenBox.x + screenBox.w * 0.5 - barW * 0.5,
      10,
      Math.max(10, vp.w - barW - 10),
    );

    this.lastContextBarTop = topPos;
    bar.style.transform = `translate3d(${Math.round(leftPos)}px, ${Math.round(topPos)}px, 0)`;
    bar.dataset.open = 'true';

    if (this.activePropPopover) {
      this.positionContextPropPopover(topPos);
    }
  }

  /**
   * Convenience combined sync + position (kept for backward compatibility;
   * high-frequency pan/zoom loops should call `positionContextPropertyBar()` directly).
   */
  public updateContextPropertyBar(): void {
    this.syncContextPropertyBarContent();
    this.positionContextPropertyBar();
  }

  private positionContextPropPopover(barTop: number): void {
    const pop = document.getElementById('context-prop-popover');
    if (!pop) return;
    const vp = this.host.getViewportSize();
    const preferBelow = barTop < vp.h * 0.55;
    const top = preferBelow ? barTop + 48 : Math.max(60, barTop - 56);
    pop.style.transform = `translate3d(-50%, ${Math.round(top)}px, 0)`;
  }

  private openContextPropPopover(kind: 'fill' | 'size' | 'radius' | 'padding'): void {
    const sel = this.host.getSelectedElement();
    const ueId = this.host.getSelectedUeId();
    if (!sel || !ueId) return;
    if (this.activePropPopover === kind) {
      this.closeContextPropPopover();
      return;
    }
    this.activePropPopover = kind;
    const pop = document.getElementById('context-prop-popover');
    if (!pop) return;

    const { board, el } = sel;
    const cs = window.getComputedStyle(el);
    pop.replaceChildren();

    if (kind === 'fill') {
      const isTextLeaf = el.children.length === 0 && (el.textContent?.trim().length ?? 0) > 0;
      const cssProp = isTextLeaf ? 'color' : 'background-color';
      for (const sw of this.extractTokenColorSwatches()) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'token-swatch-btn';
        btn.style.background = sw.value;
        btn.title = sw.label;
        btn.addEventListener('click', () => {
          this.host.onApplyStyle(board.id, ueId, { [cssProp]: sw.value }, 'immediate');
          this.updateContextPropertyBar();
        });
        pop.appendChild(btn);
      }
    } else if (kind === 'size') {
      let currentSize = Math.round(parseFloat(cs.fontSize) || 15);
      const minus = document.createElement('button');
      minus.type = 'button';
      minus.className = 'stepper-btn';
      minus.textContent = '−';
      const label = document.createElement('span');
      label.style.cssText = 'font-family:var(--ag-mono);font-size:12px;min-width:42px;text-align:center;';
      label.textContent = `${currentSize}px`;
      const plus = document.createElement('button');
      plus.type = 'button';
      plus.className = 'stepper-btn';
      plus.textContent = '+';
      const applySize = (next: number) => {
        currentSize = clampNumber(next, 11, 72);
        label.textContent = `${currentSize}px`;
        this.host.onApplyStyle(board.id, ueId, { 'font-size': `${currentSize}px` }, 'immediate');
      };
      minus.addEventListener('click', () => applySize(currentSize - 1));
      plus.addEventListener('click', () => applySize(currentSize + 1));
      pop.append(minus, label, plus);
    } else if (kind === 'radius' || kind === 'padding') {
      const prop = kind === 'radius' ? 'border-radius' : 'padding';
      const currentVal = Math.round(
        parseFloat(kind === 'radius' ? cs.borderTopLeftRadius : cs.paddingTop) || 0,
      );
      const title = document.createElement('span');
      title.style.cssText = 'font-size:11.5px;color:var(--ag-ink-secondary);white-space:nowrap;';
      title.textContent = kind === 'radius' ? 'Radius' : 'Padding';
      const range = document.createElement('input');
      range.type = 'range';
      range.min = '0';
      range.max = '32';
      range.step = '2';
      range.value = String(clampNumber(currentVal, 0, 32));
      const readout = document.createElement('span');
      readout.style.cssText = 'font-family:var(--ag-mono);font-size:11.5px;min-width:34px;text-align:right;';
      readout.textContent = `${range.value}px`;
      range.addEventListener('input', () => {
        readout.textContent = `${range.value}px`;
        this.host.onApplyStyle(board.id, ueId, { [prop]: `${range.value}px` }, 'debounced');
      });
      range.addEventListener('change', () => {
        this.host.onApplyStyle(board.id, ueId, { [prop]: `${range.value}px` }, 'immediate');
      });
      pop.append(title, range, readout);
    }

    pop.dataset.open = 'true';
    this.positionContextPropPopover(this.lastContextBarTop);
  }

  // --------------------------------------------------------------------------
  // Half-Sheet Drawers (50vh: Pages, Tweaks, Comments, Share)
  // --------------------------------------------------------------------------

  public openHalfSheet(sheet: MobileSheetKind): void {
    this.activeSheet = sheet;
    const backdrop = document.getElementById('mobile-sheet-backdrop');
    const drawer = document.getElementById('mobile-half-sheet');
    const titleEl = document.getElementById('mobile-sheet-title');
    const bodyEl = document.getElementById('mobile-sheet-body');
    if (!drawer || !bodyEl) return;

    if (backdrop) backdrop.dataset.open = 'true';
    drawer.dataset.open = 'true';
    drawer.dataset.sheet = sheet;
    bodyEl.replaceChildren();

    if (sheet === 'pages') {
      const allBoards = this.host.getVisibleBoards();
      if (titleEl) titleEl.textContent = `Pages & Boards (${allBoards.length})`;
      const search = document.createElement('input');
      search.type = 'search';
      search.className = 'prop-input';
      search.placeholder = 'Filter boards…';
      search.style.height = '38px';
      const listWrap = document.createElement('div');
      listWrap.style.cssText = 'display:flex;flex-direction:column;gap:8px;';

      const renderList = (query: string) => {
        listWrap.replaceChildren();
        const q = query.trim().toLowerCase();
        const boards = this.host
          .getVisibleBoards()
          .filter((b) => !q || b.label.toLowerCase().includes(q) || b.id.toLowerCase().includes(q));
        const selectedId = this.host.getSelectedBoardId();
        for (const b of boards) {
          const row = document.createElement('button');
          row.type = 'button';
          row.className = 'sheet-board-row';
          row.dataset.active = String(b.id === selectedId);
          const thumbUri = this.host.getThumbnailDataUri(b.id);
          const thumbHtml = thumbUri
            ? `<img class="sheet-board-thumb" src="${thumbUri}" alt="" />`
            : `<span class="sheet-board-thumb" style="background:${b.dominantBg || '#FFFFFF'};"></span>`;
          row.innerHTML =
            `${thumbHtml}` +
            `<div style="flex:1;min-width:0;">` +
            `<div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(b.label)}</div>` +
            `<div style="font-size:11.5px;color:var(--ag-ink-muted);">${escapeHtml(b.platform)} · ${b.w}×${b.h}</div>` +
            `</div><span style="font-size:12px;color:var(--ag-ink-muted);">↗</span>`;
          row.addEventListener('click', () => {
            this.closeHalfSheet();
            this.host.onSelectAndPanBoard(b.id);
          });
          listWrap.appendChild(row);
        }
      };
      search.addEventListener('input', () => renderList(search.value));
      renderList('');
      bodyEl.append(search, listWrap);
    } else if (sheet === 'tweaks') {
      if (titleEl) titleEl.textContent = 'Live Tweaks';
      const ctrls = this.host.getTweaksControls();
      if (ctrls.length === 0) {
        const empty = document.createElement('div');
        empty.style.cssText = 'color:var(--ag-ink-muted);font-size:12.5px;padding:8px 0;';
        empty.textContent = 'No tweaks configured yet for this workspace.';
        bodyEl.appendChild(empty);
      } else {
        for (const ctrl of ctrls) {
          const row = document.createElement('div');
          row.className = 'prop-field';
          const lbl = document.createElement('label');
          lbl.textContent = `${ctrl.label}${ctrl.unit ? ` (${ctrl.value}${ctrl.unit})` : ''}`;
          row.appendChild(lbl);
          if (ctrl.type === 'range') {
            const r = document.createElement('input');
            r.type = 'range';
            r.min = String(ctrl.min ?? 0);
            r.max = String(ctrl.max ?? 100);
            r.step = String(ctrl.step ?? 1);
            r.value = String(ctrl.value);
            r.addEventListener('input', () => {
              const num = Number(r.value);
              lbl.textContent = `${ctrl.label}${ctrl.unit ? ` (${num}${ctrl.unit})` : ''}`;
              this.host.onApplyTweak(ctrl.key, num, 'debounced');
            });
            r.addEventListener('change', () => this.host.onApplyTweak(ctrl.key, Number(r.value), 'immediate'));
            row.appendChild(r);
          } else if (ctrl.type === 'color') {
            const c = document.createElement('input');
            c.type = 'color';
            c.value = String(ctrl.value);
            c.style.cssText =
              'width:100%;height:38px;border:1px solid var(--ag-border);border-radius:8px;background:transparent;';
            c.addEventListener('input', () => this.host.onApplyTweak(ctrl.key, c.value, 'debounced'));
            c.addEventListener('change', () => this.host.onApplyTweak(ctrl.key, c.value, 'immediate'));
            row.appendChild(c);
          } else {
            const inp = document.createElement('input');
            inp.className = 'prop-input';
            inp.style.height = '38px';
            inp.value = String(ctrl.value);
            inp.addEventListener('change', () => this.host.onApplyTweak(ctrl.key, inp.value, 'immediate'));
            row.appendChild(inp);
          }
          bodyEl.appendChild(row);
        }
      }
    } else if (sheet === 'comments') {
      const threads = this.host.getComments().filter((t) => !t.resolved);
      if (titleEl) titleEl.textContent = `Comments (${threads.length})`;
      if (threads.length === 0) {
        const empty = document.createElement('div');
        empty.style.cssText = 'color:var(--ag-ink-muted);font-size:12.5px;';
        empty.textContent = 'No open comments. Select the Pen tool and tap any element to leave feedback.';
        bodyEl.appendChild(empty);
      } else {
        for (const t of threads) {
          const item = document.createElement('div');
          item.className = 'diff-item';
          item.innerHTML =
            `<div style="font-weight:600;margin-bottom:4px;">${escapeHtml(t.screenLabel)} · ${escapeHtml(t.ueId)}</div>` +
            `<div>${escapeHtml(t.text)}</div>`;
          bodyEl.appendChild(item);
        }
      }
    } else if (sheet === 'share') {
      if (titleEl) titleEl.textContent = 'Share & Export';
      const formats: Array<{ fmt: string; label: string; desc: string }> = [
        { fmt: 'standalone-html', label: 'Standalone Offline HTML', desc: 'Single semantic file' },
        { fmt: 'handoff', label: 'Developer Handoff Bundle', desc: 'Pure semantic HTML + tokens' },
        { fmt: 'pdf', label: 'Vector PDF', desc: 'Multi-page print deck' },
        { fmt: 'pptx-editable', label: 'Editable PowerPoint (.pptx)', desc: '1280×720 native slides' },
        { fmt: 'claude-bundle', label: 'Claude Design Bundle (.zip)', desc: 'Privacy-gated cloud upload' },
      ];
      for (const item of formats) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sheet-share-btn';
        btn.innerHTML =
          `<span>${item.label}</span><span style="font-size:11.5px;color:var(--ag-ink-muted);">${item.desc}</span>`;
        btn.addEventListener('click', () => {
          this.closeHalfSheet();
          this.host.onExportFormat(item.fmt);
        });
        bodyEl.appendChild(btn);
      }
    }
  }

  public closeHalfSheet(): void {
    this.activeSheet = null;
    const backdrop = document.getElementById('mobile-sheet-backdrop');
    const drawer = document.getElementById('mobile-half-sheet');
    if (backdrop) backdrop.dataset.open = 'false';
    if (drawer) drawer.dataset.open = 'false';
  }

  // --------------------------------------------------------------------------
  // 1/N Focus Pager & Interactive Play ▶ Mode
  // --------------------------------------------------------------------------

  public openFocusPager(boardId?: string, playMode = false): void {
    const boards = this.host.getVisibleBoards();
    if (boards.length === 0) {
      this.host.onShowToast('No boards on canvas yet');
      return;
    }
    this.pagerOpen = true;
    this.pagerPlayMode = playMode;
    this.pagerBoardId = boardId && this.host.getBoardById(boardId) ? boardId : boards[0]!.id;
    const overlay = document.getElementById('focus-pager-overlay');
    if (overlay) {
      overlay.dataset.open = 'true';
      overlay.dataset.playMode = String(playMode);
    }
    this.closeContextPropPopover();
    this.contextBarOpen = false;
    const propBar = document.getElementById('context-prop-bar');
    if (propBar) propBar.dataset.open = 'false';
    const appEl = document.getElementById('app');
    if (appEl) appEl.dataset.contextBarOpen = 'false';
    this.renderFocusPagerBoard();
  }

  public closeFocusPager(): void {
    this.pagerOpen = false;
    this.pagerPlayMode = false;
    const overlay = document.getElementById('focus-pager-overlay');
    if (overlay) overlay.dataset.open = 'false';
    this.host.onRequestRender();
  }

  public stepFocusPager(delta: number): void {
    const boards = this.host.getVisibleBoards();
    if (boards.length === 0) return;
    const curIdx = Math.max(0, boards.findIndex((b) => b.id === this.pagerBoardId));
    const nextIdx = (curIdx + delta + boards.length) % boards.length;
    this.pagerBoardId = boards[nextIdx]!.id;
    this.renderFocusPagerBoard();
  }

  private renderFocusPagerBoard(): void {
    const boards = this.host.getVisibleBoards();
    if (boards.length === 0 || !this.pagerBoardId) return;
    const idx = Math.max(0, boards.findIndex((b) => b.id === this.pagerBoardId));
    const board = boards[idx]!;
    const counterEl = document.getElementById('pager-counter');
    if (counterEl) counterEl.textContent = `${idx + 1} / ${boards.length}`;
    const mobilePagerBtn = document.getElementById('btn-mobile-pager');
    if (mobilePagerBtn) mobilePagerBtn.textContent = `${idx + 1}/${boards.length}`;
    const titleEl = document.getElementById('pager-board-title');
    if (titleEl) titleEl.textContent = board.label;
    const playBtn = document.getElementById('btn-pager-play');
    if (playBtn) playBtn.dataset.active = String(this.pagerPlayMode);
    const overlay = document.getElementById('focus-pager-overlay');
    if (overlay) overlay.dataset.playMode = String(this.pagerPlayMode);

    const stage = document.getElementById('pager-stage');
    if (!stage) return;
    stage.replaceChildren();

    const availW = Math.max(240, window.innerWidth - 20);
    const scale = Math.min(1, availW / Math.max(1, board.w));
    const outer = document.createElement('div');
    outer.style.cssText = `width:${Math.round(board.w * scale)}px;height:${Math.round(board.h * scale)}px;position:relative;flex-shrink:0;`;

    const shell = document.createElement('div');
    shell.className = 'pager-board-shell';
    shell.style.width = `${board.w}px`;
    shell.style.height = `${board.h}px`;
    shell.style.transform = `scale(${scale})`;
    shell.style.transformOrigin = 'top left';

    const cached = this.host.getCachedBoardHtml(board.id);
    if (!cached) {
      const loading = document.createElement('div');
      loading.style.cssText = 'padding:32px;text-align:center;color:#52525B;font-size:14px;';
      loading.textContent = `Loading ${board.label}…`;
      shell.appendChild(loading);
      void this.host.fetchBoardHtml(board.id).then(() => {
        if (this.pagerOpen && this.pagerBoardId === board.id) {
          this.renderFocusPagerBoard();
        }
      });
    } else {
      const shadow = shell.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = [
        '@layer tokens, pack, starter, board, overrides, tweaks;',
        ':host { display: block; width: 100%; height: 100%; position: relative; }',
        this.host.getTokensCss(),
        this.host.getPackCss(),
        cached.css ? `@layer board {\n${cached.css}\n}` : '',
        this.host.getTweaksCss(),
      ]
        .filter(Boolean)
        .join('\n');
      const wrap = document.createElement('div');
      wrap.style.cssText = 'width:100%;height:100%;position:relative;';
      wrap.innerHTML = cached.html;
      shadow.append(style, wrap);

      if (this.pagerPlayMode) {
        const outgoing = this.host.getFlowEdgesForBoard(board.id);
        shadow.addEventListener('click', (ev) => {
          const path = ev.composedPath();
          for (const node of path) {
            if (!(node instanceof Element)) continue;
            const ueId = node.getAttribute('data-ue-id');
            if (!ueId) continue;
            const edge = outgoing.find((e) => e.sourceUeId === ueId);
            const targetId = edge?.branches[0]?.targetBoardId;
            const targetBoard = targetId ? this.host.getBoardById(targetId) : undefined;
            if (targetId && targetBoard) {
              this.pagerBoardId = targetId;
              this.renderFocusPagerBoard();
              this.host.onShowToast(`→ ${targetBoard.label}`);
              return;
            }
          }
        });
      }
    }

    outer.appendChild(shell);
    stage.appendChild(outer);
  }

  // --------------------------------------------------------------------------
  // DOM Event Bindings
  // --------------------------------------------------------------------------

  private bindControls(): void {
    const byId = (id: string) => document.getElementById(id);
    const sig = { signal: this.ac.signal };

    // Mobile Top Bar & Half-Sheet
    byId('btn-mobile-play')?.addEventListener(
      'click',
      () => {
        this.openFocusPager(this.host.getSelectedBoardId() ?? undefined, true);
      },
      sig,
    );
    byId('btn-mobile-tweaks')?.addEventListener('click', () => this.openHalfSheet('tweaks'), sig);
    byId('btn-mobile-pager')?.addEventListener(
      'click',
      () => {
        this.openFocusPager(this.host.getSelectedBoardId() ?? undefined, false);
      },
      sig,
    );
    byId('btn-mobile-share')?.addEventListener('click', () => this.openHalfSheet('share'), sig);
    byId('btn-close-mobile-sheet')?.addEventListener('click', () => this.closeHalfSheet(), sig);
    byId('mobile-sheet-backdrop')?.addEventListener('click', () => this.closeHalfSheet(), sig);

    // Focus Pager controls + swipe
    byId('btn-pager-close')?.addEventListener('click', () => this.closeFocusPager(), sig);
    byId('btn-pager-prev')?.addEventListener('click', () => this.stepFocusPager(-1), sig);
    byId('btn-pager-next')?.addEventListener('click', () => this.stepFocusPager(1), sig);
    byId('btn-pager-play')?.addEventListener(
      'click',
      () => {
        this.pagerPlayMode = !this.pagerPlayMode;
        this.renderFocusPagerBoard();
      },
      sig,
    );

    const stage = byId('pager-stage');
    stage?.addEventListener(
      'touchstart',
      (e: TouchEvent) => {
        if (e.touches.length === 1) {
          const t = e.touches[0]!;
          this.pagerTouchStart = { x: t.clientX, y: t.clientY };
        } else {
          this.pagerTouchStart = null;
        }
      },
      { passive: true, signal: this.ac.signal },
    );
    stage?.addEventListener(
      'touchend',
      (e: TouchEvent) => {
        if (!this.pagerTouchStart || e.changedTouches.length === 0) return;
        const t = e.changedTouches[0]!;
        const dx = t.clientX - this.pagerTouchStart.x;
        const dy = t.clientY - this.pagerTouchStart.y;
        this.pagerTouchStart = null;
        if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          this.stepFocusPager(dx < 0 ? 1 : -1);
        }
      },
      { passive: true, signal: this.ac.signal },
    );

    // Retry Banner
    byId('btn-retry-load')?.addEventListener(
      'click',
      () => {
        this.hideErrorBanner();
        this.host.onRetryLoad();
      },
      sig,
    );

    // Context Property Bar
    byId('prop-type-pill')?.addEventListener('click', () => this.openContextPropPopover('size'), sig);
    byId('prop-size-btn')?.addEventListener('click', () => this.openContextPropPopover('size'), sig);
    byId('prop-fill-btn')?.addEventListener('click', () => this.openContextPropPopover('fill'), sig);
    byId('prop-radius-btn')?.addEventListener('click', () => this.openContextPropPopover('radius'), sig);
    byId('prop-padding-btn')?.addEventListener('click', () => this.openContextPropPopover('padding'), sig);

    byId('prop-align-btn')?.addEventListener(
      'click',
      () => {
        const sel = this.host.getSelectedElement();
        const ueId = this.host.getSelectedUeId();
        if (!sel || !ueId) return;
        const curr = window.getComputedStyle(sel.el).textAlign;
        const next = curr === 'center' ? 'right' : curr === 'right' ? 'left' : 'center';
        this.host.onApplyStyle(sel.board.id, ueId, { 'text-align': next }, 'immediate');
        this.host.onShowToast(`Align: ${next}`);
      },
      sig,
    );

    byId('prop-lock-btn')?.addEventListener(
      'click',
      () => {
        const sel = this.host.getSelectedElement();
        const ueId = this.host.getSelectedUeId();
        if (!sel || !ueId) return;
        const nextLocked = sel.el.getAttribute('data-ue-locked') !== 'true';
        this.host.onToggleLock(sel.board.id, ueId, nextLocked);
      },
      sig,
    );

    byId('prop-delete-btn')?.addEventListener(
      'click',
      () => {
        const sel = this.host.getSelectedElement();
        const ueId = this.host.getSelectedUeId();
        if (!sel || !ueId) return;
        this.host.onDeleteElement(sel.board.id, ueId);
      },
      sig,
    );

    // Bottom Floating 7-Tool Pill Dock
    const toolBtns = document.querySelectorAll<HTMLElement>('#mobile-tool-dock [data-mobile-tool]');
    for (let i = 0; i < toolBtns.length; i++) {
      const btn = toolBtns[i]!;
      btn.addEventListener(
        'click',
        () => {
          const key = btn.dataset.mobileTool ?? 'select';
          if (key === 'select' || key === 'hand' || key === 'pen') {
            this.host.onArmInsertTool(null);
            this.host.onSetTool(key === 'pen' ? 'comment' : key);
            this.syncMobileToolDockActive(key);
            return;
          }
          const kind: MobileInsertKind = key === 'shape' ? 'rect' : (key as MobileInsertKind);
          const targetId = this.host.getSelectedBoardId() ?? this.host.getVisibleBoards()[0]?.id ?? null;
          if (targetId && this.host.isBoardMounted(targetId)) {
            this.host.onArmInsertTool(null);
            this.syncMobileToolDockActive('select');
            this.host.onInsertElement(targetId, kind);
          } else {
            this.host.onArmInsertTool(kind);
            this.syncMobileToolDockActive(key);
            this.host.onShowToast(`Tap any board to insert ${kind}`);
          }
        },
        sig,
      );
    }
  }
}
