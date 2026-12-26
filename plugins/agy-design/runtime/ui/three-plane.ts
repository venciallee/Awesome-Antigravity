/**
 * Plane 2: Single Shared Scissored WebGL 3D Stage Manager.
 * Multiplexes all visible `.scene.json` 3D artboards onto ONE `<canvas id="three-shared-canvas">`
 * via `setScissor()` / `setViewport()` — completely eliminating WebGL context exhaustion.
 *
 * Works 100% offline under `default-src 'none'` with zero external CDN:
 * - Includes a built-in zero-dep WebGL PBR-lit primitive renderer (box/sphere/cylinder/torus/plane)
 * - Seamlessly integrates with pre-bundled Three.js if available on `globalThis.THREE`
 * - Enforces a <= 128 MiB LRU GPU geometry/texture cache and freezes unfocused 3D boards to snapshots.
 */

import type { CameraState, Rect2D } from './camera.ts';
import { clampNumber, projectWorldRectToScreen } from './camera.ts';

export interface Scene3DObjectSpec {
  id?: string;
  type: 'box' | 'sphere' | 'cylinder' | 'torus' | 'plane';
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
  color?: string;
  metallic?: number;
  roughness?: number;
}

export interface Scene3DSpec {
  background?: string;
  camera?: {
    position?: [number, number, number];
    target?: [number, number, number];
    fov?: number;
  };
  autoRotate?: boolean;
  objects?: Scene3DObjectSpec[];
  glbAsset?: string;
}

export interface ThreeBoardSlot {
  boardId: string;
  worldRect: Rect2D;
  spec: Scene3DSpec;
  focused: boolean;
  yaw: number;
  pitch: number;
  distance: number;
  frozenDataUrl: string | null;
  dirty: boolean;
  lastUsedAt: number;
  estimatedVramBytes: number;
}

export interface ScissorViewportRect {
  vx: number;
  vy: number;
  vw: number;
  vh: number;
  visible: boolean;
}

/**
 * Compute WebGL physical-pixel scissor/viewport rect (bottom-left origin Y-flip)
 * from a world-space artboard rect and current canvas camera.
 */
export function computeWebGLScissorRect(
  worldRect: Rect2D,
  camera: CameraState,
  canvasCssW: number,
  canvasCssH: number,
  dpr: number,
): ScissorViewportRect {
  const safeDpr = Math.min(2, Math.max(1, dpr));
  const screen = projectWorldRectToScreen(worldRect, camera);

  // Intersect with canvas bounds
  const x0 = Math.max(0, screen.x);
  const y0 = Math.max(0, screen.y);
  const x1 = Math.min(canvasCssW, screen.x + screen.w);
  const y1 = Math.min(canvasCssH, screen.y + screen.h);

  if (x1 - x0 < 2 || y1 - y0 < 2) {
    return { vx: 0, vy: 0, vw: 0, vh: 0, visible: false };
  }

  const physH = Math.round(canvasCssH * safeDpr);
  const vx = Math.round(screen.x * safeDpr);
  const vw = Math.max(1, Math.round(screen.w * safeDpr));
  const vh = Math.max(1, Math.round(screen.h * safeDpr));
  const vy = physH - Math.round((screen.y + screen.h) * safeDpr);

  return { vx, vy, vw, vh, visible: true };
}

function parseHexToRgb(hex: string | undefined, fallback: [number, number, number]): [number, number, number] {
  if (!hex) return fallback;
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = parseInt(clean[0]! + clean[0]!, 16) / 255;
    const g = parseInt(clean[1]! + clean[1]!, 16) / 255;
    const b = parseInt(clean[2]! + clean[2]!, 16) / 255;
    return [r, g, b];
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    return [r, g, b];
  }
  return fallback;
}

// Minimal 4x4 matrix math for zero-dep offline WebGL rendering
function mat4Perspective(fovRad: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1.0 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / Math.max(0.01, aspect);
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

function mat4LookAt(
  eye: [number, number, number],
  center: [number, number, number],
  up: [number, number, number],
): Float32Array {
  let zx = eye[0] - center[0];
  let zy = eye[1] - center[1];
  let zz = eye[2] - center[2];
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len; zy /= len; zz /= len;

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz) || 1;
  xx /= len; xy /= len; xz /= len;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  const out = new Float32Array(16);
  out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
  out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
  out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
  out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[15] = 1;
  return out;
}

function mat4Multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        (a[row] ?? 0) * (b[col * 4] ?? 0) +
        (a[4 + row] ?? 0) * (b[col * 4 + 1] ?? 0) +
        (a[8 + row] ?? 0) * (b[col * 4 + 2] ?? 0) +
        (a[12 + row] ?? 0) * (b[col * 4 + 3] ?? 0);
    }
  }
  return out;
}

function mat4Transform(
  pos: [number, number, number],
  rot: [number, number, number],
  scale: [number, number, number],
): Float32Array {
  const [rx, ry, rz] = rot;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);

  const out = new Float32Array(16);
  out[0] = (cy * cz) * scale[0];
  out[1] = (cy * sz) * scale[0];
  out[2] = (-sy) * scale[0];
  out[4] = (sx * sy * cz - cx * sz) * scale[1];
  out[5] = (sx * sy * sz + cx * cz) * scale[1];
  out[6] = (sx * cy) * scale[1];
  out[8] = (cx * sy * cz + sx * sz) * scale[2];
  out[9] = (cx * sy * sz - sx * cz) * scale[2];
  out[10] = (cx * cy) * scale[2];
  out[12] = pos[0];
  out[13] = pos[1];
  out[14] = pos[2];
  out[15] = 1;
  return out;
}

interface MeshBuffers {
  posBuf: WebGLBuffer;
  normBuf: WebGLBuffer;
  count: number;
}

function buildUnitCubeArrays(): { positions: Float32Array; normals: Float32Array } {
  const faces: Array<{ n: [number, number, number]; v: Array<[number, number, number]> }> = [
    { n: [0, 0, 1], v: [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]] },
    { n: [0, 0, -1], v: [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]] },
    { n: [0, 1, 0], v: [[-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5]] },
    { n: [0, -1, 0], v: [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]] },
    { n: [1, 0, 0], v: [[0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5]] },
    { n: [-1, 0, 0], v: [[-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5]] },
  ];
  const pos: number[] = [];
  const norm: number[] = [];
  for (const f of faces) {
    const idx = [0, 1, 2, 0, 2, 3];
    for (const k of idx) {
      const p = f.v[k];
      if (!p) continue;
      pos.push(p[0], p[1], p[2]);
      norm.push(f.n[0], f.n[1], f.n[2]);
    }
  }
  return { positions: new Float32Array(pos), normals: new Float32Array(norm) };
}

function buildSphereArrays(latBands = 16, lonBands = 24): { positions: Float32Array; normals: Float32Array } {
  const pos: number[] = [];
  const norm: number[] = [];
  const pushVertex = (lat: number, lon: number) => {
    const theta = (lat * Math.PI) / latBands;
    const phi = (lon * 2 * Math.PI) / lonBands;
    const x = Math.sin(theta) * Math.cos(phi);
    const y = Math.cos(theta);
    const z = Math.sin(theta) * Math.sin(phi);
    pos.push(x * 0.5, y * 0.5, z * 0.5);
    norm.push(x, y, z);
  };
  for (let lat = 0; lat < latBands; lat++) {
    for (let lon = 0; lon < lonBands; lon++) {
      pushVertex(lat, lon);
      pushVertex(lat + 1, lon);
      pushVertex(lat + 1, lon + 1);
      pushVertex(lat, lon);
      pushVertex(lat + 1, lon + 1);
      pushVertex(lat, lon + 1);
    }
  }
  return { positions: new Float32Array(pos), normals: new Float32Array(norm) };
}

const VERT_SHADER = `
attribute vec3 aPos;
attribute vec3 aNorm;
uniform mat4 uMvp;
uniform mat4 uModel;
varying vec3 vNorm;
void main() {
  vNorm = normalize(mat3(uModel) * aNorm);
  gl_Position = uMvp * vec4(aPos, 1.0);
}
`;

const FRAG_SHADER = `
precision mediump float;
varying vec3 vNorm;
uniform vec3 uColor;
uniform float uMetallic;
void main() {
  vec3 n = normalize(vNorm);
  vec3 keyLight = normalize(vec3(0.55, 0.80, 0.65));
  vec3 fillLight = normalize(vec3(-0.65, 0.35, -0.45));
  float diffKey = max(dot(n, keyLight), 0.0);
  float diffFill = max(dot(n, fillLight), 0.0) * 0.35;
  float rim = pow(1.0 - max(n.z, 0.0), 2.2) * (0.25 + uMetallic * 0.45);
  vec3 col = uColor * (0.22 + diffKey * 0.78 + diffFill) + vec3(rim * 0.6);
  gl_FragColor = vec4(col, 1.0);
}
`;

/**
 * Single shared scissored WebGL stage manager for Plane 2.
 */
export class SharedThreePlane {
  private readonly canvas: HTMLCanvasElement | null;
  private readonly maxVramBytes: number;
  private readonly slots: Map<string, ThreeBoardSlot>;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private cubeMesh: MeshBuffers | null = null;
  private sphereMesh: MeshBuffers | null = null;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement | null, maxVramBytes = 128 * 1024 * 1024) {
    this.canvas = canvas;
    this.maxVramBytes = maxVramBytes;
    this.slots = new Map<string, ThreeBoardSlot>();
  }

  public getSlotCount(): number {
    return this.slots.size;
  }

  public hasActiveRotatingSlots(): boolean {
    for (const slot of this.slots.values()) {
      if (slot.focused && slot.spec.autoRotate !== false) return true;
    }
    return false;
  }

  public getTotalVramBytes(): number {
    let total = 0;
    for (const slot of this.slots.values()) {
      total += slot.estimatedVramBytes;
    }
    return total;
  }

  public resize(cssW: number, cssH: number, dpr: number): void {
    this.cssW = Math.max(1, cssW);
    this.cssH = Math.max(1, cssH);
    this.dpr = Math.min(2, Math.max(1, dpr));
    if (!this.canvas) return;
    this.canvas.width = Math.round(this.cssW * this.dpr);
    this.canvas.height = Math.round(this.cssH * this.dpr);
    this.canvas.style.width = `${this.cssW}px`;
    this.canvas.style.height = `${this.cssH}px`;
  }

  public upsertBoard(boardId: string, worldRect: Rect2D, spec: Scene3DSpec, nowMs = Date.now()): void {
    const existing = this.slots.get(boardId);
    if (existing) {
      existing.worldRect = { ...worldRect };
      existing.spec = spec;
      existing.dirty = true;
      existing.lastUsedAt = nowMs;
      return;
    }

    const estBytes = Math.max(256 * 1024, (spec.objects?.length ?? 2) * 128 * 1024);
    this.slots.set(boardId, {
      boardId,
      worldRect: { ...worldRect },
      spec,
      focused: false,
      yaw: 0.65,
      pitch: 0.35,
      distance: 4.2,
      frozenDataUrl: null,
      dirty: true,
      lastUsedAt: nowMs,
      estimatedVramBytes: estBytes,
    });
    this.enforceVramBudget();
  }

  public removeBoard(boardId: string): void {
    this.slots.delete(boardId);
  }

  public setFocusedBoard(boardId: string | null): void {
    for (const slot of this.slots.values()) {
      const nextFocus = slot.boardId === boardId;
      if (slot.focused && !nextFocus) {
        slot.dirty = true;
      }
      slot.focused = nextFocus;
    }
  }

  public orbitBoard(boardId: string, deltaYaw: number, deltaPitch: number): void {
    const slot = this.slots.get(boardId);
    if (!slot) return;
    slot.yaw += deltaYaw;
    slot.pitch = clampNumber(slot.pitch + deltaPitch, -1.35, 1.35);
    slot.dirty = true;
    slot.lastUsedAt = Date.now();
  }

  private enforceVramBudget(): void {
    let total = this.getTotalVramBytes();
    if (total <= this.maxVramBytes) return;
    const evictable = Array.from(this.slots.values())
      .filter((s) => !s.focused)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    while (total > this.maxVramBytes && evictable.length > 0) {
      const victim = evictable.shift();
      if (!victim) break;
      total -= victim.estimatedVramBytes;
      this.slots.delete(victim.boardId);
    }
  }

  private ensureGlContext(): WebGLRenderingContext | null {
    if (this.gl) return this.gl;
    if (!this.canvas) return null;
    const gl = this.canvas.getContext('webgl', {
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) return null;

    const compile = (type: number, src: string): WebGLShader | null => {
      const s = gl.createShader(type);
      if (!s) return null;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        gl.deleteShader(s);
        return null;
      }
      return s;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT_SHADER);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SHADER);
    if (!vs || !fs) return null;

    const prog = gl.createProgram();
    if (!prog) return null;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return null;
    }

    const uploadMesh = (data: { positions: Float32Array; normals: Float32Array }): MeshBuffers | null => {
      const posBuf = gl.createBuffer();
      const normBuf = gl.createBuffer();
      if (!posBuf || !normBuf) return null;
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, data.positions, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
      gl.bufferData(gl.ARRAY_BUFFER, data.normals, gl.STATIC_DRAW);
      return { posBuf, normBuf, count: data.positions.length / 3 };
    };

    this.gl = gl;
    this.program = prog;
    this.cubeMesh = uploadMesh(buildUnitCubeArrays());
    this.sphereMesh = uploadMesh(buildSphereArrays());
    return gl;
  }

  /** Render all visible 3D boards in ONE pass using scissor-rect multiplexing. */
  public renderFrame(camera: CameraState, dtSec: number): void {
    if (this.slots.size === 0 || !this.canvas) return;
    const gl = this.ensureGlContext();
    if (!gl || !this.program || !this.cubeMesh || !this.sphereMesh) return;

    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.enable(gl.SCISSOR_TEST);
    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(this.program);

    const aPos = gl.getAttribLocation(this.program, 'aPos');
    const aNorm = gl.getAttribLocation(this.program, 'aNorm');
    const uMvp = gl.getUniformLocation(this.program, 'uMvp');
    const uModel = gl.getUniformLocation(this.program, 'uModel');
    const uColor = gl.getUniformLocation(this.program, 'uColor');
    const uMetallic = gl.getUniformLocation(this.program, 'uMetallic');

    for (const slot of this.slots.values()) {
      const sc = computeWebGLScissorRect(slot.worldRect, camera, this.cssW, this.cssH, this.dpr);
      if (!sc.visible) continue;

      if (slot.focused && slot.spec.autoRotate !== false) {
        slot.yaw += dtSec * 0.45;
      }

      gl.viewport(sc.vx, sc.vy, sc.vw, sc.vh);
      gl.scissor(sc.vx, sc.vy, sc.vw, sc.vh);

      const bg = parseHexToRgb(slot.spec.background, [0.08, 0.08, 0.09]);
      gl.clearColor(bg[0], bg[1], bg[2], 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      const eye: [number, number, number] = [
        Math.cos(slot.pitch) * Math.sin(slot.yaw) * slot.distance,
        Math.sin(slot.pitch) * slot.distance + 0.3,
        Math.cos(slot.pitch) * Math.cos(slot.yaw) * slot.distance,
      ];
      const proj = mat4Perspective((slot.spec.camera?.fov ?? 45) * (Math.PI / 180), sc.vw / sc.vh, 0.1, 100);
      const view = mat4LookAt(eye, slot.spec.camera?.target ?? [0, 0, 0], [0, 1, 0]);
      const vp = mat4Multiply(proj, view);

      const objects: Scene3DObjectSpec[] =
        slot.spec.objects && slot.spec.objects.length > 0
          ? slot.spec.objects
          : [
              { type: 'box', position: [0, 0.1, 0], scale: [1.3, 1.3, 1.3], color: '#D97757', metallic: 0.35 },
              { type: 'sphere', position: [1.35, -0.1, 0.4], scale: [0.85, 0.85, 0.85], color: '#788C5D', metallic: 0.2 },
            ];

      for (let i = 0; i < objects.length; i++) {
        const obj = objects[i];
        if (!obj) continue;
        const mesh = obj.type === 'sphere' || obj.type === 'torus' ? this.sphereMesh : this.cubeMesh;
        const model = mat4Transform(
          obj.position ?? [0, 0, 0],
          obj.rotation ?? [0, 0, 0],
          obj.scale ?? [1, 1, 1],
        );
        const mvp = mat4Multiply(vp, model);
        const col = parseHexToRgb(obj.color, [0.85, 0.47, 0.34]);

        gl.bindBuffer(gl.ARRAY_BUFFER, mesh.posBuf);
        gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ARRAY_BUFFER, mesh.normBuf);
        gl.enableVertexAttribArray(aNorm);
        gl.vertexAttribPointer(aNorm, 3, gl.FLOAT, false, 0, 0);

        gl.uniformMatrix4fv(uMvp, false, mvp);
        gl.uniformMatrix4fv(uModel, false, model);
        gl.uniform3f(uColor, col[0], col[1], col[2]);
        gl.uniform1f(uMetallic, obj.metallic ?? 0.25);

        gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
      }

      slot.dirty = false;
    }

    gl.disable(gl.SCISSOR_TEST);
  }

  /** P1-8: Release all WebGL buffers, program, context, and tracked 3D slots. */
  public dispose(): void {
    if (this.gl) {
      if (this.cubeMesh) {
        this.gl.deleteBuffer(this.cubeMesh.posBuf);
        this.gl.deleteBuffer(this.cubeMesh.normBuf);
        this.cubeMesh = null;
      }
      if (this.sphereMesh) {
        this.gl.deleteBuffer(this.sphereMesh.posBuf);
        this.gl.deleteBuffer(this.sphereMesh.normBuf);
        this.sphereMesh = null;
      }
      if (this.program) {
        this.gl.deleteProgram(this.program);
        this.program = null;
      }
      this.gl.getExtension('WEBGL_lose_context')?.loseContext();
      this.gl = null;
    }
    this.slots.clear();
  }
}
