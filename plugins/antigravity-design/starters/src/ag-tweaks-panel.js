/**
 * <ag-tweaks-panel>
 * Zero-CDN floating parameter control drawer bound to .design/tweaks.json
 * and @layer tweaks CSS custom properties (zero-token instant updates).
 */

export class AgTweaksPanel extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['title', 'open', 'target-selector', 'data-surface-mode', 'theme'];
  }

  constructor() {
    super();
    this._root = this.attachShadow ? this.attachShadow({ mode: 'open' }) : null;
    this._controls = [];
    this._values = {};
    this._defaults = {};
    this._styleEl = null;
  }

  connectedCallback() {
    this._readInlineSchema();
    this._render();
    this._applyCssLayer();
  }

  attributeChangedCallback() {
    this._render();
  }

  get controls() {
    return this._controls;
  }

  set controls(list) {
    this.setControls(list);
  }

  setControls(list) {
    this._controls = Array.isArray(list) ? list.slice() : [];
    this._defaults = {};
    this._values = {};
    for (const c of this._controls) {
      const def = c.value !== undefined ? c.value : c.default;
      this._defaults[c.key] = def;
      this._values[c.key] = def;
    }
    this._render();
    this._applyCssLayer();
  }

  getValues() {
    return { ...this._values };
  }

  reset() {
    this._values = { ...this._defaults };
    this._render();
    this._applyCssLayer();
    this.dispatchEvent(new CustomEvent('ag-tweak-reset', { detail: { values: this.getValues() }, bubbles: true, composed: true }));
    this.dispatchEvent(new CustomEvent('ag-tweak-commit', { detail: { values: this.getValues() }, bubbles: true, composed: true }));
  }

  _readInlineSchema() {
    if (this._controls.length > 0) return;
    const script = this.querySelector ? this.querySelector('script[type="application/json"]') : null;
    if (!script || !script.textContent) return;
    try {
      const parsed = JSON.parse(script.textContent);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.controls) ? parsed.controls : [];
      if (list.length > 0) this.setControls(list);
    } catch (_err) {
      // Ignore malformed inline JSON gracefully
    }
  }

  _applyCssLayer() {
    if (typeof document === 'undefined') return;
    const selector = this.getAttribute('target-selector') || ':root';
    const decls = [];
    for (const c of this._controls) {
      if (!c.cssVar) continue;
      const val = this._values[c.key];
      if (val === undefined || val === null) continue;
      const unit = c.unit || '';
      decls.push(`  ${c.cssVar}: ${val}${unit};`);
    }
    const cssText = `@layer tweaks {\n${selector} {\n${decls.join('\n')}\n}\n}`;
    if (!this._styleEl) {
      this._styleEl = document.getElementById('ag-tweaks-layer');
      if (!this._styleEl) {
        this._styleEl = document.createElement('style');
        this._styleEl.id = 'ag-tweaks-layer';
        document.head.appendChild(this._styleEl);
      }
    }
    this._styleEl.textContent = cssText;
  }

  _updateControl(ctrl, rawVal, commit) {
    let val = rawVal;
    if (ctrl.type === 'range' || ctrl.type === 'number') val = Number(rawVal);
    if (ctrl.type === 'toggle') val = Boolean(rawVal);
    this._values[ctrl.key] = val;
    this._applyCssLayer();

    const readout = this._root && this._root.querySelector(`[data-readout="${ctrl.key}"]`);
    if (readout) readout.textContent = `${val}${ctrl.unit || ''}`;

    const detail = { key: ctrl.key, cssVar: ctrl.cssVar || null, value: val, values: this.getValues() };
    this.dispatchEvent(new CustomEvent('ag-tweak-change', { detail, bubbles: true, composed: true }));
    if (commit) {
      this.dispatchEvent(new CustomEvent('ag-tweak-commit', { detail, bubbles: true, composed: true }));
    }
  }

  _renderControlHtml(c) {
    const val = this._values[c.key] !== undefined ? this._values[c.key] : '';
    const unit = c.unit || '';
    if (c.type === 'color') {
      return `<label class="row">
        <span class="row-top"><span>${c.label || c.key}</span><code data-readout="${c.key}">${val}</code></span>
        <input type="color" data-key="${c.key}" value="${val || '#d97757'}" />
      </label>`;
    }
    if (c.type === 'select') {
      const opts = Array.isArray(c.options) ? c.options : [];
      return `<label class="row">
        <span class="row-top"><span>${c.label || c.key}</span></span>
        <select data-key="${c.key}">
          ${opts.map((o) => {
            const ov = typeof o === 'object' ? o.value : o;
            const ol = typeof o === 'object' ? o.label : o;
            return `<option value="${ov}" ${String(val) === String(ov) ? 'selected' : ''}>${ol}</option>`;
          }).join('')}
        </select>
      </label>`;
    }
    if (c.type === 'toggle') {
      return `<label class="row toggle-row">
        <span>${c.label || c.key}</span>
        <input type="checkbox" data-key="${c.key}" ${val ? 'checked' : ''} />
      </label>`;
    }
    if (c.type === 'text') {
      return `<label class="row">
        <span class="row-top"><span>${c.label || c.key}</span></span>
        <input type="text" data-key="${c.key}" value="${String(val)}" />
      </label>`;
    }
    const min = c.min !== undefined ? c.min : 0;
    const max = c.max !== undefined ? c.max : 100;
    const step = c.step !== undefined ? c.step : 1;
    return `<label class="row">
      <span class="row-top"><span>${c.label || c.key}</span><code data-readout="${c.key}">${val}${unit}</code></span>
      <input type="range" data-key="${c.key}" min="${min}" max="${max}" step="${step}" value="${val}" />
    </label>`;
  }

  _render() {
    if (!this._root) return;
    const title = this.getAttribute('title') || 'Tweaks';
    const isOpen = this.getAttribute('open') !== 'false';
    const dark = (this.getAttribute('data-surface-mode') || this.getAttribute('theme')) === 'dark';

    const bg = dark ? 'rgba(24, 24, 27, 0.94)' : 'rgba(250, 249, 245, 0.96)';
    const border = dark ? '#32323a' : '#dedbd2';
    const fg = dark ? '#f4f4f5' : '#141413';
    const muted = dark ? '#a1a1aa' : '#64625c';

    this._root.innerHTML = `
      <style>
        :host {
          display: inline-block;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          color: ${fg};
        }
        .drawer {
          width: 272px;
          border-radius: 14px;
          border: 1px solid ${border};
          background: ${bg};
          box-shadow: 0 16px 40px rgba(0, 0, 0, 0.16);
          overflow: hidden;
        }
        .head {
          padding: 10px 12px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          border-bottom: ${isOpen ? `1px solid ${border}` : 'none'};
        }
        .head-title {
          font-size: 13px;
          font-weight: 700;
        }
        .head-actions {
          display: inline-flex;
          gap: 6px;
        }
        .mini-btn {
          min-height: 26px;
          padding: 0 8px;
          border-radius: 6px;
          border: 1px solid ${border};
          background: transparent;
          color: ${fg};
          font: 500 11px/1 inherit;
          cursor: pointer;
        }
        .mini-btn:focus-visible { outline: 2px solid #d97757; outline-offset: 2px; }
        .body {
          display: ${isOpen ? 'flex' : 'none'};
          flex-direction: column;
          gap: 12px;
          padding: 12px;
          max-height: 380px;
          overflow-y: auto;
        }
        .row {
          display: flex;
          flex-direction: column;
          gap: 6px;
          font-size: 12px;
        }
        .toggle-row {
          flex-direction: row;
          align-items: center;
          justify-content: space-between;
        }
        .row-top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        code {
          font-family: ui-monospace, Menlo, monospace;
          font-size: 11px;
          color: ${muted};
          font-variant-numeric: tabular-nums;
        }
        input[type="range"] { width: 100%; accent-color: #d97757; }
        input[type="color"] { width: 100%; height: 28px; border: 1px solid ${border}; border-radius: 6px; background: transparent; padding: 2px; }
        input[type="text"], select {
          width: 100%;
          height: 30px;
          padding: 0 8px;
          border-radius: 6px;
          border: 1px solid ${border};
          background: ${dark ? '#111113' : '#ffffff'};
          color: ${fg};
          font: 400 12px/1 inherit;
          box-sizing: border-box;
        }
        .empty {
          font-size: 12px;
          color: ${muted};
          text-align: center;
          padding: 8px 0;
        }
      </style>
      <aside class="drawer" data-ue-chrome="true" aria-label="${title}">
        <header class="head">
          <span class="head-title">${title}</span>
          <span class="head-actions">
            <button type="button" class="mini-btn" data-act="reset">Reset</button>
            <button type="button" class="mini-btn" data-act="toggle">${isOpen ? 'Hide' : 'Show'}</button>
          </span>
        </header>
        <div class="body">
          ${
            this._controls.length > 0
              ? this._controls.map((c) => this._renderControlHtml(c)).join('')
              : '<div class="empty">No tweak controls bound.</div>'
          }
        </div>
      </aside>
    `;

    const resetBtn = this._root.querySelector('[data-act="reset"]');
    const toggleBtn = this._root.querySelector('[data-act="toggle"]');
    if (resetBtn) resetBtn.addEventListener('click', () => this.reset());
    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        this.setAttribute('open', isOpen ? 'false' : 'true');
      });
    }

    for (const ctrl of this._controls) {
      const input = this._root.querySelector(`[data-key="${ctrl.key}"]`);
      if (!input) continue;
      if (ctrl.type === 'toggle') {
        input.addEventListener('change', () => this._updateControl(ctrl, input.checked, true));
      } else if (ctrl.type === 'select') {
        input.addEventListener('change', () => this._updateControl(ctrl, input.value, true));
      } else {
        input.addEventListener('input', () => this._updateControl(ctrl, input.value, false));
        input.addEventListener('change', () => this._updateControl(ctrl, input.value, true));
      }
    }
  }
}

export function registerTweaksPanelStarter() {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('ag-tweaks-panel')) customElements.define('ag-tweaks-panel', AgTweaksPanel);
}

registerTweaksPanelStarter();
