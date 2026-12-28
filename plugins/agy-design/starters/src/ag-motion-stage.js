/**
 * <ag-motion-stage> & <ag-sprite start end>
 * Zero-CDN deterministic motion timeline with WWDC23 analytical spring physics,
 * play/pause scrubber, and exact frame seeking for video/headless capture.
 */

export const MOTION_SPRING_PRESETS = {
  // WWDC23 SwiftUI Spring presets: response (duration) & dampingFraction (bounce)
  'spring-smooth': { damping: 1.0, omega: 12.5 },
  'spring-snappy': { damping: 0.85, omega: 15.7 },
  'spring-bouncy': { damping: 0.68, omega: 15.7 },
};

export function evaluateMotionEasing(name, progress) {
  const t = Math.max(0, Math.min(1, progress));
  if (t === 0 || t === 1) return t;
  if (name === 'linear') return t;
  if (name === 'ease-out-expo') return 1 - Math.pow(2, -10 * t);
  if (name === 'ease-in-out') return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  const spring = MOTION_SPRING_PRESETS[name] || MOTION_SPRING_PRESETS['spring-smooth'];
  const zeta = spring.damping;
  const w = spring.omega;
  // Analytical damped harmonic oscillator response at normalized time t
  if (zeta >= 1) {
    return 1 - (1 + w * t) * Math.exp(-w * t);
  }
  const wd = w * Math.sqrt(1 - zeta * zeta);
  const env = Math.exp(-zeta * w * t);
  return 1 - env * (Math.cos(wd * t) + (zeta * w / wd) * Math.sin(wd * t));
}

export class AgSprite extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return [
      'start', 'end', 'easing',
      'from-x', 'to-x', 'from-y', 'to-y',
      'from-scale', 'to-scale', 'from-rotate', 'to-rotate',
      'from-opacity', 'to-opacity',
    ];
  }

  connectedCallback() {
    this.style.display = this.style.display || 'inline-block';
    this.style.willChange = 'transform, opacity';
  }

  applyTime(timeMs) {
    const start = Number(this.getAttribute('start')) || 0;
    const endAttr = this.getAttribute('end');
    const end = endAttr !== null ? Number(endAttr) : start + 600;
    const easing = this.getAttribute('easing') || 'spring-smooth';

    let raw = 0;
    if (end <= start) {
      raw = timeMs >= start ? 1 : 0;
    } else if (timeMs <= start) {
      raw = 0;
    } else if (timeMs >= end) {
      raw = 1;
    } else {
      raw = (timeMs - start) / (end - start);
    }

    const p = evaluateMotionEasing(easing, raw);
    const lerp = (fromAttr, toAttr, fallback) => {
      const a = this.hasAttribute(fromAttr) ? Number(this.getAttribute(fromAttr)) : fallback;
      const b = this.hasAttribute(toAttr) ? Number(this.getAttribute(toAttr)) : a;
      return a + (b - a) * p;
    };

    const x = lerp('from-x', 'to-x', 0);
    const y = lerp('from-y', 'to-y', 0);
    const s = lerp('from-scale', 'to-scale', 1);
    const r = lerp('from-rotate', 'to-rotate', 0);
    const o = Math.max(0, Math.min(1, lerp('from-opacity', 'to-opacity', 1)));

    this.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${s.toFixed(4)}) rotate(${r.toFixed(2)}deg)`;
    this.style.opacity = o.toFixed(4);
  }
}

export class AgMotionStage extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['duration', 'fps', 'width', 'height', 'loop', 'autoplay', 'show-controls', 'data-surface-mode'];
  }

  constructor() {
    super();
    this._root = this.attachShadow ? this.attachShadow({ mode: 'open' }) : null;
    this._timeMs = 0;
    this._playing = false;
    this._rafId = 0;
    this._lastTs = 0;
  }

  connectedCallback() {
    this._render();
    this.seek(0);
    if (this.getAttribute('autoplay') === 'true') {
      this.play();
    }
  }

  disconnectedCallback() {
    this.pause();
  }

  attributeChangedCallback() {
    this._render();
    this.seek(this._timeMs);
  }

  _getDuration() {
    return Math.max(100, Number(this.getAttribute('duration')) || 3000);
  }

  _getFps() {
    return Math.max(1, Number(this.getAttribute('fps')) || 60);
  }

  getState() {
    const duration = this._getDuration();
    const fps = this._getFps();
    const totalFrames = Math.max(1, Math.round((duration / 1000) * fps));
    const currentFrame = Math.min(totalFrames, Math.round((this._timeMs / 1000) * fps));
    return {
      timeMs: this._timeMs,
      duration,
      fps,
      currentFrame,
      totalFrames,
      playing: this._playing,
    };
  }

  seekFrame(frameIndex) {
    const fps = this._getFps();
    const ms = (Math.max(0, Number(frameIndex) || 0) / fps) * 1000;
    this.seek(ms);
  }

  seek(timeMs) {
    const duration = this._getDuration();
    this._timeMs = Math.max(0, Math.min(duration, Number(timeMs) || 0));
    const sprites = this.querySelectorAll ? this.querySelectorAll('ag-sprite') : [];
    sprites.forEach((sp) => {
      if (typeof sp.applyTime === 'function') sp.applyTime(this._timeMs);
    });
    this._updateHud();
    this.dispatchEvent(new CustomEvent('ag-motion-seek', { detail: this.getState(), bubbles: true, composed: true }));
  }

  play() {
    if (this._playing || typeof requestAnimationFrame === 'undefined') return;
    const duration = this._getDuration();
    if (this._timeMs >= duration) this._timeMs = 0;
    this._playing = true;
    this._lastTs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this._updateHud();

    const step = (now) => {
      if (!this._playing) return;
      const dt = Math.max(0, now - this._lastTs);
      this._lastTs = now;
      const next = this._timeMs + dt;
      if (next >= duration) {
        if (this.getAttribute('loop') !== 'false') {
          this.seek(next % duration);
        } else {
          this.seek(duration);
          this.pause();
          return;
        }
      } else {
        this.seek(next);
      }
      this._rafId = requestAnimationFrame(step);
    };
    this._rafId = requestAnimationFrame(step);
  }

  pause() {
    this._playing = false;
    if (this._rafId && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this._rafId);
      this._rafId = 0;
    }
    this._updateHud();
  }

  _updateHud() {
    if (!this._root) return;
    const st = this.getState();
    const slider = this._root.querySelector('.scrubber');
    const readout = this._root.querySelector('.readout');
    const playBtn = this._root.querySelector('[data-act="toggle"]');
    if (slider) {
      slider.max = String(st.duration);
      slider.value = String(Math.round(st.timeMs));
    }
    if (readout) {
      readout.textContent = `${(st.timeMs / 1000).toFixed(2)}s / ${(st.duration / 1000).toFixed(2)}s · F${st.currentFrame}/${st.totalFrames}`;
    }
    if (playBtn) {
      playBtn.textContent = st.playing ? 'Pause' : 'Play';
    }
  }

  _render() {
    if (!this._root) return;
    const width = Number(this.getAttribute('width')) || 800;
    const height = Number(this.getAttribute('height')) || 450;
    const showControls = this.getAttribute('show-controls') !== 'false';
    const dark = this.getAttribute('data-surface-mode') === 'dark';

    this._root.innerHTML = `
      <style>
        :host {
          display: inline-block;
          box-sizing: border-box;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }
        .shell {
          width: ${width}px;
          border-radius: 12px;
          overflow: hidden;
          border: 1px solid ${dark ? '#2e2e36' : '#dddad0'};
          background: ${dark ? '#111113' : '#faf9f5'};
        }
        .stage {
          position: relative;
          width: ${width}px;
          height: ${height}px;
          overflow: hidden;
          background: ${dark ? '#18181b' : '#ffffff'};
        }
        .controls {
          height: 44px;
          padding: 0 12px;
          background: #141413;
          color: #f4f4f5;
          display: ${showControls ? 'flex' : 'none'};
          align-items: center;
          gap: 10px;
          font-size: 12px;
        }
        .ctrl-btn {
          min-width: 48px;
          min-height: 28px;
          padding: 0 10px;
          border-radius: 6px;
          border: 1px solid rgba(255,255,255,0.16);
          background: rgba(255,255,255,0.08);
          color: #ffffff;
          font: 500 12px/1 inherit;
          cursor: pointer;
        }
        .ctrl-btn:focus-visible { outline: 2px solid #d97757; outline-offset: 2px; }
        .scrubber {
          flex: 1;
          accent-color: #d97757;
          cursor: pointer;
        }
        .readout {
          font-variant-numeric: tabular-nums;
          color: #d4d4d8;
          white-space: nowrap;
        }
        @media (prefers-reduced-motion: reduce) {
          .stage ::slotted(ag-sprite) { transition: none !important; }
        }
      </style>
      <div class="shell" data-motion-stage="true">
        <div class="stage" part="stage"><slot></slot></div>
        <div class="controls" data-ue-chrome="true" role="toolbar" aria-label="Motion timeline controls">
          <button type="button" class="ctrl-btn" data-act="toggle">Play</button>
          <button type="button" class="ctrl-btn" data-act="reset">Reset</button>
          <input type="range" class="scrubber" min="0" max="${this._getDuration()}" value="0" aria-label="Timeline scrubber"/>
          <span class="readout">0.00s / ${(this._getDuration() / 1000).toFixed(2)}s</span>
        </div>
      </div>
    `;

    const toggle = this._root.querySelector('[data-act="toggle"]');
    const reset = this._root.querySelector('[data-act="reset"]');
    const scrubber = this._root.querySelector('.scrubber');
    if (toggle) toggle.addEventListener('click', () => (this._playing ? this.pause() : this.play()));
    if (reset) reset.addEventListener('click', () => { this.pause(); this.seek(0); });
    if (scrubber) {
      scrubber.addEventListener('input', (ev) => {
        this.pause();
        this.seek(Number(ev.target.value));
      });
    }
  }
}

export function registerMotionStarters() {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('ag-sprite')) customElements.define('ag-sprite', AgSprite);
  if (!customElements.get('ag-motion-stage')) customElements.define('ag-motion-stage', AgMotionStage);
}

registerMotionStarters();
