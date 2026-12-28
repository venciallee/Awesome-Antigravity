/**
 * <ag-three-stage>
 * Zero-CDN declarative 3D scene host linking to Plane 2 shared scissored WebGL renderer,
 * with interactive Orbit HUD, camera presets, and built-in offline isometric wireframe fallback.
 */

export const THREE_CAMERA_PRESETS = {
  hero: { azimuth: 0.65, elevation: 0.35, distance: 4.2 },
  iso: { azimuth: 0.785, elevation: 0.615, distance: 4.6 },
  front: { azimuth: 0.0, elevation: 0.08, distance: 4.0 },
  top: { azimuth: 0.0, elevation: 1.48, distance: 4.4 },
};

export class AgThreeStage extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['scene-src', 'data-scene', 'poster', 'width', 'height', 'camera-preset', 'lighting', 'auto-rotate', 'data-surface-mode', 'theme'];
  }

  constructor() {
    super();
    this._root = this.attachShadow ? this.attachShadow({ mode: 'open' }) : null;
    this._orbit = { ...THREE_CAMERA_PRESETS.hero };
    this._dragging = false;
    this._lastPt = { x: 0, y: 0 };
    this._externalRendererAttached = false;
  }

  connectedCallback() {
    this._applyPreset(this.getAttribute('camera-preset') || 'hero', false);
    this._render();
    this._drawFallback();
  }

  attributeChangedCallback(name, _old, val) {
    if (name === 'camera-preset' && val) this._applyPreset(val, false);
    this._render();
    this._drawFallback();
  }

  setExternalRendererAttached(attached) {
    this._externalRendererAttached = Boolean(attached);
    const canvas = this._root && this._root.querySelector('.fallback-canvas');
    if (canvas) canvas.style.opacity = this._externalRendererAttached ? '0' : '1';
  }

  getSceneDescriptor() {
    let inlineScene = null;
    const script = this.querySelector ? this.querySelector('script[type="application/json"]') : null;
    const source = this.getAttribute('data-scene') || script?.textContent;
    if (source) {
      try {
        inlineScene = JSON.parse(source);
      } catch (_err) {
        inlineScene = null;
      }
    }
    return {
      sceneSrc: this.getAttribute('scene-src') || '',
      poster: this.getAttribute('poster') || '',
      lighting: this.getAttribute('lighting') || 'studio',
      autoRotate: this.getAttribute('auto-rotate') === 'true',
      cameraPreset: this.getAttribute('camera-preset') || 'hero',
      orbit: { ...this._orbit },
      inlineScene,
    };
  }

  _applyPreset(name, emit) {
    const preset = THREE_CAMERA_PRESETS[name] || THREE_CAMERA_PRESETS.hero;
    this._orbit = { ...preset };
    this._drawFallback();
    if (emit) {
      this.dispatchEvent(new CustomEvent('ag-three-orbit', { detail: { preset: name, ...this._orbit }, bubbles: true, composed: true }));
    }
  }

  _drawFallback() {
    if (!this._root || this._externalRendererAttached) return;
    const canvas = this._root.querySelector('.fallback-canvas');
    if (!canvas || !canvas.getContext) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const { azimuth, elevation, distance } = this._orbit;
    const ca = Math.cos(azimuth);
    const sa = Math.sin(azimuth);
    const ce = Math.cos(elevation);
    const se = Math.sin(elevation);
    const scale = (Math.min(w, h) * 0.92) / Math.max(1.5, distance);

    const project = ([x, y, z]) => {
      const rx = x * ca - z * sa;
      const rz = x * sa + z * ca;
      const ry = y * ce - rz * se;
      const rz2 = y * se + rz * ce;
      const persp = 4.5 / (4.5 + rz2 * 0.35);
      return [w / 2 + rx * scale * persp, h / 2 - ry * scale * persp, rz2];
    };

    const dark = (this.getAttribute('data-surface-mode') || this.getAttribute('theme')) === 'dark';

    const spec = this.getSceneDescriptor().inlineScene;
    if (spec || this.hasAttribute('scene-src') || this.hasAttribute('data-board-id')) {
      const objects = spec?.primitives ?? spec?.objects;
      if (!Array.isArray(objects) || !objects.length) {
        if (!this.getAttribute('poster')) {
          ctx.fillStyle = dark ? '#fafafa' : '#363636';
          ctx.textAlign = 'center';
          ctx.fillText('No inline geometry · open the scene in Studio', w / 2, h / 2);
        }
        return;
      }
      this._projectScene(ctx, objects, spec, w, h, ca, sa, ce, se, distance);
      return;
    }

    // Subtle ground grid

    ctx.strokeStyle = dark ? 'rgba(255,255,255,0.08)' : 'rgba(20,20,19,0.08)';
    ctx.lineWidth = 1;
    for (let i = -2; i <= 2; i++) {
      const a = project([i * 0.7, -0.75, -1.4]);
      const b = project([i * 0.7, -0.75, 1.4]);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();

      const c = project([-1.4, -0.75, i * 0.7]);
      const d = project([1.4, -0.75, i * 0.7]);
      ctx.beginPath();
      ctx.moveTo(c[0], c[1]);
      ctx.lineTo(d[0], d[1]);
      ctx.stroke();
    }

    // Parametric hero prism preview
    const verts = [
      [-0.75, -0.55, -0.55], [0.75, -0.55, -0.55], [0.75, 0.55, -0.55], [-0.75, 0.55, -0.55],
      [-0.75, -0.55, 0.55], [0.75, -0.55, 0.55], [0.75, 0.55, 0.55], [-0.75, 0.55, 0.55],
    ].map(project);

    const faces = [
      { idx: [0, 1, 2, 3], shade: dark ? '#2d2b30' : '#ebe6dc' },
      { idx: [4, 5, 6, 7], shade: dark ? '#3c3942' : '#f4efe6' },
      { idx: [0, 1, 5, 4], shade: dark ? '#232226' : '#ddd6c9' },
      { idx: [2, 3, 7, 6], shade: '#d97757' },
      { idx: [1, 2, 6, 5], shade: dark ? '#333138' : '#e5dfd3' },
      { idx: [0, 3, 7, 4], shade: dark ? '#29272d' : '#dfd8cb' },
    ];

    faces
      .map((f) => ({
        ...f,
        depth: f.idx.reduce((acc, k) => acc + verts[k][2], 0) / 4,
      }))
      .sort((a, b) => b.depth - a.depth)
      .forEach((f) => {
        ctx.beginPath();
        f.idx.forEach((k, i) => {
          const [px, py] = verts[k];
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.closePath();
        ctx.fillStyle = f.shade;
        ctx.fill();
        ctx.strokeStyle = dark ? 'rgba(255,255,255,0.22)' : 'rgba(20,20,19,0.22)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      });
  }

  // Lightweight, orbitable projection for self-contained previews without the
  // shared Studio renderer. Draw the actual scene geometry in depth order.
  _projectScene(ctx, objects, spec, w, h, ca, sa, ce, se, distance) {
    const point = (v, fallback) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? v : fallback;
    const hex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
    const faces = [];
    const cool = /cool|cold/i.test(spec.lighting ?? spec.lightingPreset ?? '');
    ctx.fillStyle = hex(spec.background) ? spec.background : '#19202a';
    ctx.fillRect(0, 0, w, h);
    let extent = 1;
    const center = point(spec.camera?.target, [0, 0, 0]);
    for (const item of objects) {
      if (!item || typeof item !== 'object') continue;
      const [x, y, z] = point(item.position, [0, 0, 0]).map((n, i) => n - center[i]);
      const diameter = (Number.isFinite(item.radius) ? item.radius * 2 : 1);
      const [sx, sy, sz] = point(item.size ?? item.scale, [diameter, diameter, diameter]);
      extent = Math.max(extent, Math.hypot(x, y, z) + Math.hypot(sx, sy, sz) / 2);
      const [ax, ay, az] = point(item.rotation, [0, 0, 0]);
      const color = item.material?.color ?? item.color;
      const base = hex(color) ? color : '#9baab9';
      const rotated = (u, v, t) => [u * Math.cos(t) - v * Math.sin(t), u * Math.sin(t) + v * Math.cos(t)];
      function vertex(a, b, c) {
        [b, c] = rotated(b, c, ax);
        [c, a] = rotated(c, a, ay);
        [a, b] = rotated(a, b, az);
        a += x; b += y; c += z;
        const depth = a * sa + c * ca;
        return [a * ca - c * sa, depth * se - b * ce, b * se + depth * ce];
      }
      function face(vertices) {
        const [a,b,c] = vertices;
        const u = b.map((n,i) => n - a[i]), v = c.map((n,i) => n - a[i]);
        const nx = u[1]*v[2]-u[2]*v[1], ny = u[2]*v[0]-u[0]*v[2], nz = u[0]*v[1]-u[1]*v[0];
        const shade = 0.53 + 0.65 * Math.abs(0.34*nx + 0.72*ny - 0.6*nz) / (Math.hypot(nx,ny,nz) || 1);
        const rgb = [1,3,5].map((k,i) => Math.round(parseInt(base.slice(k,k+2),16) * shade * (cool ? [0.78,0.93,1.12][i] : [1.08,1,0.86][i])));
        faces.push({ vertices, fill: 'rgb(' + rgb.join(',') + ')', depth: vertices.reduce((a,v) => a + v[2],0)/vertices.length });
      }
      const kind = item.kind ?? item.type ?? item.primitive;
      if (['cylinder','torus','sphere'].includes(kind)) {
        const ring = kind === 'torus', sphere = kind === 'sphere';
        const radius = Number.isFinite(item.radius) ? item.radius : sx/2;
        const tube = Number.isFinite(item.tube) ? item.tube : radius * 0.12;
        const sections = ring || sphere ? 12 : 1;
        const surface = (i,j) => {
          const a = i * Math.PI / 12, b = j * Math.PI / sections;
          if (ring) {
            const r = radius + tube * Math.cos(2*b);
            return vertex(r*Math.cos(a), r*Math.sin(a), tube*Math.sin(2*b));
          }
          const r = sphere ? Math.sin(b) : 1;
          return vertex(sx*r*Math.cos(a)/2, sy*(sphere ? Math.cos(b)/2 : j-0.5), sz*r*Math.sin(a)/2);
        };
        for (let j = 0; j < sections; j++) for (let i = 0; i < 24; i++) {
          face([surface(i,j), surface(i+1,j), surface(i+1,j+1), surface(i,j+1)]);
        }
        if (!ring && !sphere) for (const j of [0,1]) face(Array.from({length:24}, (_,i) => surface(i,j)));
      } else if (['box','rounded-box','plane'].includes(kind)) {
        const corners = Array.from({length:8}, (_,i) => vertex((i&1 ? 1:-1)*sx/2, (i&2 ? 1:-1)*sy/2, (i&4 ? 1:-1)*sz/2));
        for (const indices of [[0,1,3,2],[4,5,7,6],[0,1,5,4],[2,3,7,6],[0,2,6,4],[1,3,7,5]]) {
          face(indices.map(i => corners[i]));
        }
      }
    }
    const zoom = Math.min(w, h) * 1.95 / (distance * extent);
    for (const {vertices, fill} of faces.sort((a,b) => a.depth - b.depth)) {
      ctx.beginPath();
      for (const [x,y] of vertices) ctx.lineTo(w/2 + x*zoom, h/2 + y*zoom);
      ctx.closePath();
      ctx.fillStyle = ctx.strokeStyle = fill;
      ctx.lineWidth = 0.7;
      ctx.fill();
      ctx.stroke();
    }
  }

  _render() {

    if (!this._root) return;
    const width = Number(this.getAttribute('width')) || 640;
    const height = Number(this.getAttribute('height')) || 420;
    const sceneSrc = this.getAttribute('scene-src') || 'inline-scene';
    const poster = this.getAttribute('poster') || '';
    const activePreset = this.getAttribute('camera-preset') || 'hero';
    const dark = (this.getAttribute('data-surface-mode') || this.getAttribute('theme')) === 'dark';

    const bg = dark ? '#121216' : '#f6f4ee';
    const border = dark ? '#2e2e36' : '#dddad0';

    this._root.innerHTML = `
      <style>
        :host {
          display: inline-block;
          box-sizing: border-box;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }
        .stage {
          position: relative;
          width: ${width}px;
          height: ${height}px;
          border-radius: 14px;
          border: 1px solid ${border};
          background: radial-gradient(circle at 50% 35%, ${dark ? '#23232a' : '#ffffff'} 0%, ${bg} 100%);
          overflow: hidden;
          cursor: grab;
          user-select: none;
        }
        .stage:active { cursor: grabbing; }
        .poster-img {
          position: absolute;
          inset: 0;
          width: 100%;
          height: 100%;
          object-fit: cover;
          pointer-events: none;
        }
        .fallback-canvas {
          position: absolute;
          inset: 0;
          width: 100%;
          height: 100%;
          display: block;
          transition: opacity 150ms ease;
        }
        .hud-top {
          position: absolute;
          top: 10px;
          left: 12px;
          z-index: 10;
          padding: 4px 10px;
          border-radius: 9999px;
          background: rgba(20, 20, 19, 0.72);
          color: #f4f4f5;
          font-size: 11px;
          font-weight: 500;
          pointer-events: none;
        }
        .hud-bar {
          position: absolute;
          left: 50%;
          bottom: 12px;
          transform: translateX(-50%);
          z-index: 10;
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 4px;
          border-radius: 9999px;
          background: rgba(20, 20, 19, 0.78);
          border: 1px solid rgba(255,255,255,0.12);
        }
        .cam-btn {
          min-width: 44px;
          min-height: 28px;
          padding: 0 10px;
          border: 0;
          border-radius: 9999px;
          background: transparent;
          color: #e4e4e7;
          font: 500 11px/1 inherit;
          cursor: pointer;
          text-transform: capitalize;
        }
        .cam-btn.active {
          background: #d97757;
          color: #ffffff;
        }
        .cam-btn:focus-visible { outline: 2px solid #ffffff; outline-offset: 2px; }
      </style>
      <div class="stage" data-three-stage="true" data-scene-src="${sceneSrc}" data-surface-mode="${dark ? 'dark' : 'light'}">
        ${poster ? `<img class="poster-img" src="${poster}" alt="3D Scene Preview"/>` : ''}
        <canvas class="fallback-canvas" width="${width}" height="${height}" aria-label="Interactive 3D Stage"></canvas>
        <div class="hud-top" data-ue-chrome="true">3D Stage · Drag to Orbit · ${sceneSrc}</div>
        <div class="hud-bar" data-ue-chrome="true" role="toolbar" aria-label="3D Camera Presets">
          ${Object.keys(THREE_CAMERA_PRESETS)
            .map(
              (k) =>
                `<button type="button" class="cam-btn ${activePreset === k ? 'active' : ''}" data-cam="${k}">${k}</button>`
            )
            .join('')}
        </div>
      </div>
    `;

    const stage = this._root.querySelector('.stage');
    if (stage) {
      stage.addEventListener('pointerdown', (ev) => {
        if (ev.target && ev.target.closest && ev.target.closest('.hud-bar')) return;
        this._dragging = true;
        this._lastPt = { x: ev.clientX, y: ev.clientY };
        if (stage.setPointerCapture) stage.setPointerCapture(ev.pointerId);
      });
      stage.addEventListener('pointermove', (ev) => {
        if (!this._dragging) return;
        const dx = ev.clientX - this._lastPt.x;
        const dy = ev.clientY - this._lastPt.y;
        this._lastPt = { x: ev.clientX, y: ev.clientY };
        this._orbit.azimuth += dx * 0.01;
        this._orbit.elevation = Math.max(-1.4, Math.min(1.5, this._orbit.elevation + dy * 0.01));
        this._drawFallback();
        this.dispatchEvent(new CustomEvent('ag-three-orbit', { detail: { ...this._orbit }, bubbles: true, composed: true }));
      });
      const stop = () => { this._dragging = false; };
      stage.addEventListener('pointerup', stop);
      stage.addEventListener('pointercancel', stop);
    }

    this._root.querySelectorAll('[data-cam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-cam');
        this.setAttribute('camera-preset', key);
        this._applyPreset(key, true);
      });
    });
  }
}

export function registerThreeStageStarter() {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('ag-three-stage')) customElements.define('ag-three-stage', AgThreeStage);
}

registerThreeStageStarter();
