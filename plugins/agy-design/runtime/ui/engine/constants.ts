/**
 * Canonical Rendering Engine & Canvas Geometry Constants.
 * Single source of truth preventing drift across desktop inspector, canvas drag-resize,
 * batch fetchers, and LOD thresholds.
 */

import type { CameraState } from '../camera.ts';

/** Canonical minimum artboard width/height (px) shared by inspector inputs and drag-resize. */
export const MIN_ARTBOARD_PX = 160;

/** Minimum element-level resize width/height (px) for 4-corner handles. */
export const MIN_ELEMENT_WIDTH_PX = 24;
export const MIN_ELEMENT_HEIGHT_PX = 20;

/** Maximum boards/snapshots requested per bounded RPC batch. */
export const BOARD_FETCH_BATCH_SIZE = 6;
export const SNAPSHOT_FETCH_BATCH_SIZE = 12;

/** Edge count above which flow arrows fall back from Plane 3 SVG to Plane 0 Canvas2D. */
export const FLOW_CANVAS_FALLBACK_THRESHOLD = 120;

/** Minimum on-screen board width (CSS px) before board title labels are drawn on Plane 0. */
export const LOD_LABEL_MIN_SCREEN_WIDTH_PX = 44;

/** Background revision polling cadence and transient UI timings (ms). */
export const REVISION_POLL_INTERVAL_MS = 2500;
export const TOAST_DEFAULT_DURATION_MS = 2600;
export const ZOOM_BADGE_FADE_MS = 1200;

/** Default initial camera framing for new canvases. */
export const DEFAULT_CANVAS_CAMERA: Readonly<CameraState> = {
  tx: 48,
  ty: 48,
  z: 0.75,
};

/** 6-layer deterministic CSS cascade order injected into every Open Shadow DOM artboard. */
export const CSS_CASCADE_LAYER_ORDER = '@layer tokens, pack, starter, board, overrides, tweaks;';
