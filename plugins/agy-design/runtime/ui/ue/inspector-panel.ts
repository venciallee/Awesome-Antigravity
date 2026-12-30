/**
 * InspectorPanelController (`runtime/ui/ue/inspector-panel.ts`)
 *
 * Pure desktop UE view controller owning:
 * - Left Layers Tree (`#layers-tree`)
 * - Right Design Inspector (`#inspector-design-body`: lifecycle status + branch-on-edit,
 *   canonical `MIN_ARTBOARD_PX` geometry inputs, Flexbox Auto-Layout & alignment matrix,
 *   fill/radius/padding)
 * - Right Live Tweaks (`#inspector-tweaks-body`)
 *
 * Uses shared `ue/dom-utils.ts` (zero duplicated `escapeHtml`) and typed host callbacks.
 */

import type { BoardLifecycleStatus } from '../library-view.ts';
import { formatStatusBadgeHtml, isFrozenBoardStatus, normalizeBoardStatus } from '../library-view.ts';
import { MIN_ARTBOARD_PX } from '../engine/constants.ts';
import type { BoardManifestItem, LayerNodeSummary, TweakControlSpec } from '../engine/types.ts';
import { escapeHtml, formatPlatformLabel, makeNumericProp, makeTextProp } from './dom-utils.ts';

export interface InspectorPanelHost {
  layersTreeEl: HTMLElement;
  inspectorDesignEl: HTMLElement;
  inspectorTweaksEl: HTMLElement;
  getBoards: () => BoardManifestItem[];
  getBoard: (boardId: string) => BoardManifestItem | undefined;
  getMountedLayers: (boardId: string) => LayerNodeSummary[];
  getSelectedBoardId: () => string | null;
  getSelectedUeId: () => string | null;
  getElementComputedStyle: (boardId: string, ueId: string) => CSSStyleDeclaration | null;
  getTweaksControls: () => TweakControlSpec[];
  onSelectBoard: (boardId: string, ueId: string | null) => void;
  onPanToBoard: (boardId: string) => void;
  onSetBoardStatus: (boardId: string, status: BoardLifecycleStatus) => void;
  onBranchBoard: (boardId: string) => void;
  onOpenDiff: (boardId: string) => void;
  onCompareCandidate: (left: string, right: string) => void;
  onPromoteCandidate: (boardId: string) => void;
  onTransformBoard: (boardId: string, patch: { x?: number; y?: number; w?: number; h?: number }) => void;
  onApplyStyle: (boardId: string, ueId: string, styles: Record<string, string>, flush: 'immediate' | 'debounced') => void;
  onApplyTweak: (key: string, value: string | number | boolean, flush: 'immediate' | 'debounced') => void;
}

export class InspectorPanelController {
  private readonly host: InspectorPanelHost;

  constructor(host: InspectorPanelHost) {
    this.host = host;
  }

  public switchTab(tab: 'design' | 'tweaks'): void {
    const tDesign = document.getElementById('tab-design');
    const tTweaks = document.getElementById('tab-tweaks');
    if (tDesign) tDesign.dataset.active = String(tab === 'design');
    if (tTweaks) tTweaks.dataset.active = String(tab === 'tweaks');
    this.host.inspectorDesignEl.style.display = tab === 'design' ? 'block' : 'none';
    this.host.inspectorTweaksEl.style.display = tab === 'tweaks' ? 'block' : 'none';
  }

  public renderLayersTree(): void {
    const frag = document.createDocumentFragment();
    const selBoardId = this.host.getSelectedBoardId();
    const selUeId = this.host.getSelectedUeId();

    for (const board of this.host.getBoards()) {
      const row = document.createElement('div');
      row.className = 'layer-row';
      row.dataset.selected = String(board.id === selBoardId && selUeId === null);
      row.innerHTML = `<span class="layer-kind">${escapeHtml(formatPlatformLabel(board.platform, true))}</span><span>${escapeHtml(board.label)}</span>`;
      row.addEventListener('click', () => {
        this.host.onSelectBoard(board.id, null);
        this.host.onPanToBoard(board.id);
      });
      frag.appendChild(row);

      if (board.id === selBoardId) {
        const layers = this.host.getMountedLayers(board.id);
        for (const layer of layers) {
          const lRow = document.createElement('div');
          lRow.className = 'layer-row';
          lRow.style.paddingLeft = `${10 + layer.depth * 12}px`;
          lRow.dataset.selected = String(layer.ueId === selUeId);
          lRow.innerHTML = `<span class="layer-kind">${escapeHtml(layer.kind)}</span><span>${escapeHtml(layer.name)}</span>`;
          lRow.addEventListener('click', () => {
            this.host.onSelectBoard(board.id, layer.ueId);
          });
          frag.appendChild(lRow);
        }
      }
    }

    this.host.layersTreeEl.replaceChildren(frag);
  }

  public renderDesignInspector(): void {
    const root = this.host.inspectorDesignEl;
    root.replaceChildren();

    const selBoardId = this.host.getSelectedBoardId();
    if (!selBoardId) {
      const empty = document.createElement('div');
      empty.style.cssText = 'color:var(--ag-ink-muted);padding:12px 4px;';
      empty.textContent = 'Select an artboard or element to inspect Auto-Layout, spacing, radius, and colors.';
      root.appendChild(empty);
      return;
    }

    const board = this.host.getBoard(selBoardId);
    if (!board) return;

    const boardStatus = normalizeBoardStatus(board.status);
    const isFrozen = isFrozenBoardStatus(boardStatus);
    const approvedModified =
      boardStatus === 'approved' &&
      Boolean(board.approval?.approvedContentHash && board.approval.approvedContentHash !== board.contentHash);

    // 1. Lifecycle Status & Branch-on-Edit
    const lifeSec = document.createElement('div');
    lifeSec.className = 'prop-section';
    lifeSec.innerHTML = `<div class="prop-title">Lifecycle · ${formatStatusBadgeHtml(boardStatus, approvedModified)}</div>`;

    const statusSel = document.createElement('select');
    statusSel.className = 'prop-input';
    const statuses: BoardLifecycleStatus[] = ['draft', 'in-review', 'approved', 'implemented', 'archived'];
    for (const st of statuses) {
      const opt = document.createElement('option');
      opt.value = st;
      opt.textContent = st;
      opt.selected = st === boardStatus;
      statusSel.appendChild(opt);
    }
    statusSel.addEventListener('change', () => {
      this.host.onSetBoardStatus(board.id, statusSel.value as BoardLifecycleStatus);
    });
    if (board.zone==='exploration') {
      const note = document.createElement('p');
      note.className='prop-label';
      note.textContent='Exploration · excluded from default export';
      lifeSec.appendChild(note);
      const peers=this.host.getBoards().filter(b=>b.zone==='exploration'&&b.id!==board.id&&b.platform===board.platform&&!b.hidden);
      if(peers.length){
        const compare=document.createElement('select');
        compare.className='prop-input';
        compare.setAttribute('aria-label','Compare with another exploration');
        compare.appendChild(new Option('Compare with…',''));
        for(const peer of peers) compare.appendChild(new Option(peer.label,peer.id));
        compare.addEventListener('change',()=>{
          if(compare.value)this.host.onCompareCandidate(board.id,compare.value);
          compare.value='';
        });
        lifeSec.appendChild(compare);
      }
      const use=document.createElement('button');
      use.className='tb-btn';
      use.textContent='Use as draft';
      use.addEventListener('click',()=>this.host.onPromoteCandidate(board.id));
      lifeSec.appendChild(use);
    } else {
      lifeSec.appendChild(statusSel);
    }

    const actionsRow = document.createElement('div');
    actionsRow.style.cssText = 'display:flex;gap:6px;margin-top:8px;';
    const diffBtn = document.createElement('button');
    diffBtn.className = 'tb-btn';
    diffBtn.style.flex = '1';
    diffBtn.textContent = 'Diff';
    diffBtn.addEventListener('click', () => this.host.onOpenDiff(board.id));
    actionsRow.appendChild(diffBtn);
    const twin = this.host.getBoards().find((other) =>
      !other.hidden && other.status!=='archived' &&
      (other.themePair?.sourceId===board.id || board.themePair?.sourceId===other.id));
    if(twin){
      const compare = document.createElement('button');
      compare.className = 'tb-btn';
      compare.textContent = 'Compare themes';
      compare.addEventListener('click',()=>this.host.onCompareCandidate(board.id,twin.id));
      actionsRow.appendChild(compare);
    }

    if (isFrozen) {
      const banner = document.createElement('div');
      banner.className = 'frozen-banner';
      banner.innerHTML = `<span>This board is <strong>${escapeHtml(boardStatus)}</strong> (read-only). Branch a draft copy to iterate safely.</span>`;
      const branchBtn = document.createElement('button');
      branchBtn.className = 'dock-ask-btn';
      branchBtn.style.height = '28px';
      branchBtn.textContent = 'Branch Copy to Edit';
      branchBtn.addEventListener('click', () => this.host.onBranchBoard(board.id));
      banner.appendChild(branchBtn);
      lifeSec.appendChild(banner);
    }
    lifeSec.appendChild(actionsRow);
    root.appendChild(lifeSec);

    // 2. Artboard Geometry (canonical MIN_ARTBOARD_PX = 160)
    const geoSec = document.createElement('div');
    geoSec.className = 'prop-section';
    geoSec.innerHTML = `<div class="prop-title">Artboard · ${escapeHtml(board.label)}</div>`;
    const geoGrid = document.createElement('div');
    geoGrid.className = 'prop-grid';
    geoGrid.append(
      makeNumericProp('X', board.x, (v) => this.host.onTransformBoard(board.id, { x: v })),
      makeNumericProp('Y', board.y, (v) => this.host.onTransformBoard(board.id, { y: v })),
      makeNumericProp('W', board.w, (v) => this.host.onTransformBoard(board.id, { w: Math.max(MIN_ARTBOARD_PX, v) }), {
        min: MIN_ARTBOARD_PX,
      }),
      makeNumericProp('H', board.h, (v) => this.host.onTransformBoard(board.id, { h: Math.max(MIN_ARTBOARD_PX, v) }), {
        min: MIN_ARTBOARD_PX,
      }),
    );
    geoSec.appendChild(geoGrid);
    root.appendChild(geoSec);

    // 3. Selected Element Auto-Layout & Appearance
    const selUeId = this.host.getSelectedUeId();
    if (!selUeId) return;
    const cs = this.host.getElementComputedStyle(board.id, selUeId);
    if (!cs) return;

    const flexSec = document.createElement('div');
    flexSec.className = 'prop-section';
    flexSec.innerHTML = `<div class="prop-title">Element · ${escapeHtml(selUeId)}</div>`;

    const flexGrid = document.createElement('div');
    flexGrid.className = 'prop-grid';
    flexGrid.append(
      makeTextProp('Gap', cs.gap === 'normal' ? '0px' : cs.gap, (val) =>
        this.host.onApplyStyle(board.id, selUeId, { gap: val }, 'immediate'),
      ),
      makeTextProp('Padding', cs.padding, (val) =>
        this.host.onApplyStyle(board.id, selUeId, { padding: val }, 'immediate'),
      ),
      makeTextProp('Radius', cs.borderRadius, (val) =>
        this.host.onApplyStyle(board.id, selUeId, { 'border-radius': val }, 'immediate'),
      ),
      makeTextProp('Fill', cs.backgroundColor, (val) =>
        this.host.onApplyStyle(board.id, selUeId, { 'background-color': val }, 'immediate'),
      ),
    );
    flexSec.appendChild(flexGrid);
    root.appendChild(flexSec);
  }

  public renderTweaksInspector(): void {
    const root = this.host.inspectorTweaksEl;
    root.replaceChildren();
    const controls = this.host.getTweaksControls();

    if (controls.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'color:var(--ag-ink-muted);padding:12px 4px;';
      empty.textContent = 'No live tweaks defined in .design/tweaks.json yet.';
      root.appendChild(empty);
      return;
    }

    for (const ctrl of controls) {
      const field = document.createElement('div');
      field.className = 'prop-field';
      field.style.marginBottom = '12px';
      const label = document.createElement('label');
      label.textContent = `${ctrl.label}${ctrl.unit ? ` (${ctrl.value}${ctrl.unit})` : ''}`;
      field.appendChild(label);

      if (ctrl.type === 'range') {
        const input = document.createElement('input');
        input.type = 'range';
        input.min = String(ctrl.min ?? 0);
        input.max = String(ctrl.max ?? 100);
        input.step = String(ctrl.step ?? 1);
        input.value = String(ctrl.value);
        input.addEventListener('input', () => {
          const num = Number(input.value);
          label.textContent = `${ctrl.label}${ctrl.unit ? ` (${num}${ctrl.unit})` : ''}`;
          this.host.onApplyTweak(ctrl.key, num, 'debounced');
        });
        input.addEventListener('change', () => this.host.onApplyTweak(ctrl.key, Number(input.value), 'immediate'));
        field.appendChild(input);
      } else if (ctrl.type === 'color') {
        const input = document.createElement('input');
        input.type = 'color';
        input.value = String(ctrl.value);
        input.style.cssText = 'width:100%;height:30px;border:1px solid var(--ag-border);border-radius:6px;background:transparent;';
        input.addEventListener('input', () => this.host.onApplyTweak(ctrl.key, input.value, 'debounced'));
        input.addEventListener('change', () => this.host.onApplyTweak(ctrl.key, input.value, 'immediate'));
        field.appendChild(input);
      } else if (ctrl.type === 'select' && Array.isArray(ctrl.options)) {
        const sel = document.createElement('select');
        sel.className = 'prop-input';
        for (const optVal of ctrl.options) {
          const opt = document.createElement('option');
          opt.value = optVal;
          opt.textContent = optVal;
          opt.selected = optVal === String(ctrl.value);
          sel.appendChild(opt);
        }
        sel.addEventListener('change', () => this.host.onApplyTweak(ctrl.key, sel.value, 'immediate'));
        field.appendChild(sel);
      } else {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'prop-input';
        input.value = String(ctrl.value);
        input.addEventListener('change', () => this.host.onApplyTweak(ctrl.key, input.value, 'immediate'));
        field.appendChild(input);
      }

      root.appendChild(field);
    }
  }
}
