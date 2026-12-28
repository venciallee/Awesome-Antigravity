/**
 * <ag-miniprogram-frame>
 * Zero-CDN WeChat / Alipay MiniProgram mobile shell with --rpx scaling
 * and mandatory top-right 87x32px Capsule Menu exclusion zone.
 */

export const MINIPROGRAM_PRESETS = {
  'wechat-375': { label: 'MiniProgram 375×812', width: 375, height: 812, safeTop: 47, safeBottom: 34, radius: 44 },
  'wechat-390': { label: 'MiniProgram 390×844', width: 390, height: 844, safeTop: 47, safeBottom: 34, radius: 47 },
  'wechat-393': { label: 'MiniProgram 393×852', width: 393, height: 852, safeTop: 59, safeBottom: 34, radius: 55 },
};

export class AgMiniprogramFrame extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['preset', 'title', 'nav-style', 'show-back', 'data-surface-mode', 'theme', 'time', 'bezel'];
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

  _resolveSurfaceMode() {
    const own = this.getAttribute('data-surface-mode');
    if (own === 'dark' || own === 'light') return own;
    const theme = this.getAttribute('theme');
    if (theme === 'dark' || theme === 'light') return theme;
    if (typeof this.closest === 'function') {
      const ancestor = this.closest('[data-surface-mode]');
      const ancMode = ancestor?.getAttribute?.('data-surface-mode');
      if (ancMode === 'dark' || ancMode === 'light') return ancMode;
    }
    if (typeof this.getRootNode === 'function') {
      const root = this.getRootNode();
      const hostMode = root?.host?.getAttribute?.('data-surface-mode');
      if (hostMode === 'dark' || hostMode === 'light') return hostMode;
    }
    return 'light';
  }

  _syncSurfaceMode() {
    if (!this.getAttribute('data-surface-mode')) {
      const resolved = this._resolveSurfaceMode();
      if (resolved === 'dark' || resolved === 'light') {
        this.setAttribute('data-surface-mode', resolved);
      }
    }
  }

  _getMetrics() {
    const key = this.getAttribute('preset') || 'wechat-375';
    const base = MINIPROGRAM_PRESETS[key] || MINIPROGRAM_PRESETS['wechat-375'];
    const navBarHeight = 44;
    const capsule = {
      width: 87,
      height: 32,
      right: 7,
      top: base.safeTop + Math.round((navBarHeight - 32) / 2),
    };
    return { key, base, navBarHeight, capsule };
  }

  getExclusionRects() {
    const m = this._getMetrics();
    return [
      { id: 'mp-status-bar', kind: 'status-bar', x: 0, y: 0, width: m.base.width, height: m.base.safeTop },
      {
        id: 'mp-capsule',
        kind: 'capsule',
        x: m.base.width - m.capsule.right - m.capsule.width,
        y: m.capsule.top,
        width: m.capsule.width,
        height: m.capsule.height,
      },
      {
        id: 'mp-home-indicator',
        kind: 'home-indicator',
        x: 0,
        y: m.base.height - m.base.safeBottom,
        width: m.base.width,
        height: m.base.safeBottom,
      },
    ];
  }

  _render() {
    if (!this._root) return;
    const m = this._getMetrics();
    const resolvedMode = this._resolveSurfaceMode();
    const dark = resolvedMode === 'dark';
    const title = this.getAttribute('title') || 'MiniProgram';
    const isCustomNav = this.getAttribute('nav-style') === 'custom';
    const showBack = this.getAttribute('show-back') === 'true';
    const time = this.getAttribute('time') || '9:41';
    const showBezel = this.getAttribute('bezel') !== 'false';

    const topTotal = isCustomNav ? m.base.safeTop : m.base.safeTop + m.navBarHeight;
    this.style.setProperty('--ag-safe-top', `${m.base.safeTop}px`);
    this.style.setProperty('--safe-top', `${m.base.safeTop}px`);
    this.style.setProperty('--inset-top', `${m.base.safeTop}px`);
    this.style.setProperty('--ag-nav-total', `${m.base.safeTop + m.navBarHeight}px`);
    this.style.setProperty('--ag-safe-bottom', `${m.base.safeBottom}px`);
    this.style.setProperty('--safe-bottom', `${m.base.safeBottom}px`);
    this.style.setProperty('--inset-bottom', `${m.base.safeBottom}px`);
    this.style.setProperty('--ag-capsule-w', `${m.capsule.width}px`);
    this.style.setProperty('--ag-capsule-h', `${m.capsule.height}px`);
    this.style.setProperty('--ag-capsule-right', `${m.capsule.right}px`);
    this.style.setProperty('--ag-capsule-top', `${m.capsule.top}px`);
    this.style.setProperty('--rpx', `${m.base.width / 750}px`);
    this.style.setProperty('--ag-frame-w', `${m.base.width}px`);
    this.style.setProperty('--ag-frame-h', `${m.base.height}px`);

    const bg = dark ? '#111111' : '#f7f7f7';
    const navBg = dark ? '#191919' : '#ffffff';
    const fg = dark ? '#ffffff' : '#191919';
    const capsuleBg = dark ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.72)';
    const capsuleBorder = dark ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.12)';
    const bezelBorder = showBezel ? (dark ? '8px solid #1e1e20' : '8px solid #141413') : '1px solid rgba(0,0,0,0.15)';

    this._root.innerHTML = `
      <style>
        :host {
          display: inline-block;
          box-sizing: border-box;
          font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", system-ui, sans-serif;
          color: ${fg};
        }
        .shell {
          position: relative;
          width: ${m.base.width}px;
          height: ${m.base.height}px;
          border-radius: ${showBezel ? m.base.radius : 12}px;
          border: ${bezelBorder};
          background: ${bg};
          overflow: hidden;
          box-sizing: content-box;
          container-type: inline-size;
          --rpx: calc(100cqw / 750);
          box-shadow: ${showBezel ? '0 24px 60px rgba(0,0,0,0.22)' : 'none'};
        }
        @media (max-width: ${m.base.width + 16}px) {
          .shell { border: 0; border-radius: 0; box-shadow: none; }
        }
        .viewport {
          position: relative;
          width: 100%;
          height: 100%;
          overflow-y: auto;
          overflow-x: hidden;
          box-sizing: border-box;
          padding-top: ${isCustomNav ? '0px' : `${topTotal}px`};
          padding-bottom: ${m.base.safeBottom}px;
        }
        .status-bar {
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          height: ${m.base.safeTop}px;
          z-index: 40;
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 0 22px;
          pointer-events: none;
          font-size: 14px;
          font-weight: 600;
          font-variant-numeric: tabular-nums;
          background: ${isCustomNav ? 'transparent' : navBg};
        }
        .mp-nav {
          position: absolute;
          top: ${m.base.safeTop}px;
          left: 0;
          right: 0;
          height: ${m.navBarHeight}px;
          z-index: 38;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 0 100px;
          background: ${navBg};
          border-bottom: 0.5px solid ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'};
          box-sizing: border-box;
        }
        .mp-back {
          position: absolute;
          left: 4px;
          width: 44px;
          height: 44px;
          border: 0;
          background: transparent;
          color: ${fg};
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
        }
        .mp-title {
          margin: 0;
          font-size: 17px;
          font-weight: 600;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .mp-capsule {
          position: absolute;
          top: ${m.capsule.top}px;
          right: ${m.capsule.right}px;
          width: ${m.capsule.width}px;
          height: ${m.capsule.height}px;
          z-index: 50;
          border-radius: 9999px;
          background: ${capsuleBg};
          border: 0.5px solid ${capsuleBorder};
          display: flex;
          align-items: center;
          justify-content: space-evenly;
          box-sizing: border-box;
          color: ${fg};
        }
        .capsule-divider {
          width: 0.5px;
          height: 18px;
          background: ${capsuleBorder};
        }
        .home-zone {
          position: absolute;
          left: 0;
          right: 0;
          bottom: 0;
          height: ${m.base.safeBottom}px;
          z-index: 45;
          display: flex;
          align-items: flex-end;
          justify-content: center;
          padding-bottom: 8px;
          pointer-events: none;
        }
        .home-pill {
          width: 134px;
          height: 5px;
          border-radius: 9999px;
          background: ${dark ? 'rgba(255,255,255,0.82)' : 'rgba(0,0,0,0.82)'};
        }
      </style>
      <div class="shell" data-platform="miniprogram" data-surface-mode="${dark ? 'dark' : 'light'}">
        <header class="status-bar" data-ue-chrome="true" data-role="safe-top" aria-hidden="true">
          <span>${time}</span>
          <span>5G · 100%</span>
        </header>
        ${
          !isCustomNav
            ? `<nav class="mp-nav" data-ue-chrome="true" data-role="nav" aria-label="MiniProgram navigation">
                ${
                  showBack
                    ? `<button type="button" class="mp-back" aria-label="Back">
                        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.5 4.5L7 10L12.5 15.5"/></svg>
                      </button>`
                    : ''
                }
                <h1 class="mp-title">${title}</h1>
              </nav>`
            : ''
        }
        <div class="mp-capsule" data-ue-chrome="true" data-role="mp-capsule" aria-label="MiniProgram Capsule Menu">
          <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
            <circle cx="3.5" cy="9" r="1.4"/>
            <circle cx="9" cy="9" r="2.1"/>
            <circle cx="14.5" cy="9" r="1.4"/>
          </svg>
          <span class="capsule-divider" aria-hidden="true"></span>
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <circle cx="9" cy="9" r="6.2"/>
            <circle cx="9" cy="9" r="2.2" fill="currentColor" stroke="none"/>
          </svg>
        </div>
        <div class="viewport" part="viewport">
          <slot></slot>
        </div>
        <div class="home-zone" data-ue-chrome="true" data-role="safe-bottom" aria-hidden="true">
          <div class="home-pill"></div>
        </div>
      </div>
    `;
  }
}

export function registerMiniprogramStarter() {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('ag-miniprogram-frame')) {
    customElements.define('ag-miniprogram-frame', AgMiniprogramFrame);
  }
}

registerMiniprogramStarter();
