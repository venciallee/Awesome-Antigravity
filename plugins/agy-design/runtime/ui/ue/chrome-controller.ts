/**
 * ChromeController (`runtime/ui/ue/chrome-controller.ts`)
 *
 * Pure UE view controller owning Desktop Topbar, Ask Popover, Empty Artboard
 * Preset Cards, Comment Popover, Undo/Redo/Zoom/Theme controls, Sync Pill,
 * Toast notifications, and Window Keyboard Shortcuts — backed by a single
 * `AbortController` so `dispose()` removes 100% of DOM/window listeners.
 */

import type { FlowDisplayMode } from '../flow-layer.ts';
import type { PersistenceStatus } from '../rpc-client.ts';
import { TOAST_DEFAULT_DURATION_MS } from '../engine/constants.ts';
import type { ToolMode } from '../engine/types.ts';
import { copyTextToClipboard } from './dom-utils.ts';
import { getThemeToggleIcon } from './presets.ts';
import { cgMode, cgModes, designPrompt, type CgMode } from './design-mode.ts';

export interface ChromeControllerHost {
  isMobileLayout: () => boolean;
  getBoardCount: () => number;
  getActivePageName?: () => string | undefined;
  getProjectTitle: () => string | undefined;
  getActivePack: () => string | undefined;
  getSurfaceMode: () => 'light' | 'dark';
  getUndoCount: () => number;
  getRedoCount: () => number;
  isLibraryVisible: () => boolean;
  onToggleLibrary: (open: boolean) => void;
  onOpenMobilePagesSheet: () => void;
  onOpenDesktopPopover?: (kind: 'pages' | 'tweaks' | 'share' | 'more') => void;
  onOpenFocusPager?: (playMode: boolean) => void;
  onInsertDockElement?: (kind: 'text' | 'frame' | 'rect' | 'sticky') => void;
  onBeforeOpenAsk?: () => void;
  onCreatePresetArtboard: (presetKey: string) => void;
  onPromptAgent: (prompt: string) => boolean | Promise<boolean> | void;
  onOpenDiff: () => void;
  onToggleRawDom: () => boolean;
  onSetTool: (tool: ToolMode) => void;
  onSetFlowMode: (mode: FlowDisplayMode) => void;
  onSelectPack: (packId: string) => void;
  onToggleTheme: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onZoomStep: (factor: number) => void;
  onZoomReset: () => void;
  onZoomFit: () => void;
  onSwitchInspectorTab: (tab: 'design' | 'tweaks') => void;
  onCloseCommentPopover: () => void;
  onSubmitComment: (sendToAgent: boolean) => void;
  onExportFormat: (format: string) => void;
  onHandleEscape: () => void;
  onAltKeyChange: (held: boolean) => void;
  onSpaceKeyChange: (held: boolean) => void;
  onPanelLayoutChanged: () => void;
}

export class ChromeController {
  private readonly host: ChromeControllerHost;
  private readonly ac: AbortController;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private askBusy = false;
  private bananaDefaulted = false;
  private askCopyPayload = '';

  constructor(host: ChromeControllerHost) {
    this.host = host;
    this.ac = new AbortController();
    this.bindControls();
  }

  public dispose(): void {
    this.ac.abort();
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
  }

  public syncEmptyCanvasState(): void {
    const isEmpty = this.host.getBoardCount() === 0;
    const appEl = document.getElementById('app');
    if (appEl) appEl.dataset.emptyCanvas = String(isEmpty);
    const newBtn = document.getElementById('btn-new-design') as HTMLButtonElement | null;
    if (newBtn) newBtn.hidden = isEmpty;
    const pageLabelEl = document.getElementById('page-switcher-label');
    if (pageLabelEl) {
      const pageName = this.host.getActivePageName?.()?.trim();
      const title = this.host.getProjectTitle()?.trim();
      pageLabelEl.textContent = pageName || (title && title !== 'Untitled Design' && title.length <= 20 ? title : 'Page 1');
    }
  }

  public setCanvasLoading(loading: boolean, label?: string): void {
    const appEl = document.getElementById('app');
    if (appEl) appEl.dataset.loading = String(loading);
    const stageEl = document.getElementById('canvas-loading-stage');
    if (stageEl) stageEl.setAttribute('aria-busy', String(loading));
    if (label !== undefined) {
      const labelEl = document.getElementById('canvas-loading-label');
      if (labelEl) labelEl.textContent = label;
    }
  }

  public syncBridgeStatus(isLiveChat: boolean, _canUpdateContext: boolean): void {
    const appEl = document.getElementById('app');
    if (appEl) appEl.dataset.liveChat = String(isLiveChat);
    const statusEl = document.getElementById('bridge-status');
    const labelEl = document.getElementById('bridge-status-label');
    if (statusEl) statusEl.dataset.mode = isLiveChat ? 'live' : 'standalone';
    if (labelEl) labelEl.textContent = isLiveChat ? 'Live Chat' : 'Standalone';
    const sendBtn = document.getElementById('btn-comment-send') as HTMLButtonElement | null;
    if (sendBtn) {
      sendBtn.style.display = 'inline-flex';
      sendBtn.textContent = isLiveChat ? 'Send' : 'Copy';
    }
    this.syncWorkflowHint();
  }

  public syncSurfaceModeButton(): void {
    const mode = this.host.getSurfaceMode();
    const btn = document.getElementById('btn-surface-mode');
    if (btn) {
      btn.textContent = getThemeToggleIcon(mode);
      btn.title = mode === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme';
    }
  }

  public syncPackSelect(): void {
    const sel = document.getElementById('select-pack') as HTMLSelectElement | null;
    const firstPack = this.host.getActivePack();
    if (sel && firstPack) {
      if (!Array.from(sel.options).some((o) => o.value === firstPack)) {
        const opt = document.createElement('option');
        opt.value = firstPack;
        opt.textContent = firstPack;
        sel.appendChild(opt);
      }
      sel.value = firstPack;
    }
  }

  public syncUndoRedoButtons(): void {
    const undoBtn = document.getElementById('btn-undo') as HTMLButtonElement | null;
    const redoBtn = document.getElementById('btn-redo') as HTMLButtonElement | null;
    if (undoBtn) undoBtn.disabled = this.host.getUndoCount() === 0;
    if (redoBtn) redoBtn.disabled = this.host.getRedoCount() === 0;
  }

  public syncZoomReadout(zoom: number): void {
    const pct = `${Math.round(Math.max(0.01, zoom) * 100)}%`;
    const resetBtn = document.getElementById('btn-zoom-reset');
    if (resetBtn && resetBtn.textContent !== pct) {
      resetBtn.textContent = pct;
    }
  }

  public syncToolButtons(active: ToolMode): void {
    const map: Array<[string, ToolMode]> = [
      ['btn-tool-select', 'select'],
      ['btn-tool-hand', 'hand'],
      ['btn-tool-comment', 'comment'],
    ];
    for (const [id, tool] of map) {
      const el = document.getElementById(id);
      if (el) el.dataset.active = String(tool === active);
    }
  }

  public updateSyncPill(status: PersistenceStatus, detail?: string): void {
    const el = document.getElementById('sync-pill');
    if (!el) return;
    el.dataset.status = status;
    el.hidden = status === 'saved';
    el.textContent =
      detail ??
      (status === 'saved'
        ? 'Saved'
        : status === 'saving'
          ? 'Saving…'
          : status === 'conflict'
            ? 'Conflict'
            : 'Retry');
  }

  public toggleAskPopover(forceOpen?: boolean, startBanana = false, mode?: CgMode): void {
    const popover = document.getElementById('ask-popover') as HTMLDivElement | null;
    if (!popover) return;
    const nextOpen = forceOpen !== undefined ? forceOpen : popover.hidden;
    if (nextOpen) {
      this.host.onBeforeOpenAsk?.();
    } else {
      this.setAskStatus(null);
      this.setAskBusy(false);
    }
    popover.hidden = !nextOpen;
    const banana = document.getElementById('ask-banana') as HTMLInputElement | null;
    if (banana && (!nextOpen || startBanana || mode)) {
      const draft = document.getElementById('ask-agent-input') as HTMLTextAreaElement | null;
      this.bananaDefaulted = nextOpen && !!mode && !draft?.value.trim() &&
        document.getElementById('app')?.dataset.emptyCanvas === 'true';
      banana.checked = nextOpen && (startBanana || this.bananaDefaulted);
    }
    const picker = document.getElementById('ask-workflow') as HTMLSelectElement | null;
    if (picker) {
      if (!nextOpen || startBanana || mode) picker.value = nextOpen && mode ? mode : '';
      this.syncWorkflowHint();
    }
    if (nextOpen) {
      const input = document.getElementById('ask-agent-input') as HTMLTextAreaElement | null;
      if (startBanana && input) input.value = '';
      input?.focus();
    }
  }

  private syncWorkflowHint(): void {
    const picker = document.getElementById('ask-workflow') as HTMLSelectElement | null;
    const mode = cgMode(picker?.value ?? '');
    document.getElementById('ask-popover')?.toggleAttribute('data-cg', !!mode);
    const auto = picker?.querySelector<HTMLOptionElement>('option[value="auto"]');
    if (auto) {
      const shortLabel = mode && document.getElementById('app')?.dataset.emptyCanvas === 'true';
      auto.text = shortLabel ? 'Auto' : cgModes.auto.label;
    }
    const input = document.getElementById('ask-agent-input') as HTMLTextAreaElement | null;
    if (input) {
      input.placeholder = mode ? cgModes[mode].placeholder
        : document.getElementById('app')?.dataset.liveChat === 'true'
          ? 'Describe a screen, layout, or change...'
          : 'Describe a design (use /design side pane for live AI)...';
    }
    const label = document.querySelector<HTMLLabelElement>('#ask-popover .banana-mode');
    if (label) label.title = mode ? 'Generate concept art online before building the game or animation' : '';
    const hint = document.getElementById('ask-banana-hint');
    if (hint) {
      hint.hidden = !!mode && !document.querySelector('#ask-banana:checked');
      hint.textContent = mode ? 'Generate concept art online first' : 'Compare two concepts online';
    }
    this.syncExamples();
  }

  private syncExamples(): void {
    const input = document.getElementById('ask-agent-input') as HTMLTextAreaElement | null;
    const picker = document.getElementById('ask-workflow') as HTMLSelectElement | null;
    const heading = document.getElementById('cg-examples-heading');
    if (!input || !picker || !heading) return;
    const examples = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-cg-example]'));
    const custom = !!input.value.trim() && !examples.some(b => b.dataset.brief === input.value);
    heading.textContent = custom ? 'Choose a format' : 'Try an example';
    for (const button of examples) {
      button.title = custom ? 'Change format and keep your brief' : 'Use this example';
      button.setAttribute('aria-pressed', String(button.dataset.cgExample === picker.value));
    }
  }

  public setAskBusy(busy: boolean): void {
    this.askBusy = busy;
    const btn = document.getElementById('ask-agent-submit') as HTMLButtonElement | null;
    if (btn) btn.disabled = busy;
    const banana = document.getElementById('ask-banana') as HTMLInputElement | null;
    if (banana) banana.disabled = busy;
    const picker = document.getElementById('ask-workflow') as HTMLSelectElement | null;
    if (picker) picker.disabled = busy;
    for (const example of document.querySelectorAll<HTMLButtonElement>('[data-cg-example]')) example.disabled = busy;
  }

  public setAskStatus(
    message: string | null,
    opts?: { showCopy?: boolean; copyText?: string; copyLabel?: string },
  ): void {
    const row = document.getElementById('ask-status-row') as HTMLDivElement | null;
    const textEl = document.getElementById('ask-status-text') as HTMLSpanElement | null;
    const copyBtn = document.getElementById('ask-copy-btn') as HTMLButtonElement | null;
    if (!row || !textEl) return;
    if (!message) {
      row.hidden = true;
      textEl.textContent = '';
      this.askCopyPayload = '';
      if (copyBtn) copyBtn.hidden = true;
      return;
    }
    row.hidden = false;
    textEl.textContent = message;
    this.askCopyPayload = opts?.copyText ?? '';
    if (copyBtn) {
      copyBtn.hidden = !opts?.showCopy;
      copyBtn.textContent = opts?.copyLabel ?? 'Copy';
    }
  }

  public showToast(message: string, durationMs = TOAST_DEFAULT_DURATION_MS): void {
    const toastEl = document.getElementById('toast');
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.dataset.visible = 'true';
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      toastEl.dataset.visible = 'false';
    }, durationMs);
  }

  private async submitAskPopover(): Promise<void> {
    if (this.askBusy) return;
    const input = document.getElementById('ask-agent-input') as HTMLTextAreaElement | null;
    const brief = input?.value.trim() ?? '';
    if (!brief) return;
    const banana = document.getElementById('ask-banana') as HTMLInputElement | null;
    const picker = document.getElementById('ask-workflow') as HTMLSelectElement | null;
    const text = designPrompt(brief, cgMode(picker?.value ?? ''), !!banana?.checked);
    this.setAskStatus(null);
    this.setAskBusy(true);
    try {
      const dispatched = await this.host.onPromptAgent(text);
      if (dispatched !== false) {
        if (input) input.value = '';
        this.toggleAskPopover(false);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Unable to reach Antigravity.';
      this.setAskStatus(reason, { showCopy: true, copyText: text });
    } finally {
      this.setAskBusy(false);
    }
  }

  private bindControls(): void {
    const { signal } = this.ac;
    const byId = (id: string) => document.getElementById(id);

    byId('btn-toggle-library')?.addEventListener(
      'click',
      () => {
        if (this.host.onOpenDesktopPopover) {
          this.host.onOpenDesktopPopover('pages');
        } else {
          this.host.onOpenMobilePagesSheet();
        }
      },
      { signal },
    );

    byId('btn-top-play')?.addEventListener(
      'click',
      () => this.host.onOpenFocusPager?.(false),
      { signal },
    );

    byId('btn-top-tweaks')?.addEventListener(
      'click',
      () => this.host.onOpenDesktopPopover?.('tweaks'),
      { signal },
    );

    byId('btn-top-share')?.addEventListener(
      'click',
      () => this.host.onOpenDesktopPopover?.('share'),
      { signal },
    );

    byId('btn-top-more')?.addEventListener(
      'click',
      () => this.host.onOpenDesktopPopover?.('more'),
      { signal },
    );

    const dockInsertBtns = document.querySelectorAll<HTMLElement>('#canvas-dock [data-dock-insert]');
    for (let i = 0; i < dockInsertBtns.length; i++) {
      const btn = dockInsertBtns[i]!;
      btn.addEventListener(
        'click',
        () => {
          const kind = btn.dataset.dockInsert as 'text' | 'frame' | 'rect' | 'sticky' | undefined;
          if (kind) this.host.onInsertDockElement?.(kind);
        },
        { signal },
      );
    }

    byId('btn-canvas-tab')?.addEventListener('click', () => this.host.onToggleLibrary(false), { signal });
    byId('btn-new-design')?.addEventListener('click', () => this.toggleAskPopover(true), { signal });
    byId('btn-ask-agent')?.addEventListener('click', () => this.toggleAskPopover(), { signal });
    byId('ask-agent-submit')?.addEventListener('click', () => void this.submitAskPopover(), { signal });
    byId('ask-cg-close')?.addEventListener('click', () => {
      this.toggleAskPopover(false);
      byId('btn-ask-agent')?.focus();
    }, { signal });
    const picker = byId('ask-workflow') as HTMLSelectElement | null;
    if (picker) {
      picker.options.length = 1;
      for (const [mode, { label }] of Object.entries(cgModes)) picker.add(new Option(label, mode));
      const examples = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-cg-example]'));
      for (const button of examples) {
        button.addEventListener('click', () => {
          const input = byId('ask-agent-input') as HTMLTextAreaElement | null;
          const mode = cgMode(button.dataset.cgExample ?? '');
          if (!input || !mode || this.askBusy) return;
          // Replace only untouched sample text. User edits survive a change of medium.
          if (!input.value.trim() || examples.some(b => b.dataset.brief === input.value)) {
            input.value = button.dataset.brief ?? '';
          }
          picker.value = mode;
          picker.dispatchEvent(new Event('change'));
        }, { signal });
      }
      picker.addEventListener('change', () => {
        if (this.bananaDefaulted && !cgMode(picker.value)) {
          const banana = byId('ask-banana') as HTMLInputElement | null;
          if (banana) banana.checked = false;
          this.bananaDefaulted = false;
        }
        this.syncWorkflowHint();
        this.setAskStatus(null);
        byId('ask-agent-input')?.focus();
      }, { signal });
    }
    byId('ask-banana')?.addEventListener('change', () => {
      this.bananaDefaulted = false;
      this.syncWorkflowHint();
      this.setAskStatus(null);
      byId('ask-agent-input')?.focus();
    }, { signal });
    byId('ask-agent-input')?.addEventListener('input', () => {
      this.syncExamples();
      this.setAskStatus(null);
    }, { signal });
    byId('ask-copy-btn')?.addEventListener(
      'click',
      () => {
        const input = byId('ask-agent-input') as HTMLTextAreaElement | null;
        const payload = this.askCopyPayload || input?.value.trim() || '';
        if (!payload) return;
        const btn = byId('ask-copy-btn') as HTMLButtonElement | null;
        void copyTextToClipboard(payload).then((ok) => {
          if (btn) btn.textContent = ok ? 'Copied ✓' : 'Select & ⌘C';
          if (ok) {
            this.showToast('Prompt copied — paste into Antigravity chat', 3200);
          } else {
            // Keep the editable brief intact, including when the payload adds board context.
            const message = byId('ask-status-text');
            if (message) {
              message.textContent = payload;
              const range = document.createRange();
              range.selectNodeContents(message);
              const selection = window.getSelection();
              selection?.removeAllRanges();
              selection?.addRange(range);
            }
          }
        });
      },
      { signal },
    );
    byId('ask-agent-input')?.addEventListener(
      'keydown',
      (e: KeyboardEvent) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          void this.submitAskPopover();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          this.toggleAskPopover(false);
        }
      },
      { signal },
    );

    const presetButtons = document.querySelectorAll<HTMLElement>('.artboard-preset-card[data-preset]');
    for (let i = 0; i < presetButtons.length; i++) {
      const btn = presetButtons[i]!;
      btn.addEventListener(
        'click',
        () => {
          if (btn.dataset.preset) this.host.onCreatePresetArtboard(btn.dataset.preset);
        },
        { signal },
      );
    }

    byId('btn-open-diff')?.addEventListener('click', () => this.host.onOpenDiff(), { signal });

    byId('btn-toggle-layers')?.addEventListener(
      'click',
      (e) => {
        const panel = byId('layers-panel');
        if (!panel) return;
        const collapsed = panel.dataset.collapsed === 'true';
        panel.dataset.collapsed = String(!collapsed);
        (e.currentTarget as HTMLElement).dataset.active = String(collapsed);
        this.host.onPanelLayoutChanged();
      },
      { signal },
    );

    byId('btn-close-layers')?.addEventListener(
      'click',
      () => {
        const panel = byId('layers-panel');
        if (!panel) return;
        panel.dataset.collapsed = 'true';
        const toggleBtn = byId('btn-toggle-layers');
        if (toggleBtn) toggleBtn.dataset.active = 'false';
        this.host.onPanelLayoutChanged();
      },
      { signal },
    );

    byId('btn-toggle-inspector')?.addEventListener(
      'click',
      (e) => {
        if (window.innerWidth < 760 && this.host.onOpenDesktopPopover) {
          this.host.onOpenDesktopPopover('tweaks');
          return;
        }
        const panel = byId('inspector-panel');
        if (!panel) return;
        const collapsed = panel.dataset.collapsed === 'true';
        panel.dataset.collapsed = String(!collapsed);
        (e.currentTarget as HTMLElement).dataset.active = String(collapsed);
        this.host.onPanelLayoutChanged();
      },
      { signal },
    );

    byId('btn-raw-dom')?.addEventListener(
      'click',
      (e) => {
        const raw = this.host.onToggleRawDom();
        (e.currentTarget as HTMLElement).textContent = raw ? 'Raw DOM' : 'Semantic';
      },
      { signal },
    );

    const setTool = (next: ToolMode) => {
      this.host.onSetTool(next);
      this.syncToolButtons(next);
    };
    byId('btn-tool-select')?.addEventListener('click', () => setTool('select'), { signal });
    byId('btn-tool-hand')?.addEventListener('click', () => setTool('hand'), { signal });
    byId('btn-tool-comment')?.addEventListener('click', () => setTool('comment'), { signal });

    byId('select-flow-mode')?.addEventListener(
      'change',
      (e) => this.host.onSetFlowMode((e.target as HTMLSelectElement).value as FlowDisplayMode),
      { signal },
    );

    byId('select-pack')?.addEventListener(
      'change',
      (e) => this.host.onSelectPack((e.target as HTMLSelectElement).value),
      { signal },
    );

    byId('btn-surface-mode')?.addEventListener('click', () => this.host.onToggleTheme(), { signal });
    byId('btn-undo')?.addEventListener('click', () => this.host.onUndo(), { signal });
    byId('btn-redo')?.addEventListener('click', () => this.host.onRedo(), { signal });
    byId('btn-zoom-in')?.addEventListener('click', () => this.host.onZoomStep(1.25), { signal });
    byId('btn-zoom-out')?.addEventListener('click', () => this.host.onZoomStep(0.8), { signal });
    byId('btn-zoom-reset')?.addEventListener('click', () => this.host.onZoomReset(), { signal });
    byId('btn-zoom-fit')?.addEventListener('click', () => this.host.onZoomFit(), { signal });

    byId('tab-design')?.addEventListener('click', () => this.host.onSwitchInspectorTab('design'), { signal });
    byId('tab-tweaks')?.addEventListener('click', () => this.host.onSwitchInspectorTab('tweaks'), { signal });
    byId('btn-comment-close')?.addEventListener('click', () => this.host.onCloseCommentPopover(), { signal });
    byId('btn-comment-save')?.addEventListener('click', () => this.host.onSubmitComment(false), { signal });
    byId('btn-comment-send')?.addEventListener('click', () => this.host.onSubmitComment(true), { signal });
    byId('comment-input')?.addEventListener(
      'keydown',
      (e: KeyboardEvent) => {
        if (e.isComposing || e.keyCode === 229) return;
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          this.host.onSubmitComment(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          this.host.onCloseCommentPopover();
        }
      },
      { signal },
    );

    byId('select-export')?.addEventListener(
      'change',
      (e) => {
        const sel = e.target as HTMLSelectElement;
        const fmt = sel.value;
        sel.value = '';
        if (fmt) this.host.onExportFormat(fmt);
      },
      { signal },
    );

    window.addEventListener(
      'keydown',
      (e: KeyboardEvent) => {
        const tag = (e.target as HTMLElement)?.tagName;
        const isEditingInput =
          tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement)?.isContentEditable;

        if (e.key === 'Alt') this.host.onAltKeyChange(true);
        if (e.code === 'Space' && !isEditingInput) this.host.onSpaceKeyChange(true);

        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
          e.preventDefault();
          this.toggleAskPopover();
          return;
        }
        if (e.key === 'Escape') {
          this.toggleAskPopover(false);
          this.host.onHandleEscape();
          return;
        }
        if (isEditingInput) return;

        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
          e.preventDefault();
          if (e.shiftKey) this.host.onRedo();
          else this.host.onUndo();
        } else if ((e.metaKey || e.ctrlKey) && e.key === '0') {
          e.preventDefault();
          this.host.onZoomFit();
        } else if (e.key.toLowerCase() === 'v') {
          setTool('select');
        } else if (e.key.toLowerCase() === 'h') {
          setTool('hand');
        } else if (e.key.toLowerCase() === 'c') {
          setTool('comment');
        } else if (e.key.toLowerCase() === 't') {
          this.host.onInsertDockElement?.('text');
        } else if (e.key.toLowerCase() === 'n') {
          this.host.onInsertDockElement?.('sticky');
        } else if (e.key.toLowerCase() === 'r') {
          this.host.onInsertDockElement?.('rect');
        } else if (e.shiftKey && e.key === '!') {
          this.host.onZoomFit();
        }
      },
      { signal },
    );

    window.addEventListener(
      'keyup',
      (e: KeyboardEvent) => {
        if (e.key === 'Alt') this.host.onAltKeyChange(false);
        if (e.code === 'Space') this.host.onSpaceKeyChange(false);
      },
      { signal },
    );
  }
}
