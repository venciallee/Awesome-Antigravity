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

import { createFlowChoices } from '../src/shared/flow-choices.ts';
import type { CameraState, Point2D, Rect2D, ViewportSize } from './camera.ts';
import { clampNumber, projectWorldRectToScreen } from './camera.ts';
import type { FlowEdge } from './flow-layer.ts';
import { escapeHtml, formatElementDisplayName, formatPlatformLabel } from './ue/dom-utils.ts';

import { getThemeToggleIcon } from './ue/presets.ts';

export type MobileSheetKind = 'pages' | 'tweaks' | 'comments' | 'share' | 'more';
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
  getSurfaceMode?: () => 'light' | 'dark';
  getUndoCount?: () => number;
  getRedoCount?: () => number;
  onToggleTheme?: () => void;
  onToggleLayers?: () => void;
  onOpenDiff?: () => void;
  getPages?: () => Array<{ id: string; name: string; boardCount: number }>;
  getActivePageId?: () => string;
  onSelectPage?: (pageId: string) => void;
  onAddPage?: () => void;
  onRenamePage?: (pageId: string, name: string) => void;
  onDeletePage?: (pageId: string) => void;
  getProjects?: () => Array<{
    id: string;
    title: string;
    rootPath: string;
    boardCount: number;
    updatedAt?: string;
    linkedWorkspacePath?: string;
    linkedProjectName?: string;
    isProjectDefault?: boolean;
  }>;
  getCurrentAntigravityProject?: () => { workspacePath: string; name: string } | undefined;
  onLinkProjectToCurrentWorkspace?: (designProjectRoot: string) => Promise<void>;
  onSetProjectDefault?: (workspacePath: string, designProjectRoot: string) => Promise<void>;
  getActiveWorkspaceRoot?: () => string | undefined;
  onRefreshProjects?: () => void;
  onSelectProject?: (project: { id: string; title: string; rootPath: string; boardCount: number; updatedAt?: string }) => void;
  onOpenProjectsHub?: () => void;
  onOpenNewProject?: () => void;
  isLiveChat?: () => boolean;
  onSendAllComments?: () => void;
  onCreatePresetArtboard?: (presetKey: string) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onZoomFit?: () => void;
  onBeforeOpenOverlay?: (kind: 'sheet' | 'pager' | 'prop-popover') => void;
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
  private pagerChoices = createFlowChoices();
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
    badge.style.pointerEvents = 'auto';
    badge.style.cursor = 'pointer';
    if (this.zoomBadgeTimer) clearTimeout(this.zoomBadgeTimer);
    this.zoomBadgeTimer = setTimeout(() => {
      badge.dataset.visible = 'false';
      badge.style.pointerEvents = 'none';
    }, 1200);
  }

  public refreshActiveSheet(): void {
    if (this.activeSheet === 'more') {
      this.openHalfSheet('more');
    }
  }

  public isSheetOpen(kind?: MobileSheetKind): boolean {
    if (!this.activeSheet) return false;
    return kind ? this.activeSheet === kind : true;
  }

  public refreshOpenSheet(): void {
    if (this.activeSheet) {
      this.openHalfSheet(this.activeSheet);
    }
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
        this.host.onApplyStyle(board.id, ueId, { 'font-size': `${currentSize}px` }, 'debounced');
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

  public toggleHalfSheet(sheet: MobileSheetKind): void {
    if (this.activeSheet === sheet) {
      this.closeHalfSheet();
      return;
    }
    this.openHalfSheet(sheet);
  }

  public openHalfSheet(sheet: MobileSheetKind): void {
    this.host.onBeforeOpenOverlay?.('sheet');
    this.activeSheet = sheet;
    const backdrop = document.getElementById('mobile-sheet-backdrop');
    const drawer = document.getElementById('mobile-half-sheet');
    const titleEl = document.getElementById('mobile-sheet-title');
    const bodyEl = document.getElementById('mobile-sheet-body');
    if (!drawer || !bodyEl) return;

    if (backdrop) backdrop.dataset.open = 'true';
    drawer.dataset.open = 'true';
    drawer.dataset.sheet = sheet;
    const isMobile = document.getElementById('app')?.dataset.mobile === 'true';
    if (!isMobile && sheet === 'more') {
      drawer.style.left = 'auto';
      drawer.style.right = '14px';
      drawer.style.transformOrigin = 'top right';
    } else {
      drawer.style.left = '';
      drawer.style.right = '';
      drawer.style.transformOrigin = '';
    }
    bodyEl.replaceChildren();

    if (sheet === 'pages') {
      this.host.onRefreshProjects?.();
      const projects = this.host.getProjects?.() ?? [];
      const activeRoot = this.host.getActiveWorkspaceRoot?.();
      const pages = this.host.getPages?.() ?? [{ id: 'page-1', name: 'Page 1', boardCount: this.host.getVisibleBoards().length }];
      const activePageId = this.host.getActivePageId?.() ?? pages[0]?.id ?? 'page-1';
      const allBoards = this.host.getVisibleBoards();
      if (titleEl) titleEl.textContent = projects.length > 1 ? `Projects & Pages` : `Pages (${pages.length})`;

      // Cross-Conversation Projects Switcher (pinned `THIS PROJECT` when inside an Antigravity workspace)
      const currentAg = this.host.getCurrentAntigravityProject?.();
      const linkedForCurrent = currentAg
        ? projects.filter((p) => p.linkedWorkspacePath === currentAg.workspacePath)
        : [];
      const unlinkedCandidates = currentAg
        ? projects.filter((p) => !p.linkedWorkspacePath)
        : [];
      const displayedProjects = currentAg ? linkedForCurrent : projects;

      if (projects.length >= 1 || currentAg || this.host.onOpenProjectsHub) {
        const projSection = document.createElement('div');
        projSection.className = 'sheet-projects-section';
        projSection.style.cssText = 'display:flex;flex-direction:column;gap:4px;padding-bottom:8px;border-bottom:0.5px solid var(--ag-hairline);';
        const projHdr = document.createElement('div');
        projHdr.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;padding:0 2px 2px;';
        const projLabel = document.createElement('span');
        projLabel.style.cssText = 'font-size:10.5px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:var(--ag-ink-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        projLabel.textContent = currentAg
          ? `This Project · ${currentAg.name} (${linkedForCurrent.length})`
          : `Projects (${projects.length})`;
        projHdr.appendChild(projLabel);

        if (this.host.onOpenNewProject) {
          const newProjBtn = document.createElement('button');
          newProjBtn.type = 'button';
          newProjBtn.id = 'btn-pages-new-project';
          newProjBtn.className = 'comment-note-btn';
          newProjBtn.style.cssText = 'height:22px;padding:0 8px;font-size:11px;font-weight:600;flex-shrink:0;';
          newProjBtn.textContent = '+ New';
          newProjBtn.addEventListener('click', () => {
            this.closeHalfSheet();
            this.host.onOpenNewProject?.();
          });
          projHdr.appendChild(newProjBtn);
        }
        projSection.appendChild(projHdr);

        if (displayedProjects.length > 0) {
          const projList = document.createElement('div');
          projList.style.cssText = 'display:flex;flex-direction:column;gap:4px;max-height:132px;overflow-y:auto;';
          for (let idx = 0; idx < displayedProjects.length; idx++) {
            const proj = displayedProjects[idx]!;
            const isCurrentProj = activeRoot
              ? proj.rootPath === activeRoot
              : idx === 0;
            const projBtn = document.createElement('button');
            projBtn.type = 'button';
            projBtn.className = 'sheet-project-row';
            projBtn.dataset.projectRoot = proj.rootPath;
            projBtn.dataset.active = String(isCurrentProj);
            projBtn.title = proj.rootPath;
            projBtn.style.cssText =
              `display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:6px 8px;min-height:30px;border-radius:9px;cursor:pointer;text-align:left;` +
              `border:1px solid ${isCurrentProj ? 'var(--ag-accent)' : 'var(--ag-hairline)'};` +
              `background:${isCurrentProj ? 'var(--ag-surface-3)' : 'var(--ag-surface-2)'};` +
              `color:var(--ag-ink);font:inherit;transition:background-color 140ms ease,border-color 140ms ease;`;

            const leftWrap = document.createElement('span');
            leftWrap.style.cssText = 'display:inline-flex;align-items:center;gap:6px;flex:1;min-width:0;';
            if (isCurrentProj) {
              const dot = document.createElement('span');
              dot.style.cssText =
                'width:6px;height:6px;border-radius:9999px;background:var(--ag-ok);box-shadow:0 0 0 2px var(--ag-ok-soft);flex-shrink:0;';
              leftWrap.appendChild(dot);
            }
            const titleSpan = document.createElement('span');
            titleSpan.style.cssText =
              'flex:1;min-width:0;font-size:12.5px;font-weight:' +
              (isCurrentProj ? '600' : '500') +
              ';white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
            titleSpan.textContent = proj.title || proj.id;
            leftWrap.appendChild(titleSpan);

            const rightWrap = document.createElement('span');
            rightWrap.style.cssText = 'display:inline-flex;align-items:center;gap:5px;flex-shrink:0;';
            if (currentAg && proj.isProjectDefault) {
              const defTag = document.createElement('span');
              defTag.style.cssText = 'font-size:10px;font-weight:600;color:var(--ag-ok);';
              defTag.textContent = 'Default';
              rightWrap.appendChild(defTag);
            }
            const countBadge = document.createElement('span');
            countBadge.style.cssText =
              'font-family:var(--ag-mono);font-size:10.5px;color:var(--ag-ink-secondary);padding:1px 6px;border-radius:999px;background:var(--ag-surface-2);flex-shrink:0;';
            countBadge.textContent = `${proj.boardCount}`;
            rightWrap.appendChild(countBadge);

            projBtn.append(leftWrap, rightWrap);
            projBtn.addEventListener('click', () => {
              if (!isCurrentProj) {
                this.host.onSelectProject?.(proj);
              }
              this.closeHalfSheet();
            });
            projList.appendChild(projBtn);
          }
          projSection.appendChild(projList);
        } else if (currentAg) {
          const emptyNote = document.createElement('div');
          emptyNote.style.cssText = 'font-size:11.5px;color:var(--ag-ink-secondary);padding:4px 6px;';
          emptyNote.textContent = `No design boards linked to ${currentAg.name} yet.`;
          projSection.appendChild(emptyNote);
        }

        if (currentAg) {
          const activeLinked = linkedForCurrent.find((p) => activeRoot && p.rootPath === activeRoot);
          if (activeLinked && !activeLinked.isProjectDefault && this.host.onSetProjectDefault) {
            const setDefBtn = document.createElement('button');
            setDefBtn.type = 'button';
            setDefBtn.id = 'btn-pages-set-default';
            setDefBtn.style.cssText =
              'display:flex;align-items:center;justify-content:space-between;width:100%;padding:5px 8px;min-height:26px;border-radius:7px;border:none;background:transparent;color:var(--ag-ok);font:inherit;font-size:11.5px;font-weight:600;cursor:pointer;text-align:left;';
            setDefBtn.textContent = `Set "${activeLinked.title}" as /design Default`;
            setDefBtn.addEventListener('click', () => {
              void this.host.onSetProjectDefault?.(currentAg.workspacePath, activeLinked.rootPath);
              this.closeHalfSheet();
            });
            projSection.appendChild(setDefBtn);
          }

          if (unlinkedCandidates.length > 0 && this.host.onLinkProjectToCurrentWorkspace) {
            const claimWrap = document.createElement('div');
            claimWrap.style.cssText = 'display:flex;flex-direction:column;gap:3px;margin-top:2px;';
            const claimToggle = document.createElement('button');
            claimToggle.type = 'button';
            claimToggle.id = 'btn-pages-link-existing';
            claimToggle.style.cssText =
              'display:flex;align-items:center;justify-content:space-between;width:100%;padding:5px 8px;min-height:26px;border-radius:7px;border:none;background:var(--ag-surface-2);color:var(--ag-ink);font:inherit;font-size:11.5px;font-weight:500;cursor:pointer;text-align:left;';
            claimToggle.textContent = `+ Link Existing Standalone (${unlinkedCandidates.length})`;
            const claimList = document.createElement('div');
            claimList.hidden = true;
            claimList.style.cssText = 'display:flex;flex-direction:column;gap:2px;max-height:110px;overflow-y:auto;padding-left:6px;';
            for (const cand of unlinkedCandidates.slice(0, 12)) {
              const row = document.createElement('button');
              row.type = 'button';
              row.style.cssText =
                'display:flex;align-items:center;justify-content:space-between;width:100%;padding:5px 8px;border-radius:7px;border:none;background:transparent;color:var(--ag-ink-secondary);font:inherit;font-size:11.5px;cursor:pointer;text-align:left;';
              row.innerHTML = `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(cand.title)}</span><span style="color:var(--ag-accent);font-weight:600;flex-shrink:0;">+ Link</span>`;
              row.addEventListener('click', () => {
                void this.host.onLinkProjectToCurrentWorkspace?.(cand.rootPath);
                this.closeHalfSheet();
              });
              claimList.appendChild(row);
            }
            claimToggle.addEventListener('click', () => {
              claimList.hidden = !claimList.hidden;
            });
            claimWrap.append(claimToggle, claimList);
            projSection.appendChild(claimWrap);
          }
        }

        if (this.host.onOpenProjectsHub) {
          const hubLinkBtn = document.createElement('button');
          hubLinkBtn.type = 'button';
          hubLinkBtn.id = 'btn-pages-open-hub';
          hubLinkBtn.style.cssText =
            'display:flex;align-items:center;justify-content:space-between;width:100%;padding:6px 8px;margin-top:2px;min-height:28px;border-radius:8px;border:none;background:transparent;color:var(--ag-ink);font:inherit;font-size:12px;font-weight:500;cursor:pointer;text-align:left;';
          hubLinkBtn.innerHTML = `<span>All Projects &amp; Drafts (${projects.length})</span><span aria-hidden="true" style="color:var(--ag-ink-secondary);">→</span>`;
          hubLinkBtn.addEventListener('click', () => {
            this.closeHalfSheet();
            this.host.onOpenProjectsHub?.();
          });
          projSection.appendChild(hubLinkBtn);
        }
        bodyEl.appendChild(projSection);
      }

      // macOS Multi-Page Switcher Section (+ Add page, Switch, Inline Rename, Delete)
      const pagesSection = document.createElement('div');
      pagesSection.style.cssText = 'display:flex;flex-direction:column;gap:4px;padding-bottom:8px;border-bottom:0.5px solid var(--ag-hairline);';
      const pagesHdr = document.createElement('div');
      pagesHdr.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:0 2px 2px;';
      const pagesLabel = document.createElement('span');
      pagesLabel.style.cssText = 'font-size:10.5px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:var(--ag-ink-muted);';
      pagesLabel.textContent = 'Pages';
      const addPageBtn = document.createElement('button');
      addPageBtn.type = 'button';
      addPageBtn.id = 'btn-add-page';
      addPageBtn.className = 'comment-note-btn';
      addPageBtn.style.cssText = 'height:24px;padding:0 9px;font-size:11px;font-weight:600;';
      addPageBtn.textContent = '+ Add page';
      addPageBtn.addEventListener('click', () => {
        this.host.onAddPage?.();
        this.closeHalfSheet();
      });
      pagesHdr.append(pagesLabel, addPageBtn);
      pagesSection.appendChild(pagesHdr);

      for (const pg of pages) {
        const isCurrent = pg.id === activePageId;
        const pRow = document.createElement('div');
        pRow.className = 'sheet-page-row';
        pRow.dataset.pageId = pg.id;
        pRow.dataset.active = String(isCurrent);
        pRow.style.cssText =
          `display:flex;align-items:center;gap:6px;padding:6px 8px;min-height:32px;border-radius:9px;cursor:pointer;` +
          `border:1px solid ${isCurrent ? 'var(--ag-accent)' : 'var(--ag-hairline)'};` +
          `background:${isCurrent ? 'var(--ag-surface-3)' : 'var(--ag-surface-2)'};` +
          `transition:background-color 140ms ease,border-color 140ms ease;`;

        const nameBtn = document.createElement('button');
        nameBtn.type = 'button';
        nameBtn.className = 'sheet-row-title';
        nameBtn.style.cssText =
          'flex:1;min-width:0;border:none;background:transparent;padding:0;text-align:left;cursor:pointer;font:inherit;font-size:12.5px;font-weight:' +
          (isCurrent ? '600' : '500') +
          ';color:var(--ag-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
        nameBtn.textContent = pg.name;
        nameBtn.addEventListener('click', () => {
          this.host.onSelectPage?.(pg.id);
          this.openHalfSheet('pages');
        });
        nameBtn.addEventListener('dblclick', (ev) => {
          ev.stopPropagation();
          const edit = document.createElement('input');
          edit.type = 'text';
          edit.className = 'prop-input';
          edit.value = pg.name;
          edit.style.cssText = 'height:24px;font-size:12px;padding:0 6px;flex:1;';
          const commit = () => {
            const val = edit.value.trim();
            if (val && val !== pg.name) this.host.onRenamePage?.(pg.id, val);
            this.openHalfSheet('pages');
          };
          edit.addEventListener('blur', commit);
          edit.addEventListener('keydown', (ke) => {
            if (ke.isComposing || ke.keyCode === 229) return;
            if (ke.key === 'Enter') { ke.preventDefault(); edit.blur(); }
            if (ke.key === 'Escape') { this.openHalfSheet('pages'); }
          });
          nameBtn.replaceWith(edit);
          edit.focus();
          edit.select();
        });

        const countSpan = document.createElement('span');
        countSpan.className = 'sheet-row-meta';
        countSpan.style.cssText = 'font-family:var(--ag-mono);font-size:10.5px;color:var(--ag-ink-secondary);padding:1px 6px;border-radius:999px;background:var(--ag-surface-2);';
        countSpan.textContent = String(pg.boardCount);

        pRow.append(nameBtn, countSpan);

        if (pages.length > 1) {
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'comment-close-btn';
          delBtn.style.cssText = 'width:18px;height:18px;font-size:11px;';
          delBtn.title = `Delete ${pg.name}`;
          delBtn.setAttribute('aria-label', `Delete ${pg.name}`);
          delBtn.textContent = '×';
          delBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            this.host.onDeletePage?.(pg.id);
            this.openHalfSheet('pages');
          });
          pRow.appendChild(delBtn);
        }
        pagesSection.appendChild(pRow);
      }

      const boardsHdr = document.createElement('div');
      boardsHdr.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:4px 2px 0;';
      boardsHdr.innerHTML = `<span style="font-size:10.5px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:var(--ag-ink-muted);">Boards (${allBoards.length})</span>`;

      const search = document.createElement('input');
      search.type = 'search';
      search.className = 'prop-input';
      search.placeholder = 'Filter boards…';
      search.style.height = '32px';
      const listWrap = document.createElement('div');
      listWrap.style.cssText = 'display:flex;flex-direction:column;gap:6px;';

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
          const platShort = formatPlatformLabel(b.platform, true);
          const platFull = formatPlatformLabel(b.platform, false);
          const dimUnit = b.platform.toLowerCase() === 'ios' ? ' pt' : '';
          const thumbHtml = thumbUri
            ? `<img class="sheet-board-thumb" src="${thumbUri}" alt="" style="object-fit:contain;background:var(--ag-surface-0);padding:2px;" />`
            : `<span class="sheet-board-thumb" aria-hidden="true" style="display:grid;place-items:center;color:var(--ag-ink-muted);font-family:var(--ag-mono);font-size:10px;font-weight:500;letter-spacing:0.01em;">${escapeHtml(platShort)}</span>`;
          row.innerHTML =
            `${thumbHtml}` +
            `<div style="flex:1;min-width:0;">` +
            `<div class="sheet-row-title" style="font-size:13px;font-weight:600;color:var(--ag-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(b.label)}</div>` +
            `<div class="sheet-row-meta" style="font-size:11.5px;color:var(--ag-ink-secondary);">${escapeHtml(platFull)} · ${b.w}×${b.h}${dimUnit}</div>` +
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

      const newWrap = document.createElement('div');
      newWrap.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:0.5px solid var(--ag-hairline);';
      const newBtn = document.createElement('button');
      newBtn.type = 'button';
      newBtn.id = 'btn-pages-new-artboard';
      newBtn.className = 'sheet-share-btn';
      newBtn.innerHTML = `<span style="font-weight:600;">+ New artboard</span><span style="font-size:11.5px;color:var(--ag-ink-secondary);">4 sizes</span>`;
      const presetStrip = document.createElement('div');
      presetStrip.style.cssText = 'display:none;grid-template-columns:1fr 1fr;gap:6px;';
      for (const p of [
        { key: 'desktop', label: 'Desktop', dim: '1440×900' },
        { key: 'phone', label: 'Phone', dim: '393×852 pt' },
        { key: 'slide', label: 'Slide 16:9', dim: '1280×720' },
        { key: 'doc', label: 'Doc', dim: '816×1056' },
      ]) {
        const pb = document.createElement('button');
        pb.type = 'button';
        pb.className = 'sheet-share-btn';
        pb.style.cssText = 'flex-direction:column;align-items:flex-start;gap:2px;min-height:0;padding:7px 9px;';
        pb.innerHTML = `<span style="font-size:12px;font-weight:600;color:var(--ag-ink);">${p.label}</span><span style="font-size:10.5px;color:var(--ag-ink-secondary);">${p.dim}</span>`;
        pb.addEventListener('click', () => {
          this.closeHalfSheet();
          this.host.onCreatePresetArtboard?.(p.key);
        });
        presetStrip.appendChild(pb);
      }
      newBtn.addEventListener('click', () => {
        const open = presetStrip.style.display === 'grid';
        presetStrip.style.display = open ? 'none' : 'grid';
      });
      newWrap.append(newBtn, presetStrip);
      bodyEl.append(pagesSection, boardsHdr, search, listWrap, newWrap);
    } else if (sheet === 'tweaks') {
      if (titleEl) titleEl.textContent = 'Live Tweaks';
      const ctrls = this.host.getTweaksControls();
      if (ctrls.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'sheet-empty-state';
        empty.style.cssText =
          'display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px;padding:24px 12px;color:var(--ag-ink-secondary);';
        empty.innerHTML =
          `<svg width="24" height="24" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" style="opacity:0.65;">` +
          `<line x1="2.5" y1="4.5" x2="13.5" y2="4.5"/><circle cx="6" cy="4.5" r="1.5" fill="currentColor"/>` +
          `<line x1="2.5" y1="8" x2="13.5" y2="8"/><circle cx="10.5" cy="8" r="1.5" fill="currentColor"/>` +
          `<line x1="2.5" y1="11.5" x2="13.5" y2="11.5"/><circle cx="5" cy="11.5" r="1.5" fill="currentColor"/></svg>` +
          `<div style="font-size:13px;font-weight:600;color:var(--ag-ink);">No live tweaks yet</div>` +
          `<div style="font-size:12px;line-height:1.45;color:var(--ag-ink-secondary);max-width:230px;">Initialize a UE Spec or add tweaks.json to tune tokens live.</div>`;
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
          } else if (ctrl.type === 'boolean') {
            row.style.cssText =
              'display:flex;flex-direction:row;align-items:center;justify-content:space-between;padding:4px 0;';
            const toggleBtn = document.createElement('button');
            toggleBtn.type = 'button';
            toggleBtn.setAttribute('role', 'switch');
            let checked = Boolean(ctrl.value);
            const syncSwitch = () => {
              toggleBtn.setAttribute('aria-checked', String(checked));
              toggleBtn.style.cssText =
                `width:38px;height:22px;border-radius:9999px;border:1px solid var(--ag-hairline);padding:2px;` +
                `display:inline-flex;align-items:center;cursor:pointer;transition:background-color 150ms ease;` +
                `background:${checked ? 'var(--ag-accent)' : 'var(--ag-surface-3)'};` +
                `justify-content:${checked ? 'flex-end' : 'flex-start'};`;
            };
            const knob = document.createElement('span');
            knob.style.cssText =
              'width:16px;height:16px;border-radius:9999px;background:#FFFFFF;box-shadow:0 1px 2px rgba(0,0,0,0.28);display:block;';
            toggleBtn.appendChild(knob);
            syncSwitch();
            toggleBtn.addEventListener('click', () => {
              checked = !checked;
              syncSwitch();
              this.host.onApplyTweak(ctrl.key, checked, 'immediate');
            });
            row.appendChild(toggleBtn);
          } else if (ctrl.type === 'select' && Array.isArray(ctrl.options) && ctrl.options.length > 0) {
            const sel = document.createElement('select');
            sel.className = 'prop-input';
            sel.style.height = '34px';
            for (const optVal of ctrl.options) {
              const opt = document.createElement('option');
              opt.value = optVal;
              opt.textContent = optVal;
              if (String(ctrl.value) === optVal) opt.selected = true;
              sel.appendChild(opt);
            }
            sel.addEventListener('change', () => this.host.onApplyTweak(ctrl.key, sel.value, 'immediate'));
            row.appendChild(sel);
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
      if (titleEl) titleEl.textContent = `Notes (${threads.length})`;
      if (threads.length === 0) {
        const empty = document.createElement('div');
        empty.style.cssText = 'color:var(--ag-ink-muted);font-size:12.5px;line-height:1.5;padding:8px 2px;';
        empty.textContent = 'No open notes yet. Press C (Comment tool) and click any element to leave targeted feedback.';
        bodyEl.appendChild(empty);
      } else {
        for (const t of threads) {
          const item = document.createElement('div');
          item.className = 'diff-item';
          item.innerHTML =
            `<div style="font-weight:600;font-size:12px;margin-bottom:3px;color:var(--ag-ink);">${escapeHtml(t.screenLabel)} › ${escapeHtml(formatElementDisplayName(t.ueId))}</div>` +
            `<div style="font-size:12.5px;color:var(--ag-ink-secondary);line-height:1.45;">${escapeHtml(t.text)}</div>`;
          bodyEl.appendChild(item);
        }
        const batchBtn = document.createElement('button');
        batchBtn.type = 'button';
        batchBtn.id = 'btn-comments-send-all';
        batchBtn.className = 'dock-ask-btn';
        batchBtn.style.cssText = 'width:100%;justify-content:center;margin-top:6px;height:34px;';
        batchBtn.textContent = this.host.isLiveChat?.()
          ? `Send All ${threads.length} Notes to Agent`
          : `Copy All ${threads.length} Notes for Chat`;
        batchBtn.addEventListener('click', () => {
          this.closeHalfSheet();
          this.host.onSendAllComments?.();
        });
        bodyEl.appendChild(batchBtn);
      }
    } else if (sheet === 'share') {
      if (titleEl) titleEl.textContent = 'Share';
      const primaryFormats: Array<{ fmt: string; label: string; desc: string }> = [
        { fmt: 'standalone-html', label: 'HTML', desc: 'Single offline file' },
        { fmt: 'pdf', label: 'PDF', desc: 'Vector pages' },
        { fmt: 'png', label: 'PNG', desc: 'Board snapshot' },
      ];
      const moreFormats: Array<{ fmt: string; label: string; desc: string }> = [
        { fmt: 'pptx-editable', label: 'PPTX', desc: 'Editable slides' },
        { fmt: 'handoff', label: 'Handoff', desc: 'Tokens & views' },
        { fmt: 'figma-ir', label: 'Figma', desc: 'Structured IR' },
        { fmt: 'claude-bundle', label: 'Claude Design', desc: 'Bundle (.zip)' },
      ];
      const makeShareRow = (item: { fmt: string; label: string; desc: string }) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sheet-share-btn';
        btn.dataset.exportFormat = item.fmt;
        btn.innerHTML =
          `<span class="sheet-row-title" style="font-weight:600;color:var(--ag-ink);">${item.label}</span>` +
          `<span class="sheet-row-meta" style="font-size:11.5px;color:var(--ag-ink-secondary);">${item.desc}</span>`;
        btn.addEventListener('click', () => {
          this.closeHalfSheet();
          this.host.onExportFormat(item.fmt);
        });
        return btn;
      };
      for (const item of primaryFormats) bodyEl.appendChild(makeShareRow(item));

      const details = document.createElement('details');
      details.id = 'share-more-formats';
      details.style.cssText = 'margin-top:2px;';
      const summary = document.createElement('summary');
      summary.style.cssText =
        'list-style:none;cursor:pointer;display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-radius:8px;font-size:12px;font-weight:500;color:var(--ag-ink-secondary);user-select:none;';
      summary.innerHTML = `<span>More formats</span><span aria-hidden="true">›</span>`;
      const moreList = document.createElement('div');
      moreList.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-top:6px;';
      for (const item of moreFormats) moreList.appendChild(makeShareRow(item));
      details.append(summary, moreList);
      bodyEl.appendChild(details);
    } else if (sheet === 'more') {
      if (titleEl) titleEl.textContent = 'More';
      const mode = this.host.getSurfaceMode?.() ?? 'dark';
      const nextModeLabel = mode === 'dark' ? 'Light' : 'Dark';
      const themeBtn = document.createElement('button');
      themeBtn.type = 'button';
      themeBtn.id = 'btn-more-theme';
      themeBtn.className = 'sheet-share-btn';
      themeBtn.innerHTML =
        `<span class="sheet-row-title" style="font-weight:500;color:var(--ag-ink);">Appearance</span>` +
        `<span class="sheet-row-meta" style="font-size:12px;color:var(--ag-ink-secondary);">${getThemeToggleIcon(mode)} ${nextModeLabel}</span>`;
      themeBtn.addEventListener('click', () => {
        this.host.onToggleTheme?.();
        this.openHalfSheet('more');
      });

      const layersBtn = document.createElement('button');
      layersBtn.type = 'button';
      layersBtn.id = 'btn-more-layers';
      layersBtn.className = 'sheet-share-btn';
      layersBtn.innerHTML =
        `<span class="sheet-row-title" style="font-weight:500;color:var(--ag-ink);">Layers</span>` +
        `<span class="sheet-row-meta" style="font-size:11.5px;color:var(--ag-ink-secondary);">Tree</span>`;
      layersBtn.addEventListener('click', () => {
        this.closeHalfSheet();
        this.host.onToggleLayers?.();
      });

      const openNotesCount = this.host.getComments().filter((t) => !t.resolved).length;
      const notesBtn = document.createElement('button');
      notesBtn.type = 'button';
      notesBtn.id = 'btn-more-comments';
      notesBtn.className = 'sheet-share-btn';
      notesBtn.innerHTML =
        `<span class="sheet-row-title" style="font-weight:500;color:var(--ag-ink);">Review Notes</span>` +
        `<span class="sheet-row-meta" style="font-size:11.5px;color:var(--ag-ink-secondary);">${openNotesCount > 0 ? `${openNotesCount} open` : '0'}</span>`;
      notesBtn.addEventListener('click', () => {
        this.openHalfSheet('comments');
      });

      const diffBtn = document.createElement('button');
      diffBtn.type = 'button';
      diffBtn.id = 'btn-more-diff';
      diffBtn.className = 'sheet-share-btn';
      diffBtn.innerHTML =
        `<span class="sheet-row-title" style="font-weight:500;color:var(--ag-ink);">Compare Diff</span>` +
        `<span class="sheet-row-meta" style="font-size:11.5px;color:var(--ag-ink-secondary);">Git</span>`;
      diffBtn.addEventListener('click', () => {
        this.closeHalfSheet();
        this.host.onOpenDiff?.();
      });

      const newArtboardBtn = document.createElement('button');
      newArtboardBtn.type = 'button';
      newArtboardBtn.id = 'btn-more-new';
      newArtboardBtn.className = 'sheet-share-btn';
      newArtboardBtn.innerHTML =
        `<span class="sheet-row-title" style="font-weight:500;color:var(--ag-ink);">New Artboard</span>` +
        `<span class="sheet-row-meta" style="font-size:11.5px;color:var(--ag-ink-secondary);">+</span>`;
      newArtboardBtn.addEventListener('click', () => {
        this.openHalfSheet('pages');
        document.getElementById('btn-pages-new-artboard')?.click();
      });

      const undoRedoRow = document.createElement('div');
      undoRedoRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:6px;padding-top:4px;border-top:1px solid var(--ag-hairline);';
      const undoCount = this.host.getUndoCount?.() ?? 0;
      const redoCount = this.host.getRedoCount?.() ?? 0;

      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.id = 'btn-more-undo';
      undoBtn.className = 'sheet-share-btn';
      undoBtn.disabled = undoCount === 0;
      undoBtn.style.opacity = undoCount === 0 ? '0.45' : '1';
      undoBtn.innerHTML = `<span style="font-weight:500;color:var(--ag-ink);">Undo</span><span style="font-size:11px;color:var(--ag-ink-secondary);">⌘Z</span>`;
      undoBtn.addEventListener('click', () => {
        this.host.onUndo?.();
        this.openHalfSheet('more');
      });

      const redoBtn = document.createElement('button');
      redoBtn.type = 'button';
      redoBtn.id = 'btn-more-redo';
      redoBtn.className = 'sheet-share-btn';
      redoBtn.disabled = redoCount === 0;
      redoBtn.style.opacity = redoCount === 0 ? '0.45' : '1';
      redoBtn.innerHTML = `<span style="font-weight:500;color:var(--ag-ink);">Redo</span><span style="font-size:11px;color:var(--ag-ink-secondary);">⇧⌘Z</span>`;
      redoBtn.addEventListener('click', () => {
        this.host.onRedo?.();
        this.openHalfSheet('more');
      });

      undoRedoRow.append(undoBtn, redoBtn);
      bodyEl.append(themeBtn, layersBtn, notesBtn, diffBtn, newArtboardBtn, undoRedoRow);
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
    this.host.onBeforeOpenOverlay?.('pager');
    this.pagerOpen = true;
    this.pagerPlayMode = playMode;
    this.pagerChoices = createFlowChoices();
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
    this.pagerChoices = createFlowChoices();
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
      loading.className = 'pager-skeleton';
      loading.setAttribute('role', 'status');
      loading.setAttribute('aria-busy', 'true');
      loading.innerHTML = `
        <div class="pager-skeleton-head" aria-hidden="true">
          <div class="pager-skeleton-bar ag-shimmer" style="width: 42%;"></div>
          <div class="pager-skeleton-bar ag-shimmer" style="width: 18%;"></div>
        </div>
        <div class="pager-skeleton-hero ag-shimmer" aria-hidden="true"></div>
        <div class="pager-skeleton-cols" aria-hidden="true">
          <div class="pager-skeleton-block ag-shimmer"></div>
          <div class="pager-skeleton-block ag-shimmer"></div>
        </div>
        <div class="pager-skeleton-caption"></div>
      `;
      const captionEl = loading.querySelector<HTMLElement>('.pager-skeleton-caption');
      if (captionEl) captionEl.textContent = `Loading ${board.label}…`;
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
        this.pagerChoices.mount(wrap);
        const outgoing = this.host.getFlowEdgesForBoard(board.id);
        shadow.addEventListener('click', (ev) => {
          const path = ev.composedPath();
          for (const node of path) {
            if (!(node instanceof Element)) continue;
            const ueId = node.getAttribute('data-ue-id');
            if (!ueId) continue;
            if (node.closest('[disabled],[aria-disabled=true],[inert],[hidden]')) return;
            const matches = outgoing.filter((e) => e.sourceUeId === ueId && e.trigger === 'tap');
            if (matches.length !== 1 || matches[0]!.branches.length !== 1) continue;
            const branch = matches[0]!.branches[0]!;
            if (branch.condition) continue;
            const targetId = branch.targetBoardId;
            const targetBoard = targetId ? this.host.getBoardById(targetId) : undefined;
            if (targetId && targetBoard) {
              ev.preventDefault();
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

    // Transient zoom badge clicks to Fit All
    byId('zoom-badge')?.addEventListener('click', () => this.host.onZoomFit?.(), sig);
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
        this.pagerChoices = createFlowChoices();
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
