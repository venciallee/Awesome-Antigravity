/**
 * <ag-android-frame>
 * Zero-CDN Material Design 3 / M3 Expressive edge-to-edge Android frame.
 * Supports Compact (412x915), Compact Floor (360x800), Medium (700x840), Expanded (840x1180).
 */

export const ANDROID_PRESETS = {
  compact: {
    label: 'Compact Phone (412×915dp)',
    sizeClass: 'compact',
    width: 412,
    height: 915,
    insetTop: 36,
    radius: 36,
    punchHole: { diameter: 14, top: 11 },
  },
  'compact-floor': {
    label: 'Compact Floor (360×800dp)',
    sizeClass: 'compact',
    width: 360,
    height: 800,
    insetTop: 32,
    radius: 32,
    punchHole: { diameter: 14, top: 10 },
  },
  medium: {
    label: 'Medium Foldable (700×840dp)',
    sizeClass: 'medium',
    width: 700,
    height: 840,
    insetTop: 28,
    radius: 24,
    punchHole: null,
  },
  expanded: {
    label: 'Expanded Tablet (840×1180dp)',
    sizeClass: 'expanded',
    width: 840,
    height: 1180,
    insetTop: 28,
    radius: 20,
    punchHole: null,
  },
};

export class AgAndroidFrame extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['preset', 'nav-mode', 'data-surface-mode', 'theme', 'time', 'predictive-back', 'bezel'];
  }

  constructor() {
    super();
    this._root = this.attachShadow ? this.attachShadow({ mode: 'open' }) : null;
  }

  connectedCallback() {
    this._syncSurfaceMode();
    this._render();
  }

  attributeChangedCallback() {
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
    const key = this.getAttribute('preset') || 'compact';
    const base = ANDROID_PRESETS[key] || ANDROID_PRESETS.compact;
    const navMode = this.getAttribute('nav-mode') === 'three-button' ? 'three-button' : 'gesture';
    const insetBottom = navMode === 'three-button' ? 48 : 24;
    const marginX = base.width >= 600 ? 24 : 16;
    return { key, base, navMode, insetTop: base.insetTop, insetBottom, marginX };
  }

  getExclusionRects() {
    const m = this._getMetrics();
    const rects = [
      { id: 'android-status-bar', kind: 'status-bar', x: 0, y: 0, width: m.base.width, height: m.insetTop },
      {
        id: 'android-nav-bar',
        kind: m.navMode === 'three-button' ? 'three-button-nav' : 'gesture-nav',
        x: 0,
        y: m.base.height - m.insetBottom,
        width: m.base.width,
        height: m.insetBottom,
      },
      { id: 'android-predictive-back-left', kind: 'system-gesture-edge', x: 0, y: m.insetTop, width: 16, height: m.base.height - m.insetTop - m.insetBottom },
      { id: 'android-predictive-back-right', kind: 'system-gesture-edge', x: m.base.width - 16, y: m.insetTop, width: 16, height: m.base.height - m.insetTop - m.insetBottom },
    ];
    if (m.base.punchHole) {
      const d = m.base.punchHole.diameter;
      rects.push({
        id: 'android-camera-cutout',
        kind: 'display-cutout',
        x: Math.round((m.base.width - d) / 2),
        y: m.base.punchHole.top,
        width: d,
        height: d,
      });
    }
    return rects;
  }

  _isDarkMode() {
    const explicit = this.getAttribute('data-surface-mode') || this.getAttribute('theme');
    if (explicit === 'dark') return true;
    if (explicit === 'light') return false;
    const rootNode = typeof this.getRootNode === 'function' ? this.getRootNode() : null;
    const hostMode = rootNode && rootNode.host && typeof rootNode.host.getAttribute === 'function'
      ? rootNode.host.getAttribute('data-surface-mode')
      : null;
    return hostMode === 'dark';
  }

  _render() {
    if (!this._root) return;
    const m = this._getMetrics();
    const dark = this._isDarkMode();
    const time = this.getAttribute('time') || '9:30';
    const showPredictive = this.getAttribute('predictive-back') === 'true';
    const showBezel = this.getAttribute('bezel') !== 'false';

    this.style.setProperty('--ag-safe-top', `${m.insetTop}px`);
    this.style.setProperty('--safe-top', `${m.insetTop}px`);
    this.style.setProperty('--inset-top', `${m.insetTop}px`);
    this.style.setProperty('--ag-safe-bottom', `${m.insetBottom}px`);
    this.style.setProperty('--safe-bottom', `${m.insetBottom}px`);
    this.style.setProperty('--inset-bottom', `${m.insetBottom}px`);
    this.style.setProperty('--ag-edge-gesture', '16px');
    this.style.setProperty('--ag-margin-x', `${m.marginX}px`);
    this.style.setProperty('--ag-touch-min', '48px');
    this.style.setProperty('--ag-frame-w', `${m.base.width}px`);
    this.style.setProperty('--ag-frame-h', `${m.base.height}px`);

    const surface = dark ? '#141218' : '#fef7ff';
    const onSurface = dark ? '#e6e0e9' : '#1d1b20';
    const bezelBorder = showBezel ? (dark ? '8px solid #222126' : '8px solid #1d1b20') : '1px solid rgba(29,27,32,0.18)';

    const punchHoleHtml = m.base.punchHole
      ? `<div class="punch-hole" data-ue-chrome="true" aria-hidden="true" style="width:${m.base.punchHole.diameter}px;height:${m.base.punchHole.diameter}px;top:${m.base.punchHole.top}px;"></div>`
      : '';

    const navBarHtml =
      m.navMode === 'three-button'
        ? `<div class="three-btn-bar" data-ue-chrome="true" data-role="safe-bottom" aria-hidden="true">
            <span class="sys-btn" title="Back">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M11.5 2.5L4 8L11.5 13.5V2.5Z"/></svg>
            </span>
            <span class="sys-btn" title="Home">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><circle cx="8" cy="8" r="5.5"/></svg>
            </span>
            <span class="sys-btn" title="Overview">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><rect x="3" y="3" width="10" height="10" rx="2"/></svg>
            </span>
          </div>`
        : `<div class="gesture-bar" data-ue-chrome="true" data-role="safe-bottom" aria-hidden="true">
            <div class="gesture-pill"></div>
          </div>`;

    const predictiveHtml = showPredictive
      ? `<div class="edge-guide left" data-ue-chrome="true" aria-hidden="true"></div>
         <div class="edge-guide right" data-ue-chrome="true" aria-hidden="true"></div>`
      : '';

    this._root.innerHTML = `
      <style>
        :host {
          display: inline-block;
          box-sizing: border-box;
          font-family: Roboto, "Noto Sans", system-ui, -apple-system, sans-serif;
          color: ${onSurface};
        }
        .shell {
          position: relative;
          width: ${m.base.width}px;
          height: ${m.base.height}px;
          border-radius: ${showBezel ? m.base.radius : 12}px;
          border: ${bezelBorder};
          background: var(--color-bg-canvas, var(--md-surface, ${surface}));
          overflow: hidden;
          box-sizing: border-box;
          container-type: inline-size;
          box-shadow: ${showBezel ? '0 24px 60px rgba(0,0,0,0.34), 0 0 0 0.5px rgba(255,255,255,0.12)' : 'none'};
        }
        .viewport {
          position: relative;
          width: 100%;
          height: 100%;
          overflow-y: auto;
          overflow-x: hidden;
          box-sizing: border-box;
          background: var(--color-bg-canvas, var(--md-surface, ${surface}));
          color: var(--color-text-primary, var(--md-on-surface, ${onSurface}));
        }
        .status-bar {
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          height: ${m.insetTop}px;
          z-index: 40;
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 0 20px;
          pointer-events: none;
          color: var(--ag-status-ink, var(--color-text-primary, ${onSurface}));
          font-size: 13px;
          font-weight: 500;
          font-variant-numeric: tabular-nums;
        }
        :host-context([data-surface-mode="dark"]) .status-bar {
          color: var(--ag-status-ink, var(--color-text-primary, #e6e0e9));
        }
        .status-icons {
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }
        .punch-hole {
          position: absolute;
          left: 50%;
          transform: translateX(-50%);
          z-index: 50;
          border-radius: 9999px;
          background: #050507;
          pointer-events: none;
        }
        .gesture-bar {
          position: absolute;
          left: 0;
          right: 0;
          bottom: 0;
          height: 24px;
          z-index: 45;
          display: flex;
          align-items: center;
          justify-content: center;
          pointer-events: none;
        }
        .gesture-pill {
          width: 108px;
          height: 4px;
          border-radius: 9999px;
          background: ${dark ? 'rgba(230,224,233,0.75)' : 'rgba(29,27,32,0.72)'};
        }
        .three-btn-bar {
          position: absolute;
          left: 0;
          right: 0;
          bottom: 0;
          height: 48px;
          z-index: 45;
          display: flex;
          align-items: center;
          justify-content: space-around;
          padding: 0 36px;
          background: ${dark ? 'rgba(20,18,24,0.82)' : 'rgba(254,247,255,0.85)'};
          color: ${onSurface};
          pointer-events: none;
        }
        .sys-btn {
          width: 48px;
          height: 48px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          opacity: 0.78;
        }
        .edge-guide {
          position: absolute;
          top: ${m.insetTop}px;
          bottom: ${m.insetBottom}px;
          width: 16px;
          z-index: 42;
          pointer-events: none;
          background: repeating-linear-gradient(
            -45deg,
            rgba(103, 80, 164, 0.16),
            rgba(103, 80, 164, 0.16) 4px,
            transparent 4px,
            transparent 8px
          );
        }
        .edge-guide.left { left: 0; border-right: 1px dashed rgba(103, 80, 164, 0.45); }
        .edge-guide.right { right: 0; border-left: 1px dashed rgba(103, 80, 164, 0.45); }
      </style>
      <div class="shell" data-platform="android" data-window-size-class="${m.base.sizeClass}" data-surface-mode="${dark ? 'dark' : 'light'}">
        ${punchHoleHtml}
        <header class="status-bar" data-ue-chrome="true" data-role="safe-top" aria-hidden="true">
          <span>${time}</span>
          <span class="status-icons">
            <svg width="14" height="11" viewBox="0 0 14 11" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M1 3.4C4.4 0.5 9.6 0.5 13 3.4"/><path d="M3.4 6.2C5.5 4.4 8.5 4.4 10.6 6.2"/><circle cx="7" cy="9.2" r="1.2" fill="currentColor" stroke="none"/></svg>
            <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><path d="M1 11L11 1V11H1Z"/></svg>
            <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor"><rect x="3" y="0.5" width="4" height="1.5" rx="0.5"/><rect x="1.5" y="2" width="7" height="11" rx="1.2"/></svg>
          </span>
        </header>
        <div class="viewport" part="viewport">
          <slot></slot>
        </div>
        ${predictiveHtml}
        ${navBarHtml}
      </div>
    `;
  }
}

export function registerAndroidStarter() {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('ag-android-frame')) customElements.define('ag-android-frame', AgAndroidFrame);
}

registerAndroidStarter();
