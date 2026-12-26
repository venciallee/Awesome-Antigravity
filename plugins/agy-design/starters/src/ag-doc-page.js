/**
 * <ag-doc-page>
 * Zero-CDN print-ready document page container (A4, Letter, One-Pager, Flier).
 */

export const DOC_PRESETS = {
  a4: { label: 'A4 (210×297mm)', width: 794, height: 1123, cssSize: 'A4' },
  letter: { label: 'US Letter (8.5×11in)', width: 816, height: 1056, cssSize: 'letter' },
  'one-pager': { label: 'One-Pager (880px)', width: 880, height: 1140, cssSize: 'letter' },
  flier: { label: 'Flier (A5 / 600×900)', width: 600, height: 900, cssSize: 'A5' },
};

const DOC_MARGINS = {
  narrow: 36,
  normal: 56,
  wide: 72,
};

export class AgDocPage extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['size', 'orientation', 'margin', 'header', 'footer', 'page-number', 'data-surface-mode', 'theme'];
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
    const sizeKey = this.getAttribute('size') || 'a4';
    const preset = DOC_PRESETS[sizeKey] || DOC_PRESETS.a4;
    const landscape = this.getAttribute('orientation') === 'landscape';
    const width = landscape ? preset.height : preset.width;
    const height = landscape ? preset.width : preset.height;
    const pad = DOC_MARGINS[this.getAttribute('margin') || 'normal'] ?? DOC_MARGINS.normal;
    const headerText = this.getAttribute('header') || '';
    const footerText = this.getAttribute('footer') || '';
    const pageNum = this.getAttribute('page-number') || '';
    const dark = (this.getAttribute('data-surface-mode') || this.getAttribute('theme')) === 'dark';

    const bg = dark ? '#18181b' : '#ffffff';
    const fg = dark ? '#f4f4f5' : '#141413';
    const muted = dark ? '#a1a1aa' : '#6b6963';
    const rule = dark ? '#2e2e36' : '#e5e3dc';

    this._root.innerHTML = `
      <style>
        :host {
          display: inline-block;
          box-sizing: border-box;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          color: ${fg};
        }
        .page {
          width: ${width}px;
          min-height: ${height}px;
          background: ${bg};
          border: 1px solid ${rule};
          box-shadow: 0 12px 36px rgba(0, 0, 0, 0.10);
          display: flex;
          flex-direction: column;
          box-sizing: border-box;
          padding: ${pad}px;
          position: relative;
        }
        .running-head {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding-bottom: 12px;
          margin-bottom: 20px;
          border-bottom: 1px solid ${rule};
          font-size: 11px;
          letter-spacing: 0.04em;
          text-transform: uppercase;
          color: ${muted};
        }
        .body {
          flex: 1;
          min-height: 0;
          line-height: 1.55;
        }
        .running-foot {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding-top: 12px;
          margin-top: 24px;
          border-top: 1px solid ${rule};
          font-size: 11px;
          color: ${muted};
          font-variant-numeric: tabular-nums;
        }
        @media print {
          @page { size: ${preset.cssSize} ${landscape ? 'landscape' : 'portrait'}; margin: 0; }
          .page {
            border: none;
            box-shadow: none;
            page-break-after: always;
            break-after: page;
          }
        }
      </style>
      <article class="page" data-doc-size="${sizeKey}" data-surface-mode="${dark ? 'dark' : 'light'}">
        ${headerText ? `<header class="running-head" data-ue-chrome="true"><span>${headerText}</span></header>` : ''}
        <div class="body"><slot></slot></div>
        ${
          footerText || pageNum
            ? `<footer class="running-foot" data-ue-chrome="true">
                <span>${footerText}</span>
                <span>${pageNum}</span>
              </footer>`
            : ''
        }
      </article>
    `;
  }
}

export function registerDocPageStarter() {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('ag-doc-page')) customElements.define('ag-doc-page', AgDocPage);
}

registerDocPageStarter();
