/**
 * <ag-ios-frame>, <ag-ios-navbar>, <ag-ios-tabbar>, <ag-ios-sheet>
 * Zero-CDN Apple HIG (iOS 18-26 / Liquid Glass) device frame & chrome primitives.
 */

export const IOS_PRESETS = {
  'iphone-16': {
    label: 'iPhone 16',
    width: 393,
    height: 852,
    safeTop: 59,
    safeBottom: 34,
    landscapeSide: 59,
    landscapeBottom: 21,
    radius: 55,
    island: { width: 126, height: 37, top: 11 },
  },
  'iphone-16-pro': {
    label: 'iPhone 16 Pro',
    width: 402,
    height: 874,
    safeTop: 62,
    safeBottom: 34,
    landscapeSide: 62,
    landscapeBottom: 21,
    radius: 62,
    island: { width: 126, height: 37, top: 11 },
  },
  'iphone-16-pro-max': {
    label: 'iPhone 16 Pro Max',
    width: 440,
    height: 956,
    safeTop: 62,
    safeBottom: 34,
    landscapeSide: 62,
    landscapeBottom: 21,
    radius: 62,
    island: { width: 126, height: 37, top: 11 },
  },
  'ipad-pro-11': {
    label: 'iPad Pro 11"',
    width: 834,
    height: 1194,
    safeTop: 24,
    safeBottom: 20,
    landscapeSide: 0,
    landscapeBottom: 20,
    radius: 18,
    island: null,
  },
};

export class AgIosFrame extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['preset', 'device', 'data-surface-mode', 'theme', 'appearance', 'time', 'orientation', 'bezel', 'glass'];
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
      const theme = this.getAttribute('appearance') || this.getAttribute('theme');
      if (theme === 'dark' || theme === 'light') {
        this.setAttribute('data-surface-mode', theme);
      }
    }
  }

  _getMetrics() {
    const key = this.getAttribute('preset') || this.getAttribute('device') || 'iphone-16';
    const base = IOS_PRESETS[key] || IOS_PRESETS['iphone-16'];
    const landscape = this.getAttribute('orientation') === 'landscape';
    const width = landscape ? base.height : base.width;
    const height = landscape ? base.width : base.height;
    const safeTop = landscape ? 0 : base.safeTop;
    const safeBottom = landscape ? base.landscapeBottom : base.safeBottom;
    const safeLeft = landscape ? base.landscapeSide : 0;
    const safeRight = landscape ? base.landscapeSide : 0;
    return { key, base, landscape, width, height, safeTop, safeBottom, safeLeft, safeRight };
  }

  getExclusionRects() {
    const m = this._getMetrics();
    const rects = [];
    if (!m.landscape && m.safeTop > 0) {
      rects.push({ id: 'ios-status-bar', kind: 'status-bar', x: 0, y: 0, width: m.width, height: m.safeTop });
    }
    if (m.base.island) {
      if (!m.landscape) {
        const iw = m.base.island.width;
        const ih = m.base.island.height;
        rects.push({
          id: 'ios-dynamic-island',
          kind: 'dynamic-island',
          x: Math.round((m.width - iw) / 2),
          y: m.base.island.top,
          width: iw,
          height: ih,
        });
      } else {
        rects.push({
          id: 'ios-dynamic-island',
          kind: 'dynamic-island',
          x: m.base.island.top,
          y: Math.round((m.height - m.base.island.width) / 2),
          width: m.base.island.height,
          height: m.base.island.width,
        });
      }
    }
    if (m.safeBottom > 0) {
      rects.push({
        id: 'ios-home-indicator',
        kind: 'home-indicator',
        x: 0,
        y: m.height - m.safeBottom,
        width: m.width,
        height: m.safeBottom,
      });
    }
    return rects;
  }

  _isDarkMode() {
    const explicit =
      this.getAttribute('data-surface-mode') ||
      this.getAttribute('appearance') ||
      this.getAttribute('theme');
    if (explicit === 'dark') return true;
    if (explicit === 'light') return false;
    const rootNode = typeof this.getRootNode === 'function' ? this.getRootNode() : null;
    const hostMode = rootNode && rootNode.host && typeof rootNode.host.getAttribute === 'function'
      ? rootNode.host.getAttribute('data-surface-mode')
      : null;
    if (hostMode === 'dark') return true;
    const docMode = typeof document !== 'undefined'
      ? (document.documentElement?.getAttribute('data-surface-mode') || document.documentElement?.getAttribute('data-theme'))
      : null;
    return docMode === 'dark';
  }

  _render() {
    if (!this._root) return;
    const m = this._getMetrics();
    const dark = this._isDarkMode();
    const time = this.getAttribute('time') || '9:41';
    const showBezel = this.getAttribute('bezel') !== 'false';
    const marginX = m.width >= 414 ? 20 : 16;

    this.style.setProperty('--ag-safe-top', `${m.safeTop}px`);
    this.style.setProperty('--safe-top', `${m.safeTop}px`);
    this.style.setProperty('--inset-top', `${m.safeTop}px`);
    this.style.setProperty('--ag-safe-bottom', `${m.safeBottom}px`);
    this.style.setProperty('--safe-bottom', `${m.safeBottom}px`);
    this.style.setProperty('--inset-bottom', `${m.safeBottom}px`);
    this.style.setProperty('--ag-safe-left', `${m.safeLeft}px`);
    this.style.setProperty('--safe-left', `${m.safeLeft}px`);
    this.style.setProperty('--ag-safe-right', `${m.safeRight}px`);
    this.style.setProperty('--safe-right', `${m.safeRight}px`);
    this.style.setProperty('--ag-margin-x', `${marginX}px`);
    this.style.setProperty('--ag-touch-min', '44px');
    this.style.setProperty('--ag-frame-w', `${m.width}px`);
    this.style.setProperty('--ag-frame-h', `${m.height}px`);

    const bg = dark ? '#000000' : '#ffffff';
    const fg = dark ? '#ffffff' : '#000000';
    const radius = showBezel ? m.base.radius : 12;
    const phone = showBezel && m.base.island;
    const max = m.key === 'iphone-16-pro-max';
    const keys = max ? [180, 268, 354, 293] : [160, 221, 300, 262];
    // Like Mobile Use, measure the rail outward from the display in device points.
    // Keep hardware outside the scrollable area and out of the board's hit targets.
    const hardware = phone ? `
      <div class="hardware" data-ue-chrome="true" aria-hidden="true">
        <i class="key" style="top:${keys[0]}px;height:34px"></i>
        <i class="key" style="top:${keys[1]}px"></i>
        <i class="key" style="top:${keys[2]}px"></i>
        <i class="key power" style="top:${keys[3]}px"></i>
        <div class="body"><div class="rail"></div><div class="glass"></div></div>
      </div>` : '';

    const islandHtml =
      m.base.island && !m.landscape
        ? `<div class="island" data-ue-chrome="true" aria-hidden="true" style="width:${m.base.island.width}px;height:${m.base.island.height}px;top:${m.base.island.top}px;"></div>`
        : '';

    const statusBarHtml = !m.landscape
      ? `<header class="status-bar" data-ue-chrome="true" data-role="safe-top" aria-hidden="true" style="height:${m.safeTop}px;">
          <span class="time">${time}</span>
          <span class="status-icons">
            <svg width="17" height="11" viewBox="0 0 17 11" fill="currentColor" aria-hidden="true">
              <rect x="0" y="7" width="3" height="4" rx="0.8"/>
              <rect x="4.5" y="5" width="3" height="6" rx="0.8"/>
              <rect x="9" y="2.5" width="3" height="8.5" rx="0.8"/>
              <rect x="13.5" y="0" width="3" height="11" rx="0.8"/>
            </svg>
            <svg width="15" height="11" viewBox="0 0 15 11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
              <path d="M1 3.6C4.7 0.4 10.3 0.4 14 3.6"/>
              <path d="M3.5 6.4C5.8 4.4 9.2 4.4 11.5 6.4"/>
              <circle cx="7.5" cy="9.4" r="1.2" fill="currentColor" stroke="none"/>
            </svg>
            <svg width="25" height="12" viewBox="0 0 25 12" fill="none" aria-hidden="true">
              <rect x="0.75" y="0.75" width="20.5" height="10.5" rx="3" stroke="currentColor" stroke-opacity="0.45" stroke-width="1.2"/>
              <rect x="2.5" y="2.5" width="17" height="7" rx="1.6" fill="currentColor"/>
              <path d="M22.5 4.2V7.8C23.4 7.5 24 6.8 24 6C24 5.2 23.4 4.5 22.5 4.2Z" fill="currentColor" fill-opacity="0.5"/>
            </svg>
          </span>
        </header>`
      : '';

    this._root.innerHTML = `
      <style>
        :host {
          display: inline-block;
          position: relative;
          vertical-align: top;
          width: ${m.width}px;
          height: ${m.height}px;
          box-sizing: border-box;
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", system-ui, sans-serif;
          -webkit-font-smoothing: antialiased;
          color: ${fg};
        }
        .hardware {
          position: absolute;
          top: 50%;
          left: 50%;
          width: ${m.base.width + 36}px;
          height: ${m.base.height + 36}px;
          transform: translate(-50%, -50%) rotate(${m.landscape ? '90deg' : '0deg'});
          pointer-events: none;
          border-radius: ${radius + 18}px;
          box-shadow: 0 2px 5px #0005, 0 14px 28px -10px #0007;
        }
        .body, .rail, .glass {
          position: absolute;
          inset: var(--depth, 0px);
          border-radius: calc(${radius + 18}px - var(--depth, 0px));
        }
        .body {
          background: linear-gradient(138deg, #edc78e 2%, #fff8e5 9%, #a4a7ad 32%, #70747c 46%, #dfe2e6 55%, #84b6eb 76%, #e4f5ff 91%, #75a9dc);
          box-shadow: 0 0 0 1px #0a0a0c;
        }
        .rail {
          --depth: 1.35px;
          background:
            linear-gradient(135deg, #ffdb994d, transparent 30% 65%, #6aaeff50),
            conic-gradient(#5d5f65, #97999f 15deg, #e6e8eb 25deg, #5d5f65 31deg,
              #35373c 65deg, #97999f 106deg, #5d5f65 147deg, #dfe2e6 155deg,
              #35373c 180deg, #97999f 205deg, #5d5f65 213deg, #35373c 247deg,
              #97999f 286deg, #5d5f65 327deg, #dfe2e6 335deg, #5d5f65 342deg);
          box-shadow: inset 0 0 0 1px #0006, inset 0 0 0 1.6px #fff3;
        }
        .glass {
          --depth: 6.6px;
          background: linear-gradient(128deg, #ffffff14, transparent 17% 86%, #ffffff0f), #020203;
          box-shadow: 0 0 0 1px #000d, inset 0 0 0 .6px #ffffff2b;
        }
        .glass::before {
          content: "";
          position: absolute;
          top: 1.5px;
          left: 50%;
          transform: translateX(-50%);
          width: 55px;
          height: 2.4px;
          border-radius: 99px;
          background: repeating-linear-gradient(90deg, #101114 0 1px, #292a2c 1px 2px);
        }
        .key {
          position: absolute;
          left: -4px;
          height: 63px;
          width: 10px;
          border-radius: 2px;
          background: linear-gradient(#fff8, transparent 7% 93%, #0008), linear-gradient(90deg, #5d5f65, #dfe2e6 10%, #35373c 48%);
          box-shadow: 0 0 0 .7px #090a0c;
        }
        .power { left: auto; right: -4px; height: 101px; transform: scaleX(-1); }
        .shell {
          position: relative;
          width: ${m.width}px;
          height: ${m.height}px;
          border-radius: ${radius}px;
          background: var(--color-bg-canvas, ${bg});
          overflow: hidden;
          box-sizing: border-box;
          container-type: inline-size;
          box-shadow: ${showBezel && !phone ? '0 0 0 8px #141413, 0 24px 60px #0005' : 'none'};
        }
        .viewport {
          position: relative;
          width: 100%;
          height: 100%;
          overflow-y: auto;
          overflow-x: hidden;
          scrollbar-width: none;
          box-sizing: border-box;
          background: var(--color-bg-canvas, var(--bg-primary, ${bg}));
          color: var(--color-text-primary, var(--label-primary, ${fg}));
        }
        .viewport::-webkit-scrollbar { display: none; }
        .status-bar {
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          z-index: 40;
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: ${m.base.island ? '0 31px 0 49px' : '0 22px'};
          pointer-events: none;
          color: var(--ag-status-ink, var(--color-text-primary, ${fg}));
          font-size: ${m.base.island ? 17 : 15}px;
          font-weight: 600;
          letter-spacing: -0.24px;
          font-variant-numeric: tabular-nums;
        }
        .status-icons {
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }
        .island {
          position: absolute;
          left: 50%;
          transform: translateX(-50%);
          z-index: 50;
          background: #000000;
          border-radius: 9999px;
          pointer-events: none;
          box-shadow: inset 0 0 0 1px rgba(255,255,255,0.08);
        }
        .island::after {
          content: "";
          position: absolute;
          top: 12px;
          right: 11px;
          width: 13px;
          height: 13px;
          border-radius: 50%;
          background: radial-gradient(circle at 36% 34%, #2b3560, #10142a 42%, #05060b 72%);
          opacity: .55;
        }
        .home-zone {
          position: absolute;
          left: 0;
          right: 0;
          bottom: 0;
          height: ${m.safeBottom}px;
          z-index: 50;
          display: flex;
          align-items: flex-end;
          justify-content: center;
          padding-bottom: 8px;
          box-sizing: border-box;
          pointer-events: none;
        }
        .home-pill {
          width: 134px;
          height: 5px;
          border-radius: 9999px;
          background: ${dark ? 'rgba(255,255,255,0.88)' : 'rgba(0,0,0,0.85)'};
        }
      </style>
      ${hardware}
      <div class="shell" data-platform="ios" data-preset="${m.key}" data-surface-mode="${dark ? 'dark' : 'light'}">
        ${islandHtml}
        ${statusBarHtml}
        <div class="viewport" part="viewport">
          <slot></slot>
        </div>
        <slot name="overlay"></slot>
        <div class="home-zone" data-ue-chrome="true" data-role="safe-bottom" aria-hidden="true">
          <div class="home-pill"></div>
        </div>
      </div>
    `;
  }
}

export class AgIosNavbar extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['title', 'variant', 'back-label', 'data-surface-mode'];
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
    const title = this.getAttribute('title') || '';
    const large = this.getAttribute('variant') === 'large';
    const backLabel = this.getAttribute('back-label');
    const dark = this.getAttribute('data-surface-mode') === 'dark';
    const fadeColor = dark ? '0,0,0' : '255,255,255';
    const fg = dark ? '#ffffff' : '#000000';
    const accent = dark ? '#0a84ff' : '#007aff';

    this._root.innerHTML = `
      <style>
        :host {
          display: block;
          position: sticky;
          top: 0;
          z-index: 30;
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", system-ui, sans-serif;
        }
        /* Pure gradient scroll-edge fade: avoids double backdrop-filter (IOS-GLASS-01) */
        .nav-wrap {
          padding-top: var(--ag-safe-top, 59px);
          padding-left: var(--ag-margin-x, 16px);
          padding-right: var(--ag-margin-x, 16px);
          padding-bottom: ${large ? '10px' : '6px'};
          background: linear-gradient(
            to bottom,
            rgba(${fadeColor}, 0.94) 0%,
            rgba(${fadeColor}, 0.84) 72%,
            rgba(${fadeColor}, 0.0) 100%
          );
          color: var(--label-primary, ${fg});
        }
        .bar-row {
          min-height: 44px;
          display: grid;
          grid-template-columns: 1fr auto 1fr;
          align-items: center;
          gap: 8px;
        }
        .leading {
          display: flex;
          align-items: center;
          justify-content: flex-start;
        }
        .trailing {
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 8px;
        }
        .back-btn {
          min-width: 44px;
          min-height: 44px;
          padding: 0 10px 0 4px;
          border: 0;
          border-radius: 9999px;
          background: ${dark ? 'rgba(44,44,46,0.72)' : 'rgba(242,242,247,0.82)'};
          color: var(--accent, ${accent});
          font: 500 17px/22px inherit;
          display: inline-flex;
          align-items: center;
          gap: 2px;
          cursor: pointer;
        }
        .inline-title {
          margin: 0;
          font-size: 17px;
          line-height: 22px;
          font-weight: 600;
          letter-spacing: -0.43px;
          text-align: center;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .large-title {
          margin: 4px 0 0;
          font-size: 34px;
          line-height: 41px;
          font-weight: 700;
          letter-spacing: -0.5px;
        }
      </style>
      <nav class="nav-wrap" data-ue-chrome="true" data-layer="chrome" data-role="nav" aria-label="Navigation bar">
        <div class="bar-row">
          <div class="leading">
            ${
              backLabel !== null
                ? `<button type="button" class="back-btn" aria-label="Back">
                    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M12.5 4.5L7 10L12.5 15.5"/>
                    </svg>
                    ${backLabel ? `<span>${backLabel}</span>` : ''}
                  </button>`
                : '<slot name="leading"></slot>'
            }
          </div>
          ${!large ? `<h1 class="inline-title">${title}</h1>` : '<span></span>'}
          <div class="trailing"><slot name="trailing"></slot></div>
        </div>
        ${large ? `<h1 class="large-title">${title}</h1>` : ''}
      </nav>
    `;
    const btn = this._root.querySelector('.back-btn');
    if (btn) {
      btn.addEventListener('click', () => {
        this.dispatchEvent(new CustomEvent('ag-nav-back', { bubbles: true, composed: true }));
      });
    }
  }
}

export class AgIosTabbar extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['variant', 'active', 'search', 'data-surface-mode'];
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
    const classic = this.getAttribute('variant') === 'classic';
    const hasSearch = this.getAttribute('search') === 'true';
    const dark = this.getAttribute('data-surface-mode') === 'dark';

    this._root.innerHTML = `
      <style>
        :host {
          display: block;
          position: sticky;
          bottom: 0;
          left: 0;
          right: 0;
          z-index: 35;
          padding: ${classic ? '0' : '8px 16px calc(var(--ag-safe-bottom, 34px) - 8px)'};
          pointer-events: none;
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
        }
        .dock {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 10px;
          pointer-events: none;
        }
        .capsule {
          pointer-events: auto;
          flex: 1;
          min-height: ${classic ? '49px' : '54px'};
          padding: ${classic ? '4px 8px var(--ag-safe-bottom, 34px)' : '4px 8px'};
          border-radius: ${classic ? '0' : '9999px'};
          display: flex;
          align-items: center;
          justify-content: space-around;
          gap: 4px;
          background: var(--glass-bg, ${dark ? 'rgba(38,38,42,0.72)' : 'rgba(255,255,255,0.72)'});
          border: ${classic ? 'none' : `1px solid var(--glass-border, ${dark ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.65)'})`};
          border-top: ${classic ? `0.5px solid ${dark ? 'rgba(84,84,88,0.6)' : 'rgba(60,60,67,0.25)'}` : ''};
          backdrop-filter: var(--glass-blur, blur(24px) saturate(180%));
          -webkit-backdrop-filter: var(--glass-blur, blur(24px) saturate(180%));
          box-shadow: ${classic ? 'none' : 'var(--glass-shadow, 0 8px 28px rgba(0,0,0,0.12))'};
        }
        .search-island {
          pointer-events: auto;
          width: 54px;
          height: 54px;
          min-width: 44px;
          min-height: 44px;
          border-radius: 9999px;
          border: 1px solid var(--glass-border, ${dark ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.65)'});
          background: var(--glass-bg, ${dark ? 'rgba(38,38,42,0.72)' : 'rgba(255,255,255,0.72)'});
          backdrop-filter: var(--glass-blur, blur(24px) saturate(180%));
          -webkit-backdrop-filter: var(--glass-blur, blur(24px) saturate(180%));
          box-shadow: var(--glass-shadow, 0 8px 28px rgba(0,0,0,0.12));
          color: ${dark ? '#ffffff' : '#000000'};
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
        }
        ::slotted(*) {
          min-width: 44px;
          min-height: 44px;
        }
        @media (prefers-reduced-transparency: reduce) {
          .capsule, .search-island {
            backdrop-filter: none;
            -webkit-backdrop-filter: none;
            background: ${dark ? '#1c1c1e' : '#f2f2f7'};
          }
        }
      </style>
      <div class="dock" data-ue-chrome="true" data-layer="chrome" data-role="tabbar" role="tablist">
        <div class="capsule"><slot></slot></div>
        ${
          hasSearch && !classic
            ? `<button type="button" class="search-island" aria-label="Search">
                <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                  <circle cx="9" cy="9" r="6"/>
                  <path d="M13.5 13.5L17.5 17.5"/>
                </svg>
              </button>`
            : ''
        }
      </div>
    `;
    const searchBtn = this._root.querySelector('.search-island');
    if (searchBtn) {
      searchBtn.addEventListener('click', () => {
        this.dispatchEvent(new CustomEvent('ag-tab-search', { bubbles: true, composed: true }));
      });
    }
  }
}

export class AgIosSheet extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['open', 'detent', 'title', 'data-surface-mode'];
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
    const isOpen = this.hasAttribute('open') && this.getAttribute('open') !== 'false';
    const detent = this.getAttribute('detent') || 'medium';
    const title = this.getAttribute('title') || '';
    const dark = this.getAttribute('data-surface-mode') === 'dark';
    const sheetH = detent === 'large' ? 'calc(100% - var(--ag-safe-top, 59px) - 10px)' : detent === 'medium' ? '52%' : detent;

    this._root.innerHTML = `
      <style>
        :host {
          display: ${isOpen ? 'block' : 'none'};
          position: absolute;
          inset: 0;
          z-index: 45;
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
        }
        .backdrop {
          position: absolute;
          inset: 0;
          background: rgba(0, 0, 0, 0.36);
        }
        .sheet {
          position: absolute;
          left: 0;
          right: 0;
          bottom: 0;
          height: ${sheetH};
          background: ${dark ? '#1c1c1e' : '#ffffff'};
          color: ${dark ? '#ffffff' : '#000000'};
          border-radius: 26px 26px 0 0;
          box-shadow: 0 -10px 40px rgba(0,0,0,0.22);
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }
        .grabber-bar {
          display: flex;
          justify-content: center;
          padding: 6px 0 4px;
        }
        .grabber {
          width: 36px;
          height: 5px;
          border-radius: 9999px;
          background: ${dark ? 'rgba(235,235,245,0.32)' : 'rgba(60,60,67,0.30)'};
        }
        .sheet-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 4px 16px 8px;
          min-height: 44px;
        }
        .sheet-title {
          margin: 0;
          font-size: 17px;
          font-weight: 600;
          letter-spacing: -0.43px;
        }
        .close-btn {
          min-width: 44px;
          min-height: 44px;
          border: 0;
          border-radius: 9999px;
          background: ${dark ? '#2c2c2e' : '#f2f2f7'};
          color: ${dark ? 'rgba(235,235,245,0.75)' : 'rgba(60,60,67,0.75)'};
          font-size: 16px;
          font-weight: 600;
          cursor: pointer;
        }
        .sheet-body {
          flex: 1;
          overflow-y: auto;
          padding: 0 16px calc(var(--ag-safe-bottom, 34px) + 12px);
        }
      </style>
      <div class="backdrop" data-ue-chrome="true"></div>
      <section class="sheet" role="dialog" aria-modal="true" aria-label="${title || 'Sheet'}" data-role="sheet">
        <div class="grabber-bar" data-ue-chrome="true" aria-hidden="true"><div class="grabber"></div></div>
        ${
          title
            ? `<div class="sheet-header" data-ue-chrome="true">
                <h2 class="sheet-title">${title}</h2>
                <button type="button" class="close-btn" aria-label="Close">×</button>
              </div>`
            : ''
        }
        <div class="sheet-body"><slot></slot></div>
      </section>
    `;
    const close = () => {
      this.removeAttribute('open');
      this.dispatchEvent(new CustomEvent('ag-sheet-close', { bubbles: true, composed: true }));
    };
    const bd = this._root.querySelector('.backdrop');
    const cb = this._root.querySelector('.close-btn');
    if (bd) bd.addEventListener('click', close);
    if (cb) cb.addEventListener('click', close);
  }
}

export function registerIosStarters() {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('ag-ios-frame')) customElements.define('ag-ios-frame', AgIosFrame);
  if (!customElements.get('ag-ios-navbar')) customElements.define('ag-ios-navbar', AgIosNavbar);
  if (!customElements.get('ag-ios-tabbar')) customElements.define('ag-ios-tabbar', AgIosTabbar);
  if (!customElements.get('ag-ios-sheet')) customElements.define('ag-ios-sheet', AgIosSheet);
}

registerIosStarters();
