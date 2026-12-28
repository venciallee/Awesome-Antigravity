/**
 * <ag-deck-stage>
 * Zero-CDN canonical 1280x720 (16:9) presentation deck stage.
 * Features letterboxed scaling, ArrowLeft/Right/F/G/S keyboard nav,
 * slide counter, grid overview, speaker notes drawer, and print-to-PDF support.
 */

export const DECK_CANONICAL = { width: 1280, height: 720, aspect: '16/9' };

export class AgDeckStage extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['slide', 'show-hud', 'data-surface-mode', 'theme'];
  }

  constructor() {
    super();
    this._root = this.attachShadow ? this.attachShadow({ mode: 'open' }) : null;
    this._index = 0;
    this._gridOpen = false;
    this._notesOpen = false;
    this._onKeyDown = this._handleKeyDown.bind(this);
    this._resizeObserver = null;
  }

  connectedCallback() {
    const attrIdx = Number(this.getAttribute('slide'));
    if (!Number.isNaN(attrIdx) && attrIdx >= 0) this._index = attrIdx;
    this._render();
    this._syncSlides();
    this._updateScale();
    if (typeof window !== 'undefined') {
      this.addEventListener('keydown', this._onKeyDown);
      if (typeof ResizeObserver !== 'undefined') {
        this._resizeObserver = new ResizeObserver(() => this._updateScale());
        this._resizeObserver.observe(this);
      }
    }
  }

  disconnectedCallback() {
    this.removeEventListener('keydown', this._onKeyDown);
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
  }

  attributeChangedCallback(name, _oldVal, newVal) {
    if (name === 'slide') {
      const idx = Number(newVal);
      if (!Number.isNaN(idx)) this.goTo(idx);
      return;
    }
    this._render();
    this._syncSlides();
    this._updateScale();
  }

  _getSlides() {
    const direct = Array.from(this.children).filter(
      (el) => el.matches && (el.matches('section[data-slide]') || el.matches('[data-slide]') || el.tagName === 'SECTION')
    );
    return direct;
  }

  getSlideCount() {
    return this._getSlides().length;
  }

  getCurrentIndex() {
    return this._index;
  }

  goTo(idx) {
    const slides = this._getSlides();
    if (slides.length === 0) return;
    const clamped = Math.max(0, Math.min(slides.length - 1, idx));
    this._index = clamped;
    this._syncSlides();
    this.dispatchEvent(
      new CustomEvent('ag-slide-change', { detail: { index: clamped, total: slides.length }, bubbles: true, composed: true })
    );
  }

  next() {
    this.goTo(this._index + 1);
  }

  prev() {
    this.goTo(this._index - 1);
  }

  toggleGrid() {
    this._gridOpen = !this._gridOpen;
    this._syncSlides();
  }

  toggleNotes() {
    this._notesOpen = !this._notesOpen;
    this._syncSlides();
  }

  _handleKeyDown(ev) {
    if (ev.target && /INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return;
    if (ev.key === 'ArrowRight' || ev.key === 'PageDown' || ev.key === ' ') {
      ev.preventDefault();
      this.next();
    } else if (ev.key === 'ArrowLeft' || ev.key === 'PageUp') {
      ev.preventDefault();
      this.prev();
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      this.goTo(0);
    } else if (ev.key === 'End') {
      ev.preventDefault();
      this.goTo(this.getSlideCount() - 1);
    } else if (ev.key === 'g' || ev.key === 'G') {
      ev.preventDefault();
      this.toggleGrid();
    } else if (ev.key === 's' || ev.key === 'S') {
      ev.preventDefault();
      this.toggleNotes();
    } else if (ev.key === 'f' || ev.key === 'F') {
      ev.preventDefault();
      if (this.requestFullscreen) {
        this.requestFullscreen().catch(() => {});
      }
    }
  }

  _updateScale() {
    if (!this._root) return;
    const stageWrap = this._root.querySelector('.stage-wrap');
    const scaler = this._root.querySelector('.scaler');
    if (!stageWrap || !scaler) return;
    // Layout dimensions exclude the outer canvas transform and preview zoom.
    const rect = { width: stageWrap.clientWidth, height: stageWrap.clientHeight };
    if (rect.width <= 0 || rect.height <= 0) return;
    const scale = Math.min(rect.width / DECK_CANONICAL.width, rect.height / DECK_CANONICAL.height);
    scaler.style.transform = `scale(${scale})`;
  }

  _syncSlides() {
    if (!this._root) return;
    const slides = this._getSlides();
    if (this._index >= slides.length && slides.length > 0) this._index = slides.length - 1;

    slides.forEach((slide, i) => {
      slide.style.display = this._gridOpen || i === this._index ? '' : 'none';
      slide.setAttribute('aria-hidden', !this._gridOpen && i !== this._index ? 'true' : 'false');
    });

    const counter = this._root.querySelector('.counter');
    if (counter) {
      counter.textContent = slides.length > 0 ? `${this._index + 1} / ${slides.length}` : '0 / 0';
    }
    const bar = this._root.querySelector('.progress-fill');
    if (bar) {
      const pct = slides.length > 0 ? ((this._index + 1) / slides.length) * 100 : 0;
      bar.style.width = `${pct}%`;
    }

    const notesDrawer = this._root.querySelector('.notes-drawer');
    const notesContent = this._root.querySelector('.notes-content');
    if (notesDrawer && notesContent) {
      notesDrawer.hidden = !this._notesOpen;
      const current = slides[this._index];
      const noteEl = current ? current.querySelector('aside[data-notes], [data-notes]') : null;
      notesContent.textContent = noteEl ? noteEl.textContent.trim() : 'No speaker notes for this slide.';
    }

    const gridOverlay = this._root.querySelector('.grid-overlay');
    if (gridOverlay) {
      gridOverlay.hidden = !this._gridOpen;
      if (this._gridOpen) {
        gridOverlay.innerHTML = slides
          .map((s, i) => {
            const heading = s.querySelector('h1, h2, h3');
            const label = heading ? heading.textContent.trim().slice(0, 48) : `Slide ${i + 1}`;
            return `<button type="button" class="grid-card ${i === this._index ? 'active' : ''}" data-goto="${i}">
              <span class="grid-num">${i + 1}</span>
              <span class="grid-title">${label}</span>
            </button>`;
          })
          .join('');
        gridOverlay.querySelectorAll('[data-goto]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this._gridOpen = false;
            this.goTo(Number(btn.getAttribute('data-goto')));
          });
        });
      }
    }
  }

  _render() {
    if (!this._root) return;
    const showHud = this.getAttribute('show-hud') !== 'false';
    const dark = (this.getAttribute('data-surface-mode') || this.getAttribute('theme')) === 'dark';

    if (!this.hasAttribute('tabindex')) this.setAttribute('tabindex', '0');

    this._root.innerHTML = `
      <style>
        :host {
          display: flex;
          flex-direction: column;
          width: 100%;
          min-height: 420px;
          background: ${dark ? '#0d0d0f' : '#18181b'};
          color: #f4f4f5;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          position: relative;
          outline: none;
          box-sizing: border-box;
        }
        :host(:focus-visible) {
          outline: 2px solid #d97757;
          outline-offset: -2px;
        }
        .stage-wrap {
          position: relative;
          flex: 1;
          min-height: 360px;
          display: flex;
          align-items: center;
          justify-content: center;
          overflow: hidden;
          padding: 16px;
          box-sizing: border-box;
        }
        .scaler {
          width: 1280px;
          height: 720px;
          transform-origin: center center;
          background: #ffffff;
          color: #141413;
          box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
          overflow: hidden;
          position: relative;
          flex-shrink: 0;
        }
        ::slotted(*) {
          width: 1280px;
          height: 720px;
          box-sizing: border-box;
          overflow: hidden;
        }
        .hud {
          height: 44px;
          padding: 0 16px;
          background: rgba(20, 20, 19, 0.94);
          border-top: 1px solid rgba(255, 255, 255, 0.10);
          display: ${showHud ? 'flex' : 'none'};
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          font-size: 12px;
        }
        .hud-group {
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }
        .hud-btn {
          min-width: 30px;
          min-height: 28px;
          padding: 0 10px;
          border-radius: 6px;
          border: 1px solid rgba(255, 255, 255, 0.16);
          background: rgba(255, 255, 255, 0.06);
          color: #f4f4f5;
          font: 500 12px/1 inherit;
          cursor: pointer;
        }
        .hud-btn:hover { background: rgba(255, 255, 255, 0.14); }
        .hud-btn:focus-visible { outline: 2px solid #d97757; outline-offset: 2px; }
        .counter {
          font-variant-numeric: tabular-nums;
          min-width: 52px;
          text-align: center;
          color: #d4d4d8;
        }
        .progress-track {
          height: 2px;
          background: rgba(255, 255, 255, 0.12);
          width: 100%;
        }
        .progress-fill {
          height: 100%;
          width: 0;
          background: #d97757;
          transition: width 160ms ease;
        }
        .notes-drawer {
          padding: 12px 18px;
          background: #141413;
          border-top: 1px solid rgba(255, 255, 255, 0.12);
          font-size: 13px;
          line-height: 1.5;
          color: #e4e4e7;
        }
        .notes-label {
          font-size: 11px;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.06em;
          color: #d97757;
          margin-bottom: 4px;
        }
        .grid-overlay {
          position: absolute;
          inset: 0;
          bottom: 46px;
          z-index: 30;
          background: rgba(14, 14, 16, 0.94);
          padding: 24px;
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
          gap: 14px;
          align-content: start;
          overflow-y: auto;
        }
        .grid-overlay[hidden] { display: none; }
        .grid-card {
          aspect-ratio: 16 / 9;
          padding: 14px;
          border-radius: 10px;
          border: 1px solid rgba(255, 255, 255, 0.16);
          background: #1f1f23;
          color: #f4f4f5;
          text-align: left;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          cursor: pointer;
        }
        .grid-card.active { border-color: #d97757; box-shadow: 0 0 0 1px #d97757; }
        .grid-num { font-size: 11px; color: #d97757; font-weight: 700; }
        .grid-title { font-size: 13px; font-weight: 600; line-height: 1.3; }
        @media print {
          @page { size: 1280px 720px; margin: 0; }
          :host { display: block; background: #ffffff; }
          .hud, .progress-track, .notes-drawer, .grid-overlay { display: none !important; }
          .stage-wrap { display: block; padding: 0; overflow: visible; }
          .scaler { transform: none !important; width: 1280px; height: auto; box-shadow: none; overflow: visible; }
          ::slotted(*) { display: block !important; page-break-after: always; break-after: page; }
        }
      </style>
      <div class="stage-wrap">
        <div class="scaler">
          <slot></slot>
        </div>
        <div class="grid-overlay" data-ue-chrome="true" hidden></div>
      </div>
      <div class="notes-drawer" data-ue-chrome="true" hidden>
        <div class="notes-label">Speaker Notes (S)</div>
        <div class="notes-content"></div>
      </div>
      <div class="progress-track" data-ue-chrome="true"><div class="progress-fill"></div></div>
      <footer class="hud" data-ue-chrome="true" role="toolbar" aria-label="Slide deck controls">
        <div class="hud-group">
          <button type="button" class="hud-btn" data-act="prev" aria-label="Previous slide">← Prev</button>
          <span class="counter">0 / 0</span>
          <button type="button" class="hud-btn" data-act="next" aria-label="Next slide">Next →</button>
        </div>
        <div class="hud-group">
          <button type="button" class="hud-btn" data-act="grid" title="Grid overview (G)">Grid (G)</button>
          <button type="button" class="hud-btn" data-act="notes" title="Speaker notes (S)">Notes (S)</button>
          <button type="button" class="hud-btn" data-act="fs" title="Fullscreen (F)">Full (F)</button>
        </div>
      </footer>
    `;

    const bind = (act, fn) => {
      const el = this._root.querySelector(`[data-act="${act}"]`);
      if (el) el.addEventListener('click', fn);
    };
    bind('prev', () => this.prev());
    bind('next', () => this.next());
    bind('grid', () => this.toggleGrid());
    bind('notes', () => this.toggleNotes());
    bind('fs', () => {
      if (this.requestFullscreen) this.requestFullscreen().catch(() => {});
    });

    const slot = this._root.querySelector('slot');
    if (slot) slot.addEventListener('slotchange', () => this._syncSlides());
  }
}

export function registerDeckStageStarter() {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('ag-deck-stage')) customElements.define('ag-deck-stage', AgDeckStage);
}

registerDeckStageStarter();
