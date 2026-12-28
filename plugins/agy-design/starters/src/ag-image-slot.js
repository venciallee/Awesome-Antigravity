/**
 * <ag-image-slot>
 * Zero-CDN aspect-ratio media frame with focal-point crop, offline SVG placeholder,
 * and WCAG alt-text guard.
 */

export class AgImageSlot extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['src', 'alt', 'ratio', 'focal', 'fit', 'radius', 'caption', 'label', 'decorative', 'data-surface-mode'];
  }

  constructor() {
    super();
    this._root = this.attachShadow ? this.attachShadow({ mode: 'open' }) : null;
    this._failed = false;
  }

  connectedCallback() {
    this._render();
  }

  attributeChangedCallback(name) {
    if (name === 'src') this._failed = false;
    this._render();
  }

  checkAltGuard() {
    const decorative = this.getAttribute('decorative') === 'true';
    const alt = (this.getAttribute('alt') || '').trim();
    if (decorative) return { valid: true };
    if (!alt) return { valid: false, reason: 'Missing alt text on non-decorative <ag-image-slot>.' };
    if (/^(image|photo|img|picture|\d+)$/i.test(alt)) {
      return { valid: false, reason: `Non-descriptive alt text "${alt}".` };
    }
    return { valid: true };
  }

  _render() {
    if (!this._root) return;
    const src = (this.getAttribute('src') || '').trim();
    const alt = (this.getAttribute('alt') || '').trim();
    const ratio = this.getAttribute('ratio') || '16 / 9';
    const focal = this.getAttribute('focal') || '50% 50%';
    const fit = this.getAttribute('fit') === 'contain' ? 'contain' : 'cover';
    const radius = this.getAttribute('radius') || '12px';
    const caption = this.getAttribute('caption') || '';
    const label = this.getAttribute('label') || alt || 'Media Slot';
    const dark = this.getAttribute('data-surface-mode') === 'dark';
    const guard = this.checkAltGuard();

    const bg = dark ? '#1f1f24' : '#f1efe8';
    const stroke = dark ? '#3f3f46' : '#c7c3b8';
    const fg = dark ? '#d4d4d8' : '#57554e';

    const showImg = Boolean(src) && !this._failed;
    const mediaHtml = showImg
      ? `<img class="media" src="${src}" alt="${alt}" style="object-fit:${fit};object-position:${focal};" />`
      : `<div class="placeholder" role="img" aria-label="${alt || label}">
          <svg class="ph-grid" viewBox="0 0 160 90" preserveAspectRatio="none" aria-hidden="true">
            <line x1="0" y1="0" x2="160" y2="90" stroke="${stroke}" stroke-width="0.8" stroke-dasharray="3 3"/>
            <line x1="160" y1="0" x2="0" y2="90" stroke="${stroke}" stroke-width="0.8" stroke-dasharray="3 3"/>
          </svg>
          <div class="ph-badge">
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
              <rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/>
              <circle cx="7" cy="8" r="1.4" fill="currentColor" stroke="none"/>
              <path d="M3 14.5L7.5 10L11 13.5L13.5 11L17 14.5" stroke-linejoin="round"/>
            </svg>
            <span class="ph-label">${label}</span>
            <span class="ph-ratio">${ratio}</span>
          </div>
        </div>`;

    const guardHtml = !guard.valid
      ? `<span class="alt-warn" data-ue-chrome="true" title="${guard.reason}">Missing alt</span>`
      : '';

    this._root.innerHTML = `
      <style>
        :host {
          display: block;
          width: 100%;
          box-sizing: border-box;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }
        figure {
          margin: 0;
          width: 100%;
        }
        .frame {
          position: relative;
          width: 100%;
          aspect-ratio: ${ratio};
          border-radius: ${radius};
          overflow: hidden;
          background: ${bg};
          border: 1px solid ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(20,20,19,0.08)'};
        }
        .media {
          display: block;
          width: 100%;
          height: 100%;
        }
        .placeholder {
          position: relative;
          width: 100%;
          height: 100%;
          display: flex;
          align-items: center;
          justify-content: center;
          color: ${fg};
        }
        .ph-grid {
          position: absolute;
          inset: 0;
          width: 100%;
          height: 100%;
          opacity: 0.55;
        }
        .ph-badge {
          position: relative;
          z-index: 2;
          display: inline-flex;
          flex-direction: column;
          align-items: center;
          gap: 4px;
          padding: 10px 14px;
          border-radius: 10px;
          background: ${dark ? 'rgba(24,24,27,0.85)' : 'rgba(250,249,245,0.88)'};
          border: 1px solid ${stroke};
          text-align: center;
        }
        .ph-label { font-size: 12px; font-weight: 600; }
        .ph-ratio { font-size: 11px; opacity: 0.72; font-variant-numeric: tabular-nums; }
        .alt-warn {
          position: absolute;
          top: 8px;
          right: 8px;
          z-index: 5;
          padding: 2px 7px;
          border-radius: 9999px;
          background: #b91c1c;
          color: #ffffff;
          font-size: 10px;
          font-weight: 600;
        }
        figcaption {
          margin-top: 6px;
          font-size: 12px;
          line-height: 1.4;
          color: ${fg};
        }
      </style>
      <figure>
        <div class="frame">
          ${mediaHtml}
          ${guardHtml}
        </div>
        ${caption ? `<figcaption>${caption}</figcaption>` : ''}
      </figure>
    `;

    const img = this._root.querySelector('img.media');
    if (img) {
      img.addEventListener('error', () => {
        this._failed = true;
        this._render();
      });
    }
  }
}

export function registerImageSlotStarter() {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('ag-image-slot')) customElements.define('ag-image-slot', AgImageSlot);
}

registerImageSlotStarter();
