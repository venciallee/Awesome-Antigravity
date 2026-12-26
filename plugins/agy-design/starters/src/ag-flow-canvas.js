/**
 * <ag-flow-canvas> & <ag-flow-cell>
 * Zero-CDN multi-option side-by-side comparison grid for design options & wireframe matrices.
 */

export class AgFlowCell extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['label', 'badge', 'note', 'recommended', 'selected', 'data-surface-mode'];
  }

  constructor() {
    super();
    this._root = this.attachShadow ? this.attachShadow({ mode: 'open' }) : null;
  }

  connectedCallback() {
    this._render();
  }

  attributeChangedCallback() {
    this._render();
  }

  _render() {
    if (!this._root) return;
    const label = this.getAttribute('label') || 'Option';
    const badge = this.getAttribute('badge') || '';
    const note = this.getAttribute('note') || '';
    const recommended = this.hasAttribute('recommended') && this.getAttribute('recommended') !== 'false';
    const selected = this.hasAttribute('selected') && this.getAttribute('selected') !== 'false';
    const dark = this.getAttribute('data-surface-mode') === 'dark';

    const bg = dark ? '#18181b' : '#ffffff';
    const headBg = dark ? '#202024' : '#faf9f5';
    const border = selected ? '#d97757' : recommended ? '#2563eb' : dark ? '#32323a' : '#e2e0d8';
    const fg = dark ? '#f4f4f5' : '#141413';
    const muted = dark ? '#a1a1aa' : '#64625c';

    this._root.innerHTML = `
      <style>
        :host {
          display: flex;
          flex-direction: column;
          min-width: 0;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }
        .cell {
          display: flex;
          flex-direction: column;
          border-radius: 14px;
          border: ${selected || recommended ? '2px' : '1px'} solid ${border};
          background: ${bg};
          overflow: hidden;
          height: 100%;
          box-sizing: border-box;
        }
        .cell-head {
          padding: 10px 14px;
          background: ${headBg};
          border-bottom: 1px solid ${dark ? '#2c2c34' : '#eae8e0'};
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          cursor: pointer;
        }
        .cell-label {
          font-size: 13px;
          font-weight: 600;
          color: ${fg};
        }
        .badges {
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }
        .badge {
          font-size: 11px;
          font-weight: 600;
          padding: 2px 8px;
          border-radius: 9999px;
          background: ${dark ? '#2e2e36' : '#eceae2'};
          color: ${muted};
        }
        .badge.rec {
          background: rgba(217, 119, 87, 0.16);
          color: #b85636;
        }
        .cell-body {
          flex: 1;
          padding: 16px;
          display: flex;
          align-items: flex-start;
          justify-content: center;
          overflow: auto;
        }
        .cell-note {
          padding: 10px 14px;
          border-top: 1px solid ${dark ? '#2c2c34' : '#eae8e0'};
          font-size: 12px;
          line-height: 1.45;
          color: ${muted};
          background: ${headBg};
        }
      </style>
      <article class="cell">
        <header class="cell-head" data-ue-chrome="true">
          <span class="cell-label">${label}</span>
          <span class="badges">
            ${badge ? `<span class="badge">${badge}</span>` : ''}
            ${recommended ? `<span class="badge rec">Recommended</span>` : ''}
          </span>
        </header>
        <div class="cell-body"><slot></slot></div>
        ${note ? `<footer class="cell-note" data-ue-chrome="true">${note}</footer>` : ''}
      </article>
    `;
    const head = this._root.querySelector('.cell-head');
    if (head) {
      head.addEventListener('click', () => {
        this.dispatchEvent(new CustomEvent('ag-option-select', { detail: { label }, bubbles: true, composed: true }));
      });
    }
  }
}

export class AgFlowCanvas extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['columns', 'gap', 'title', 'subtitle', 'data-surface-mode', 'theme'];
  }

  constructor() {
    super();
    this._root = this.attachShadow ? this.attachShadow({ mode: 'open' }) : null;
  }

  connectedCallback() {
    this._render();
  }

  attributeChangedCallback() {
    this._render();
  }

  _render() {
    if (!this._root) return;
    const cols = this.getAttribute('columns') || 'auto';
    const gap = this.getAttribute('gap') || '24px';
    const title = this.getAttribute('title') || '';
    const subtitle = this.getAttribute('subtitle') || '';
    const dark = (this.getAttribute('data-surface-mode') || this.getAttribute('theme')) === 'dark';

    const bg = dark ? '#111113' : '#faf9f5';
    const fg = dark ? '#f4f4f5' : '#141413';
    const muted = dark ? '#a1a1aa' : '#64625c';
    const gridTemplate =
      cols === 'auto'
        ? 'repeat(auto-fit, minmax(320px, 1fr))'
        : `repeat(${Math.max(1, Number(cols) || 2)}, minmax(0, 1fr))`;

    this._root.innerHTML = `
      <style>
        :host {
          display: block;
          box-sizing: border-box;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          color: ${fg};
        }
        .board {
          padding: 24px;
          background: ${bg};
          border-radius: 16px;
          box-sizing: border-box;
        }
        .header {
          margin-bottom: 20px;
        }
        .title {
          margin: 0;
          font-size: 20px;
          font-weight: 700;
          letter-spacing: -0.02em;
        }
        .subtitle {
          margin: 4px 0 0;
          font-size: 13px;
          color: ${muted};
        }
        .grid {
          display: grid;
          grid-template-columns: ${gridTemplate};
          gap: ${gap};
          align-items: stretch;
        }
      </style>
      <section class="board" data-surface-mode="${dark ? 'dark' : 'light'}">
        ${
          title || subtitle
            ? `<header class="header" data-ue-chrome="true">
                ${title ? `<h2 class="title">${title}</h2>` : ''}
                ${subtitle ? `<p class="subtitle">${subtitle}</p>` : ''}
              </header>`
            : ''
        }
        <div class="grid"><slot></slot></div>
      </section>
    `;
  }
}

export function registerFlowCanvasStarter() {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('ag-flow-cell')) customElements.define('ag-flow-cell', AgFlowCell);
  if (!customElements.get('ag-flow-canvas')) customElements.define('ag-flow-canvas', AgFlowCanvas);
}

registerFlowCanvasStarter();
