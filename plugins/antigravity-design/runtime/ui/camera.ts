/**
 * 60/120fps Camera Physics, Coordinate Transforms, Cross-Platform Wheel/Pinch
 * Normalization, Frame-Rate-Independent Analytical Inertia, and Crisp Retina DPR
 * Two-Phase Compositor Promotion.
 */

import type { AABB } from './rtree.ts';

export interface CameraState {
  tx: number;
  ty: number;
  z: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface Rect2D {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ViewportSize {
  w: number;
  h: number;
}

export interface WheelGestureInput {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey?: boolean;
}

export type NormalizedWheelAction =
  | { kind: 'zoom'; factor: number }
  | { kind: 'pan'; dx: number; dy: number };

export interface InertiaStepResult {
  camera: CameraState;
  vx: number;
  vy: number;
  active: boolean;
}

export const MIN_CAMERA_ZOOM = 0.05;
export const MAX_CAMERA_ZOOM = 16.0;
export const DEFAULT_INERTIA_FRICTION = 6.5; // s^-1 (~0.897 decay per 16.67ms frame)
export const INERTIA_STOP_SPEED_PX_SEC = 12.0;
export const CAMERA_SETTLE_DELAY_MS = 150;

export function clampNumber(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function worldToScreen(wx: number, wy: number, cam: CameraState): Point2D {
  return {
    x: wx * cam.z + cam.tx,
    y: wy * cam.z + cam.ty,
  };
}

export function screenToWorld(sx: number, sy: number, cam: CameraState): Point2D {
  return {
    x: (sx - cam.tx) / cam.z,
    y: (sy - cam.ty) / cam.z,
  };
}

export function projectWorldRectToScreen(rect: Rect2D, cam: CameraState): Rect2D {
  return {
    x: rect.x * cam.z + cam.tx,
    y: rect.y * cam.z + cam.ty,
    w: rect.w * cam.z,
    h: rect.h * cam.z,
  };
}

/**
 * Cursor-anchored zoom: the world point directly underneath (cx, cy) remains pinned
 * to the exact same screen pixel after zooming.
 */
export function zoomAtPoint(
  cam: CameraState,
  cx: number,
  cy: number,
  factor: number,
  minZoom = MIN_CAMERA_ZOOM,
  maxZoom = MAX_CAMERA_ZOOM,
): CameraState {
  const safeFactor = Number.isFinite(factor) && factor > 0 ? factor : 1;
  const nextZ = clampNumber(cam.z * safeFactor, minZoom, maxZoom);
  const ratio = nextZ / cam.z;
  return {
    z: nextZ,
    tx: cx - (cx - cam.tx) * ratio,
    ty: cy - (cy - cam.ty) * ratio,
  };
}

/**
 * Normalize mouse-wheel and trackpad pinch/scroll events across Chromium/Firefox/WebKit.
 * Trackpad pinch sets ctrlKey=true; exponential curve guarantees zoom-in/out invertibility.
 */
export function normalizeWheelGesture(
  input: WheelGestureInput,
  viewportH = 800,
): NormalizedWheelAction {
  const modeScale = input.deltaMode === 1 ? 16 : input.deltaMode === 2 ? viewportH : 1;
  const normX = input.deltaX * modeScale;
  const normY = input.deltaY * modeScale;

  if (input.ctrlKey || input.metaKey) {
    const clampedY = clampNumber(normY, -100, 100);
    // Trackpad pinch emits smaller fractional deltas with ctrlKey; mouse wheel emits larger steps
    const isLikelyTrackpadPinch = input.ctrlKey && !input.metaKey && Math.abs(input.deltaY) < 40;
    const sensitivity = isLikelyTrackpadPinch ? 0.01 : 0.0025;
    return {
      kind: 'zoom',
      factor: Math.exp(-clampedY * sensitivity),
    };
  }

  if (input.shiftKey && normX === 0) {
    return { kind: 'pan', dx: -normY, dy: 0 };
  }

  return { kind: 'pan', dx: -normX, dy: -normY };
}

/**
 * Frame-rate-independent analytical exponential decay inertia.
 * Integrating v(t) = v0 * exp(-k*t) over [0, dt] yields displacement v0 * (1 - exp(-k*dt)) / k,
 * guaranteeing identical travel distance at 60Hz, 90Hz, 120Hz, and 240Hz.
 */
export function integrateInertiaStep(
  cam: CameraState,
  vx: number,
  vy: number,
  dtMs: number,
  friction = DEFAULT_INERTIA_FRICTION,
  stopSpeedPxSec = INERTIA_STOP_SPEED_PX_SEC,
): InertiaStepResult {
  const dtSec = clampNumber(dtMs, 0.5, 50) / 1000;
  const decay = Math.exp(-friction * dtSec);
  const stepScale = friction > 0 ? (1 - decay) / friction : dtSec;

  const nextCam: CameraState = {
    tx: cam.tx + vx * stepScale,
    ty: cam.ty + vy * stepScale,
    z: cam.z,
  };
  const nextVx = vx * decay;
  const nextVy = vy * decay;
  const speed = Math.hypot(nextVx, nextVy);

  if (speed < stopSpeedPxSec) {
    return { camera: nextCam, vx: 0, vy: 0, active: false };
  }
  return { camera: nextCam, vx: nextVx, vy: nextVy, active: true };
}

/**
 * Snap camera translation to physical device pixel grid on gesture settle
 * to prevent sub-pixel glyph and 1px hairline blur on Retina displays.
 */
export function snapCameraToDevicePixels(cam: CameraState, dpr: number): CameraState {
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return {
    tx: Math.round(cam.tx * safeDpr) / safeDpr,
    ty: Math.round(cam.ty * safeDpr) / safeDpr,
    z: cam.z,
  };
}

/** Compute a camera that centers and fits a world bounding box inside the viewport. */
export function fitBoundsCamera(
  bounds: AABB,
  viewport: ViewportSize,
  paddingPx = 64,
  maxFitZoom = 1.25,
): CameraState {
  const bw = Math.max(1, bounds.maxX - bounds.minX);
  const bh = Math.max(1, bounds.maxY - bounds.minY);
  const availW = Math.max(64, viewport.w - paddingPx * 2);
  const availH = Math.max(64, viewport.h - paddingPx * 2);
  const z = clampNumber(Math.min(availW / bw, availH / bh), MIN_CAMERA_ZOOM, maxFitZoom);
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  return {
    z,
    tx: viewport.w / 2 - cx * z,
    ty: viewport.h / 2 - cy * z,
  };
}

/**
 * Format CSS transform for the single GPU-composited world layer:
 * - Active gesture: 3D transform + will-change: transform (120fps compositor thread)
 * - Settled state: 2D transform + will-change: auto (crisp native vector re-rasterization)
 */
export function formatWorldLayerTransform(cam: CameraState, isGesturing: boolean): {
  transform: string;
  willChange: 'transform' | 'auto';
} {
  if (isGesturing) {
    return {
      transform: `translate3d(${cam.tx}px, ${cam.ty}px, 0) scale(${cam.z})`,
      willChange: 'transform',
    };
  }
  return {
    transform: `translate(${cam.tx}px, ${cam.ty}px) scale(${cam.z})`,
    willChange: 'auto',
  };
}

export class CameraController {
  public state: CameraState;
  public vx = 0;
  public vy = 0;
  public isGesturing = false;
  public settledSinceMs = 0;
  private lastGestureMs = 0;

  constructor(initial: CameraState = { tx: 48, ty: 48, z: 0.75 }) {
    this.state = { ...initial };
  }

  public applyPan(dx: number, dy: number, nowMs: number): void {
    this.state.tx += dx;
    this.state.ty += dy;
    this.markGestureActive(nowMs);
  }

  public applyZoomAt(cx: number, cy: number, factor: number, nowMs: number): void {
    this.state = zoomAtPoint(this.state, cx, cy, factor);
    this.markGestureActive(nowMs);
  }

  public recordDragVelocity(dx: number, dy: number, dtMs: number): void {
    const dtSec = clampNumber(dtMs, 4, 60) / 1000;
    const instVx = dx / dtSec;
    const instVy = dy / dtSec;
    this.vx = 0.7 * instVx + 0.3 * this.vx;
    this.vy = 0.7 * instVy + 0.3 * this.vy;
  }

  public stopInertia(): void {
    this.vx = 0;
    this.vy = 0;
  }

  public markGestureActive(nowMs: number): void {
    this.isGesturing = true;
    this.lastGestureMs = nowMs;
    this.settledSinceMs = 0;
  }

  /** Advance one animation frame; returns true if camera changed or just settled. */
  public tick(nowMs: number, dtMs: number, dpr: number): { changed: boolean; justSettled: boolean } {
    let changed = false;
    let justSettled = false;

    if (this.vx !== 0 || this.vy !== 0) {
      const step = integrateInertiaStep(this.state, this.vx, this.vy, dtMs);
      this.state = step.camera;
      this.vx = step.vx;
      this.vy = step.vy;
      this.lastGestureMs = nowMs;
      this.isGesturing = true;
      changed = true;
    }

    if (this.isGesturing && this.vx === 0 && this.vy === 0) {
      if (nowMs - this.lastGestureMs >= CAMERA_SETTLE_DELAY_MS) {
        this.isGesturing = false;
        this.settledSinceMs = nowMs;
        this.state = snapCameraToDevicePixels(this.state, dpr);
        changed = true;
        justSettled = true;
      }
    }

    return { changed, justSettled };
  }
}
