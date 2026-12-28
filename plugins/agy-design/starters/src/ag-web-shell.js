/**
 * <ag-web-shell>
 * Zero-CDN responsive Web/Browser viewport container with @container context,
 * 1440 / 1024 / 768 / 375 breakpoint switcher, and 12/8/4-column grid overlay.
 */

export const WEB_PRESETS = {
  desktop: { label: 'Desktop 1440', width: 1440, height: 900, cols: 12, margin: 48, gutter: 24 },
  laptop: { label: 'Laptop 1280', width: 1280, height: 800, cols: 12, margin: 32, gutter: 24 },
  'tablet-landscape': { label: 'Tablet 1024', width: 1024, height: 768, cols: 8, margin: 32, gutter: 20 },
  tablet: { label: 'Tablet 768', width: 768, height: 1024, cols: 8, margin: 24, gutter: 20 },
  mobile: { label: 'Mobile 375', width: 375, height: 812, cols: 4, margin: 16, gutter: 16 },
};

export class AgWebShell extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['preset', 'width', 'height', 'show-toolbar', 'show-grid', 'data-surface-mode', 'theme'];
  }

  constructor() {
    super();
    this._root = this.attachShadow ? this.attachShadow({ mode: 'open' }) : null;
    this._gridOn = false;
  }

  connectedCallback() {
    this._gridOn = this.getAttribute('show-grid') === 'true';
    this._syncSurfaceMode();
    this._render();
  }

  attributeChangedCallback(name) {
    if (name === 'show-grid') this._gridOn = this.getAttribute('show-grid') === 'true';
    this._syncSurfaceMode();
    this._render();
  }

  _syncSurfaceMode() {
    if (!this.getAttribute('data-surface-mode')) {
      const theme = this.getAttribute('theme');
      if (theme === 'dark' || theme === 'light') {
        this.setAttribute('data-surface-mode', theme);
      }
    }
  }

  _getMetrics() {
    const key = this.getAttribute('preset') || 'desktop';
    const base = WEB_PRESETS[key] || WEB_PRESETS.desktop;
    const width = Number(this.getAttribute('width')) || base.width;
    const height = Number(this.getAttribute('height')) || base.height;
    const cols = width >= 1024 ? 12 : width >= 640 ? 8 : 4;
    const margin = width >= 1280 ? 48 : width >= 640 ? 24 : 16;
    const gutter = width >= 1024 ? 24 : width >= 640 ? 20 : 16;
    return { key, width, height, cols, margin, gutter };
  }

  setBreakpoint(presetKey) {
    if (WEB_PRESETS[presetKey]) {
      this.removeAttribute('width');
      this.removeAttribute('height');
      this.setAttribute('preset', presetKey);
      this.dispatchEvent(new CustomEvent('ag-breakpoint-change', { detail: { preset: presetKey }, bubbles: true, composed: true }));
    }
  }

  getExclusionRects() {
    const showToolbar = this.getAttribute('show-toolbar') === 'true';
    if (!showToolbar) return [];
    const m = this._getMetrics();
    return [{ id: 'web-shell-toolbar', kind: 'toolbar', x: 0, y: 0, width: m.width, height: 40 }];
  }

  _render() {
    if (!this._root) return;
    const m = this._getMetrics();
    const dark = (this.getAttribute('data-surface-mode') || this.getAttribute('theme')) === 'dark';
    const showToolbar = this.getAttribute('show-toolbar') === 'true';

    this.style.setProperty('--ag-safe-top', '0px');
    this.style.setProperty('--safe-top', '0px');
    this.style.setProperty('--inset-top', '0px');
    this.style.setProperty('--ag-safe-bottom', '0px');
    this.style.setProperty('--safe-bottom', '0px');
    this.style.setProperty('--inset-bottom', '0px');
    this.style.setProperty('--ag-grid-cols', String(m.cols));
    this.style.setProperty('--ag-grid-margin', `${m.margin}px`);
    this.style.setProperty('--ag-grid-gutter', `${m.gutter}px`);
    this.style.setProperty('--ag-measure-prose', '68ch');
    this.style.setProperty('--ag-frame-w', `${m.width}px`);
    this.style.setProperty('--ag-frame-h', `${m.height}px`);

    const bg = dark ? '#0b0f19' : '#ffffff';
    const fg = dark ? '#f8fafc' : '#0f172a';
    const barBg = dark ? '#111827' : '#f8fafc';
    const border = dark ? '#334155' : '#cbd5e1';

    const gridColsHtml = this._gridOn
      ? `<div class="grid-overlay" data-ue-chrome="true" aria-hidden="true">${Array.from({ length: m.cols })
          .map(() => '<div class="grid-col"></div>')
          .join('')}</div>`
      : '';

    const toolbarHtml = showToolbar
      ? `<div class="bp-bar" data-ue-chrome="true" role="toolbar" aria-label="Responsive breakpoint controls">
          <div class="bp-group">
            ${['desktop', 'tablet-landscape', 'tablet', 'mobile']
              .map((k) => {
                const p = WEB_PRESETS[k];
                const active = m.key === k ? 'aria-pressed="true" class="bp-btn active"' : 'aria-pressed="false" class="bp-btn"';
                return `<button type="button" data-bp="${k}" ${active}>${p.width}px</button>`;
              })
              .join('')}
          </div>
          <div class="bp-meta">
            <span>${m.width}×${m.height} · ${m.cols}-col</span>
            <button type="button" class="bp-btn ${this._gridOn ? 'active' : ''}" data-action="toggle-grid" aria-pressed="${this._gridOn}">Grid</button>
          </div>
        </div>`
      : '';

    this._root.innerHTML = `
      <style>
        :host {
          display: inline-block;
          max-width: 100%;
          box-sizing: border-box;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          color: ${fg};
        }
        .shell {
          width: ${m.width}px;
          max-width: 100%;
          border: 1px solid ${border};
          border-radius: 10px;
          overflow: hidden;
          background: var(--bg-canvas, ${bg});
          box-sizing: border-box;
        }
        .bp-bar {
          min-height: 40px;
          flex-wrap: wrap;
          padding: 0 12px;
          background: ${barBg};
          border-bottom: 1px solid ${border};
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          font-size: 12px;
        }
        .bp-group, .bp-meta {
          display: inline-flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 6px;
        }
        .bp-btn {
          min-width: 28px;
          min-height: 26px;
          padding: 0 8px;
          border-radius: 6px;
          border: 1px solid ${border};
          background: transparent;
          color: ${fg};
          font: 500 12px/1 inherit;
          cursor: pointer;
        }
        .bp-btn.active {
          background: #2563eb;
          border-color: #2563eb;
          color: #ffffff;
        }
        .bp-btn:focus-visible {
          outline: 2px solid #2563eb;
          outline-offset: 2px;
        }
        .viewport {
          position: relative;
          width: 100%;
          min-height: ${m.height}px;
          container-type: inline-size;
          container-name: ag-web-viewport;
          box-sizing: border-box;
          background: var(--bg-canvas, ${bg});
          color: var(--text-primary, ${fg});
        }
        .grid-overlay {
          position: absolute;
          inset: 0;
          padding: 0 ${m.margin}px;
          display: grid;
          grid-template-columns: repeat(${m.cols}, 1fr);
          gap: ${m.gutter}px;
          pointer-events: none;
          z-index: 40;
        }
        .grid-col {
          background: rgba(217, 119, 87, 0.09);
          border-left: 1px dashed rgba(217, 119, 87, 0.28);
          border-right: 1px dashed rgba(217, 119, 87, 0.28);
        }
      </style>
      <div class="shell" data-platform="web" data-surface-mode="${dark ? 'dark' : 'light'}">
        ${toolbarHtml}
        <div class="viewport" part="viewport">
          <slot></slot>
          ${gridColsHtml}
        </div>
      </div>
    `;

    this._root.querySelectorAll('[data-bp]').forEach((btn) => {
      btn.addEventListener('click', () => this.setBreakpoint(btn.getAttribute('data-bp')));
    });
    const gridBtn = this._root.querySelector('[data-action="toggle-grid"]');
    if (gridBtn) {
      gridBtn.addEventListener('click', () => {
        this._gridOn = !this._gridOn;
        this._render();
      });
    }
  }
}

export function registerWebShellStarter() {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('ag-web-shell')) customElements.define('ag-web-shell', AgWebShell);
}

registerWebShellStarter();
