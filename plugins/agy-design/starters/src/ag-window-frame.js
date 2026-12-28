/**
 * <ag-window-frame>
 * Zero-CDN macOS window or browser chrome frame for desktop prototypes.
 */

export const WINDOW_PRESETS = {
  macos: { label: 'macOS Window', chromeHeight: 38 },
  browser: { label: 'Browser Window', chromeHeight: 74 },
};

export class AgWindowFrame extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['variant', 'title', 'url', 'tab-title', 'width', 'height', 'data-surface-mode', 'theme'];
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

  getExclusionRects() {
    const variant = this.getAttribute('variant') === 'browser' ? 'browser' : 'macos';
    const w = Number(this.getAttribute('width')) || 1280;
    const h = WINDOW_PRESETS[variant].chromeHeight;
    return [{ id: 'window-chrome', kind: 'titlebar', x: 0, y: 0, width: w, height: h }];
  }

  _render() {
    if (!this._root) return;
    const variant = this.getAttribute('variant') === 'browser' ? 'browser' : 'macos';
    const title = this.getAttribute('title') || 'Desktop App';
    const tabTitle = this.getAttribute('tab-title') || title;
    const urlText = this.getAttribute('url') || 'app.example.com/workspace';
    const width = Number(this.getAttribute('width')) || 1280;
    const height = Number(this.getAttribute('height')) || 800;
    const dark = (this.getAttribute('data-surface-mode') || this.getAttribute('theme')) === 'dark';

    const chromeH = WINDOW_PRESETS[variant].chromeHeight;
    this.style.setProperty('--ag-safe-top', `${chromeH}px`);
    this.style.setProperty('--safe-top', `${chromeH}px`);
    this.style.setProperty('--inset-top', `${chromeH}px`);
    this.style.setProperty('--ag-safe-bottom', '0px');
    this.style.setProperty('--safe-bottom', '0px');
    this.style.setProperty('--inset-bottom', '0px');

    const bg = dark ? '#141416' : '#ffffff';
    const barBg = dark ? '#1f1f23' : '#f4f4f6';
    const pillBg = dark ? '#2a2a30' : '#ffffff';
    const border = dark ? '#323238' : '#d8d8de';
    const fg = dark ? '#f5f5f7' : '#1d1d1f';
    const muted = dark ? '#a1a1aa' : '#636366';

    const browserToolbarHtml =
      variant === 'browser'
        ? `<div class="browser-bar" data-ue-chrome="true">
            <div class="nav-btns" aria-hidden="true">
              <span class="icon-btn">
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M9 3L5 7L9 11"/></svg>
              </span>
              <span class="icon-btn">
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M5 3L9 7L5 11"/></svg>
              </span>
              <span class="icon-btn">
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M11 7A4 4 0 1 1 9.8 4.2"/><path d="M11 2.8V4.8H9"/></svg>
              </span>
            </div>
            <div class="url-pill" title="${urlText}">
              <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
                <rect x="2.5" y="5.5" width="7" height="5" rx="1"/>
                <path d="M4 5.5V4a2 2 0 0 1 4 0v1.5"/>
              </svg>
              <span>${urlText}</span>
            </div>
            <div class="nav-spacer"></div>
          </div>`
        : '';

    this._root.innerHTML = `
      <style>
        :host {
          display: inline-block;
          max-width: 100%;
          box-sizing: border-box;
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
          color: ${fg};
        }
        .window {
          width: ${width}px;
          max-width: 100%;
          border-radius: 12px;
          border: 1px solid ${border};
          background: ${bg};
          overflow: hidden;
          box-shadow: 0 22px 54px rgba(0,0,0,0.18);
          box-sizing: border-box;
        }
        .titlebar {
          height: 38px;
          padding: 0 14px;
          background: ${barBg};
          border-bottom: ${variant === 'macos' ? `1px solid ${border}` : 'none'};
          display: flex;
          align-items: center;
          gap: 14px;
          box-sizing: border-box;
        }
        .lights {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          flex-shrink: 0;
        }
        .dot {
          width: 12px;
          height: 12px;
          border-radius: 9999px;
          display: inline-block;
        }
        .dot.close { background: #ff5f56; border: 0.5px solid rgba(0,0,0,0.15); }
        .dot.min { background: #ffbd2e; border: 0.5px solid rgba(0,0,0,0.15); }
        .dot.max { background: #27c93f; border: 0.5px solid rgba(0,0,0,0.15); }
        .win-title {
          flex: 1;
          text-align: center;
          margin-right: 52px;
          font-size: 13px;
          font-weight: 600;
          color: ${fg};
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .tab-strip {
          display: flex;
          align-items: flex-end;
          height: 100%;
          flex: 1;
        }
        .tab {
          height: 30px;
          padding: 0 14px;
          border-radius: 8px 8px 0 0;
          background: ${bg};
          border: 1px solid ${border};
          border-bottom: none;
          font-size: 12px;
          font-weight: 500;
          display: inline-flex;
          align-items: center;
          max-width: 220px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .browser-bar {
          height: 36px;
          padding: 0 12px;
          background: ${bg};
          border-bottom: 1px solid ${border};
          display: grid;
          grid-template-columns: auto 1fr auto;
          align-items: center;
          gap: 12px;
          box-sizing: border-box;
        }
        .nav-btns {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          color: ${muted};
        }
        .icon-btn {
          width: 24px;
          height: 24px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
        }
        .url-pill {
          height: 26px;
          max-width: 560px;
          width: 100%;
          justify-self: center;
          padding: 0 12px;
          border-radius: 9999px;
          background: ${pillBg};
          border: 1px solid ${border};
          color: ${muted};
          font-size: 12px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          box-sizing: border-box;
        }
        .nav-spacer { width: 64px; }
        .content {
          position: relative;
          width: 100%;
          min-height: ${height}px;
          overflow: auto;
          container-type: inline-size;
          background: ${bg};
        }
      </style>
      <div class="window" data-platform="web" data-surface-mode="${dark ? 'dark' : 'light'}">
        <header class="titlebar" data-ue-chrome="true">
          <div class="lights" aria-hidden="true">
            <span class="dot close"></span>
            <span class="dot min"></span>
            <span class="dot max"></span>
          </div>
          ${
            variant === 'browser'
              ? `<div class="tab-strip"><div class="tab">${tabTitle}</div></div>`
              : `<div class="win-title">${title}</div>`
          }
        </header>
        ${browserToolbarHtml}
        <div class="content" part="viewport">
          <slot></slot>
        </div>
      </div>
    `;
  }
}

export function registerWindowFrameStarter() {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('ag-window-frame')) customElements.define('ag-window-frame', AgWindowFrame);
}

registerWindowFrameStarter();
