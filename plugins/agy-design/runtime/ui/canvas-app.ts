/**
 * AGY Design — Main 4-Plane MCP App Canvas UI Controller.
 *
 * Planes:
 * - Plane 0 (`#grid-canvas`): Adaptive dot grid + LOD0 micro-cards + LOD1 snapshots + fast >120 edge fallback
 * - Plane 1 (`#world-layer`): Single GPU-composited world transform hosting <= 16 Open Shadow DOM artboards
 *   with 6-layer CSS cascade (`@layer tokens, pack, starter, board, overrides, tweaks`)
 * - Plane 2 (`#three-shared-canvas`): Single shared scissored WebGL 3D stage
 * - Plane 3 (`#flow-svg` + `#overlay-layer`): Screen-space crisp SVG flows + 1px selection + 8px resize + comment pins
 *
 * Strictly zero external CDN, zero `eval`, zero browser storage — all persistence routes eagerly
 * through `visibility: ["app"]` MCP tools (`design_app_apply_ops`) via bounded `<= 14/24` RPC scheduler.
 */

import type { AABB } from './rtree.ts';
import { STRTree } from './rtree.ts';
import type { CameraState, Point2D, Rect2D, ViewportSize } from './camera.ts';
import {
  CameraController,
  clampNumber,
  fitBoundsCamera,
  formatWorldLayerTransform,
  normalizeWheelGesture,
  projectWorldRectToScreen,
  screenToWorld,
  worldToScreen,
} from './camera.ts';
import type { BoardSpatialEntry, LodTier } from './lod.ts';
import {
  BitmapLruCache,
  computeCullingFrustums,
  DEFAULT_HYDRATION_BUDGET,
  evaluateBoardLodTier,
  HydrationPool,
} from './lod.ts';
import type {
  ApplyOpsResponse,
  DesignOp,
  ModelContextBlock,
  PersistenceStatus,
  ToolCallResult,
} from './rpc-client.ts';
import {
  BoundedRpcScheduler,
  createOpId,
  EagerPersistenceQueue,
  McpAppBridge,
  resolveInitialSurfaceView,
  UndoRedoManager,
} from './rpc-client.ts';
import type { FlowDisplayMode, FlowEdge, RoutedFlowEdge } from './flow-layer.ts';
import {
  buildFlowEdgeIndex,
  computeJourneySubgraph,
  drawFlowsOnCanvas2D,
  renderFlowSvg,
  selectVisibleFlowEdges,
} from './flow-layer.ts';
import type { Scene3DSpec } from './three-plane.ts';
import { SharedThreePlane } from './three-plane.ts';
import type {
  BoardLifecycleStatus,
  LibraryBoardCard,
  ProjectSummaryItem,
} from './library-view.ts';
import {
  formatStatusBadgeHtml,
  isFrozenBoardStatus,
  LibraryViewController,
  normalizeBoardStatus,
} from './library-view.ts';
import type { DiffPairPayload, StructuralDiffItem } from './diff-view.ts';
import { DiffViewController } from './diff-view.ts';

// ============================================================================
// Wire / Runtime Data Contracts (aligned with runtime/src/types.ts)
// ============================================================================

export interface BoardManifestItem {
  id: string;
  label: string;
  file: string;
  platform: string;
  renderMode?: 'shadow-static' | 'shadow-react' | 'webgl-3d';
  x: number;
  y: number;
  w: number;
  h: number;
  contentHash: string;
  sectionId?: string;
  dominantBg?: string;
  status?: BoardLifecycleStatus;
  tags?: string[];
  approval?: {
    approvedAt?: string;
    approvedBy?: string;
    approvedContentHash?: string;
  };
  locked?: boolean;
  hidden?: boolean;
}

export interface CanvasManifestPayload {
  schemaVersion: 1 | 2;
  projectId?: string;
  title?: string;
  rev: number;
  tokensHash?: string;
  tweaksHash?: string;
  activePacks?: string[];
  defaultCamera?: CameraState;
  sections?: Record<string, { id: string; title: string; color?: string }>;
  boards: Record<string, BoardManifestItem>;
  edges: Record<string, FlowEdge>;
}

export interface TweakControlSpec {
  key: string;
  label: string;
  cssVar?: string;
  type: 'color' | 'range' | 'select' | 'boolean' | 'text';
  value: string | number | boolean;
  defaultValue: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: string[];
}

export interface ElementAnchorRecord {
  boardId: string;
  screenLabel: string;
  ueId: string;
  astPath: string;
  fingerprint: {
    tag: string;
    role?: string;
    textHash?: string;
    relRect: [number, number, number, number];
  };
}

export interface CommentThreadRecord {
  id: string;
  anchor: ElementAnchorRecord;
  relX: number;
  relY: number;
  text: string;
  resolved: boolean;
  createdAt: string;
  updatedAt: string;
  replies: Array<{ id: string; author: 'user' | 'agent'; text: string; createdAt: string }>;
}

export type LayerKind =
  | 'artboard'
  | 'auto-layout'
  | 'frame'
  | 'text'
  | 'image'
  | 'vector'
  | 'control'
  | 'component';

export interface LayerNodeSummary {
  ueId: string;
  boardId: string;
  tag: string;
  name: string;
  kind: LayerKind;
  depth: number;
  localRect: Rect2D;
  visible: boolean;
  astPath: string;
}

interface MountedBoardState {
  boardId: string;
  hostEl: HTMLDivElement;
  shadow: ShadowRoot;
  overridesStyleEl: HTMLStyleElement;
  contentHash: string;
  domNodeCount: number;
  layers: LayerNodeSummary[];
  localRectsByUeId: Map<string, Rect2D>;
}

interface CachedBoardHtml {
  html: string;
  css: string;
  contentHash: string;
  sceneJson?: Scene3DSpec;
}

type ToolMode = 'select' | 'hand' | 'comment';

// ============================================================================
// Pure Helper Functions (Testable in Node without DOM)
// ============================================================================

export interface EmptyArtboardPreset {
  preset: 'desktop' | 'phone' | 'slide' | 'doc';
  label: string;
  platform: 'web' | 'ios' | 'deck' | 'doc';
  width: number;
  height: number;
  dominantBg: string;
  html: string;
}

export const EMPTY_ARTBOARD_PRESETS: Readonly<Record<'desktop' | 'phone' | 'slide' | 'doc', EmptyArtboardPreset>> = {
  desktop: {
    preset: 'desktop',
    label: '01 Desktop',
    platform: 'web',
    width: 1440,
    height: 900,
    dominantBg: '#FFFFFF',
    html: `<div data-ue-id="root-desktop" data-screen-label="01 Desktop" style="width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif;display:flex;flex-direction:column;">
  <header data-ue-id="desktop-nav" style="height:56px;padding:0 28px;border-bottom:1px solid #E4E4E7;display:flex;align-items:center;justify-content:space-between;">
    <span data-ue-id="desktop-brand" style="font-weight:600;font-size:14px;letter-spacing:-0.01em;">Workspace</span>
    <span data-ue-id="desktop-nav-meta" style="font-size:12px;color:#71717A;">Desktop 1440×900</span>
  </header>
  <main data-ue-id="desktop-main" style="flex:1;padding:40px 48px;display:flex;flex-direction:column;gap:24px;">
    <div data-ue-id="desktop-hero" style="display:flex;flex-direction:column;gap:8px;max-width:640px;">
      <h1 data-ue-id="desktop-title" style="margin:0;font-size:28px;font-weight:600;letter-spacing:-0.025em;">Untitled Desktop Frame</h1>
      <p data-ue-id="desktop-subtitle" style="margin:0;font-size:14px;line-height:1.5;color:#52525B;">Select any element to inspect Auto-Layout, or describe your layout in Ask Antigravity.</p>
    </div>
    <div data-ue-id="desktop-grid" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;flex:1;">
      <section data-ue-id="desktop-card-1" style="border:1px solid #E4E4E7;border-radius:12px;padding:20px;background:#FAFAFA;"></section>
      <section data-ue-id="desktop-card-2" style="border:1px solid #E4E4E7;border-radius:12px;padding:20px;background:#FAFAFA;"></section>
      <section data-ue-id="desktop-card-3" style="border:1px solid #E4E4E7;border-radius:12px;padding:20px;background:#FAFAFA;"></section>
    </div>
  </main>
</div>`,
  },
  phone: {
    preset: 'phone',
    label: '01 Phone',
    platform: 'ios',
    width: 390,
    height: 844,
    dominantBg: '#FFFFFF',
    html: `<div data-ue-id="root-phone" data-screen-label="01 Phone" style="width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif;display:flex;flex-direction:column;padding:54px 20px 34px;gap:16px;">
  <header data-ue-id="phone-header" style="display:flex;flex-direction:column;gap:6px;">
    <span data-ue-id="phone-kicker" style="font-size:11px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:#71717A;">Mobile · 390×844</span>
    <h1 data-ue-id="phone-title" style="margin:0;font-size:28px;font-weight:700;letter-spacing:-0.025em;">Untitled Screen</h1>
  </header>
  <section data-ue-id="phone-hero-card" style="border:1px solid #E4E4E7;border-radius:18px;padding:18px;background:#F4F4F5;min-height:160px;display:flex;flex-direction:column;justify-content:flex-end;gap:4px;">
    <span data-ue-id="phone-card-title" style="font-size:15px;font-weight:600;">Primary Module</span>
    <span data-ue-id="phone-card-sub" style="font-size:13px;color:#52525B;">Ready for content or AI iteration</span>
  </section>
  <div data-ue-id="phone-list" style="display:flex;flex-direction:column;gap:10px;flex:1;">
    <div data-ue-id="phone-row-1" style="height:56px;border:1px solid #E4E4E7;border-radius:14px;padding:0 16px;display:flex;align-items:center;font-size:14px;color:#52525B;">List Row 1</div>
    <div data-ue-id="phone-row-2" style="height:56px;border:1px solid #E4E4E7;border-radius:14px;padding:0 16px;display:flex;align-items:center;font-size:14px;color:#52525B;">List Row 2</div>
  </div>
</div>`,
  },
  slide: {
    preset: 'slide',
    label: '01 Slide 16:9',
    platform: 'deck',
    width: 1280,
    height: 720,
    dominantBg: '#FFFFFF',
    html: `<div data-ue-id="root-slide" data-screen-label="01 Slide 16:9" style="width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif;padding:64px 72px;display:flex;flex-direction:column;justify-content:space-between;">
  <span data-ue-id="slide-kicker" style="font-size:15px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:#71717A;">Slide 01 · 1280×720</span>
  <div data-ue-id="slide-body" style="display:flex;flex-direction:column;gap:16px;max-width:860px;">
    <h1 data-ue-id="slide-title" style="margin:0;font-size:52px;line-height:1.08;font-weight:600;letter-spacing:-0.03em;">Presentation Title</h1>
    <p data-ue-id="slide-subtitle" style="margin:0;font-size:22px;line-height:1.45;color:#52525B;">Concise thesis statement ready for editable PPTX export.</p>
  </div>
  <footer data-ue-id="slide-footer" style="display:flex;justify-content:space-between;font-size:14px;color:#71717A;border-top:1px solid #E4E4E7;padding-top:16px;">
    <span data-ue-id="slide-footer-left">AGY Design</span>
    <span data-ue-id="slide-footer-right">01 / 01</span>
  </footer>
</div>`,
  },
  doc: {
    preset: 'doc',
    label: '01 Document',
    platform: 'doc',
    width: 816,
    height: 1056,
    dominantBg: '#FFFFFF',
    html: `<div data-ue-id="root-doc" data-screen-label="01 Document" style="width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif;padding:72px 68px;display:flex;flex-direction:column;gap:24px;">
  <header data-ue-id="doc-header" style="border-bottom:1px solid #E4E4E7;padding-bottom:20px;display:flex;flex-direction:column;gap:8px;">
    <span data-ue-id="doc-meta" style="font-size:12px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:#71717A;">Document · 816×1056</span>
    <h1 data-ue-id="doc-title" style="margin:0;font-size:32px;font-weight:600;letter-spacing:-0.025em;">Untitled Document</h1>
  </header>
  <p data-ue-id="doc-lead" style="margin:0;font-size:15px;line-height:1.65;color:#3F3F46;">Structured one-pager or specification layout with crisp print margins and clean hierarchy.</p>
  <section data-ue-id="doc-block" style="border:1px solid #E4E4E7;border-radius:10px;padding:20px;background:#FAFAFA;min-height:180px;"></section>
</div>`,
  },
};

/** Resolve initial theme from Antigravity host context, falling back to OS prefers-color-scheme. */
export function detectPreferredTheme(
  hostTheme?: 'light' | 'dark',
  prefersDarkFallback?: boolean,
): 'light' | 'dark' {
  if (hostTheme === 'dark' || hostTheme === 'light') return hostTheme;
  if (typeof prefersDarkFallback === 'boolean') return prefersDarkFallback ? 'dark' : 'light';
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'dark';
}

/** Target theme toggle icon: show Sun when currently dark (switch to light), Moon when currently light (switch to dark). */
export function getThemeToggleIcon(currentTheme: 'light' | 'dark'): '☀' | '☾' {
  return currentTheme === 'dark' ? '☀' : '☾';
}

export function fnv1aHash32(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Normalize server `ProjectSummary` (`{ slug, designDir, approvedCount, draftCount }`)
 * or pre-normalized `ProjectSummaryItem` (`{ id, rootPath, statusCounts }`) cleanly.
 */
export function normalizeServerProjectSummary(raw: Record<string, unknown>): ProjectSummaryItem {
  const id = String(raw.id ?? raw.slug ?? 'default');
  const title = String(raw.title ?? raw.slug ?? 'Workspace');
  const rawDesignDir = typeof raw.designDir === 'string' ? raw.designDir : '';
  const derivedRoot = rawDesignDir.replace(/[/\\]\.design[/\\]?$/, '') || rawDesignDir || '.';
  const rootPath = typeof raw.rootPath === 'string' && raw.rootPath ? raw.rootPath : derivedRoot;
  const statusCounts =
    raw.statusCounts && typeof raw.statusCounts === 'object'
      ? (raw.statusCounts as ProjectSummaryItem['statusCounts'])
      : {
          approved: typeof raw.approvedCount === 'number' ? raw.approvedCount : 0,
          draft: typeof raw.draftCount === 'number' ? raw.draftCount : 0,
        };

  return {
    id,
    title,
    rootPath,
    boardCount: typeof raw.boardCount === 'number' ? raw.boardCount : 0,
    statusCounts,
    activePacks: Array.isArray(raw.activePacks)
      ? raw.activePacks.filter((x): x is string => typeof x === 'string')
      : [],
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
  };
}

/**
 * Normalize server `StructuralDiffEntry[]` (`kind: 'added'|'removed'|'changed'` with
 * `tagBefore/tagAfter`, `textBefore/textAfter`, `styleBefore/styleAfter`) into UI `StructuralDiffItem[]`.
 */
export function normalizeServerStructuralDiff(rawList: unknown): StructuralDiffItem[] {
  if (!Array.isArray(rawList)) return [];
  const items: StructuralDiffItem[] = [];

  for (let i = 0; i < rawList.length; i++) {
    const entry = rawList[i];
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const ueId = String(rec.ueId ?? '');
    if (!ueId) continue;

    // Already normalized StructuralDiffItem
    if (
      typeof rec.label === 'string' &&
      (rec.kind === 'text' || rec.kind === 'style' || rec.kind === 'geometry')
    ) {
      items.push(rec as unknown as StructuralDiffItem);
      continue;
    }

    const kind = String(rec.kind ?? 'changed');
    const tagBefore = typeof rec.tagBefore === 'string' ? rec.tagBefore : '';
    const tagAfter = typeof rec.tagAfter === 'string' ? rec.tagAfter : '';
    const textBefore = typeof rec.textBefore === 'string' ? rec.textBefore : '';
    const textAfter = typeof rec.textAfter === 'string' ? rec.textAfter : '';
    const styleBefore = typeof rec.styleBefore === 'string' ? rec.styleBefore : '';
    const styleAfter = typeof rec.styleAfter === 'string' ? rec.styleAfter : '';
    const label =
      typeof rec.label === 'string' && rec.label
        ? rec.label
        : `${tagAfter || tagBefore || 'el'}#${ueId}`;

    if (kind === 'added') {
      items.push({
        ueId,
        kind: 'added',
        label,
        after: typeof rec.after === 'string' ? rec.after : textAfter || styleAfter || tagAfter || 'added',
      });
    } else if (kind === 'removed') {
      items.push({
        ueId,
        kind: 'removed',
        label,
        before: typeof rec.before === 'string' ? rec.before : textBefore || styleBefore || tagBefore || 'removed',
      });
    } else {
      let emitted = false;
      if (textBefore !== textAfter) {
        items.push({ ueId, kind: 'text', label, before: textBefore, after: textAfter });
        emitted = true;
      }
      if (styleBefore !== styleAfter) {
        items.push({ ueId, kind: 'style', label, before: styleBefore, after: styleAfter });
        emitted = true;
      }
      if (!emitted) {
        items.push({
          ueId,
          kind: 'style',
          label,
          before: typeof rec.before === 'string' ? rec.before : tagBefore || undefined,
          after: typeof rec.after === 'string' ? rec.after : tagAfter || undefined,
        });
      }
    }
  }

  return items;
}

/**
 * Normalize server `design_app_get_diff_pair` payload (`before`/`after` OR `left`/`right`)
 * into `DiffPairPayload` consumed by `DiffViewController`.
 */
export function normalizeServerDiffPair(
  sc: Record<string, unknown>,
  fallback: {
    mode: 'git' | 'boards' | 'live';
    leftLabel: string;
    rightLabel: string;
    boardWidth?: number;
    boardHeight?: number;
  },
): DiffPairPayload {
  const left = ((sc.before ?? sc.left ?? {}) as Record<string, unknown>);
  const right = ((sc.after ?? sc.right ?? {}) as Record<string, unknown>);
  const mode = (sc.mode === 'git' || sc.mode === 'boards' || sc.mode === 'live'
    ? sc.mode
    : fallback.mode) as 'git' | 'boards' | 'live';

  const rightImg = typeof right.imageDataUri === 'string' ? right.imageDataUri : undefined;
  const leftImg = typeof left.imageDataUri === 'string' ? left.imageDataUri : undefined;

  return {
    mode,
    leftLabel: typeof left.label === 'string' && left.label ? left.label : fallback.leftLabel,
    rightLabel: typeof right.label === 'string' && right.label ? right.label : fallback.rightLabel,
    leftHtml: typeof left.html === 'string' ? left.html : undefined,
    // In `live` mode with an actual screenshot, prioritize the screenshot image over right.html
    rightHtml: mode === 'live' && rightImg ? undefined : typeof right.html === 'string' ? right.html : undefined,
    leftCss: typeof left.css === 'string' ? left.css : undefined,
    rightCss: typeof right.css === 'string' ? right.css : undefined,
    leftImageDataUri: leftImg,
    rightImageDataUri: rightImg,
    boardWidth: fallback.boardWidth,
    boardHeight: fallback.boardHeight,
    structuralItems: Array.isArray(sc.structuralDiff)
      ? normalizeServerStructuralDiff(sc.structuralDiff)
      : undefined,
  };
}

/** Convert internal Undo/Redo DesignOp into flat server ApplyOp wire format (`runtime/src/types.ts`). */
export function toServerApplyOp(op: DesignOp): Record<string, unknown> {
  const p = op.payload;
  switch (op.type) {
    case 'board.move':
      return { type: 'board.move', boardId: op.boardId, x: p.x, y: p.y };
    case 'board.resize':
      return { type: 'board.resize', boardId: op.boardId, w: p.w, h: p.h };
    case 'board.delete':
      return { type: 'board.delete', boardId: op.boardId };
    case 'edge.upsert':
      return { type: 'edge.upsert', edge: p.edge };
    case 'edge.delete':
      return { type: 'edge.delete', edgeId: p.edgeId };
    case 'el.setText':
      return {
        type: 'el.setText',
        boardId: op.boardId,
        ueId: op.ueId,
        text: p.text,
        expectedContentHash: p.expectedContentHash,
      };
    case 'el.setStyle':
      return {
        type: 'el.setStyle',
        boardId: op.boardId,
        ueId: op.ueId,
        styles: p.styles,
        expectedContentHash: p.expectedContentHash,
      };
    case 'token.set':
      return { type: 'token.set', tokenPath: p.tokenPath ?? p.key, cssVar: p.cssVar, value: p.value };
    case 'tweak.set':
      return { type: 'tweak.set', key: p.key, value: p.value };
    case 'comment.upsert':
      return { type: 'comment.upsert', thread: p.thread };
    case 'board.setStatus':
      return { type: 'board.setStatus', boardId: op.boardId, status: p.status };
    case 'camera.set':
      return { type: 'camera.set', camera: p.camera };
    case 'packs.set':
      return { type: 'packs.set', activePacks: p.activePacks };
    default:
      return { type: op.type, boardId: op.boardId, ueId: op.ueId, ...p };
  }
}

/** Build compact `<mentioned-element>` ModelContext block for Antigravity `app.updateModelContext()`. */
export function buildMentionedElementContextBlock(params: {
  board: BoardManifestItem;
  anchor: ElementAnchorRecord;
  layerName: string;
  rect: Rect2D;
  styleSummary: string;
  commentText?: string;
}): ModelContextBlock {
  const { board, anchor, layerName, rect, styleSummary, commentText } = params;
  const lines = [
    '<mentioned-element>',
    `board: ${board.id} ("${board.label}", file: .design/${board.file})`,
    `ue_id: ${anchor.ueId}`,
    `ast_path: ${anchor.astPath}`,
    `rect: ${Math.round(rect.x)},${Math.round(rect.y)} ${Math.round(rect.w)}x${Math.round(rect.h)}`,
    `style: ${styleSummary}`,
  ];
  if (commentText) {
    lines.push(`comment: ${commentText}`);
  }
  lines.push('</mentioned-element>');

  return {
    type: 'text',
    text: lines.join('\n'),
    _meta: {
      'com.google.antigravity/ui': {
        label: `${board.label} › ${layerName}`,
        description: commentText || `${anchor.ueId} (${Math.round(rect.w)}×${Math.round(rect.h)})`,
        group: { label: 'Design Selection' },
      },
    },
  };
}

/**
 * Render an element's override CSS block inside a Shadow Root (`<style id="ue-overrides">`)
 * using `@layer overrides` so edits stay surgical and never corrupt Tailwind/semantic classes.
 */
export function formatOverrideCssBlock(overridesByUeId: ReadonlyMap<string, Record<string, string>>): string {
  const rules: string[] = [];
  for (const [ueId, styles] of overridesByUeId.entries()) {
    const decls: string[] = [];
    for (const [prop, val] of Object.entries(styles)) {
      if (val !== '') decls.push(`${prop}: ${val};`);
    }
    if (decls.length > 0) {
      rules.push(`[data-ue-id="${ueId.replace(/"/g, '\\"')}"] { ${decls.join(' ')} }`);
    }
  }
  return `@layer overrides {\n${rules.join('\n')}\n}`;
}

/** Build `@layer tweaks` CSS block from current Tweaks controls. */
export function formatTweaksCssBlock(controls: readonly TweakControlSpec[]): string {
  const decls: string[] = [];
  for (let i = 0; i < controls.length; i++) {
    const c = controls[i];
    if (!c || !c.cssVar) continue;
    const raw = typeof c.value === 'number' && c.unit ? `${c.value}${c.unit}` : String(c.value);
    decls.push(`${c.cssVar}: ${raw};`);
  }
  return `@layer tweaks {\n  :host, :root { ${decls.join(' ')} }\n}`;
}

// ============================================================================
// Main 4-Plane Canvas Controller
// ============================================================================

export class AntigravityCanvasApp {
  private readonly bridge: McpAppBridge;
  private readonly scheduler: BoundedRpcScheduler;
  private readonly camera: CameraController;
  private readonly boardTree: STRTree<BoardSpatialEntry>;
  private readonly hydrationPool: HydrationPool;
  private readonly bitmapCache: BitmapLruCache<ImageBitmap>;
  private readonly undoRedo: UndoRedoManager;
  private readonly persistence: EagerPersistenceQueue;
  private readonly threePlane: SharedThreePlane;
  private readonly libraryView: LibraryViewController | null;
  private readonly diffView: DiffViewController | null;
  private activeWorkspaceRoot: string | undefined = undefined;

  // DOM references
  private readonly viewportEl: HTMLElement;
  private readonly gridCanvas: HTMLCanvasElement;
  private readonly gridCtx: CanvasRenderingContext2D | null;
  private readonly worldLayerEl: HTMLDivElement;
  private readonly flowSvgEl: SVGSVGElement;
  private readonly overlayEl: HTMLDivElement;
  private readonly layersTreeEl: HTMLDivElement;
  private readonly inspectorDesignEl: HTMLDivElement;
  private readonly inspectorTweaksEl: HTMLDivElement;
  private readonly syncPillEl: HTMLSpanElement;
  private readonly hudStatsEl: HTMLSpanElement;
  private readonly toastEl: HTMLDivElement;
  private readonly commentPopoverEl: HTMLDivElement;

  // Scene state
  private manifest: CanvasManifestPayload;
  private edgeTree: STRTree<RoutedFlowEdge>;
  private readonly boardTiers: Map<string, LodTier> = new Map();
  private readonly mountedBoards: Map<string, MountedBoardState> = new Map();
  private readonly htmlCache: Map<string, CachedBoardHtml> = new Map();
  private readonly fetchingBoards: Set<string> = new Set();
  private readonly fetchingSnapshots: Set<string> = new Set();
  private readonly localOverrides: Map<string, Map<string, Record<string, string>>> = new Map();
  private readonly pendingHydrateQueue: string[] = [];

  private tokensCss = '';
  private packCss = '';
  private tweaksControls: TweakControlSpec[] = [];
  private comments: Map<string, CommentThreadRecord> = new Map();

  // Interaction state
  private viewportSize: ViewportSize = { w: 1200, h: 800 };
  private dpr = 1;
  private tool: ToolMode = 'select';
  private flowMode: FlowDisplayMode = 'focus';
  private showRawDom = false;
  private surfaceMode: 'light' | 'dark' = 'dark';
  private selectedBoardId: string | null = null;
  private selectedUeId: string | null = null;
  private hoveredUeRectWorld: Rect2D | null = null;
  private altKeyHeld = false;
  private spaceKeyHeld = false;
  private pendingCommentTarget: {
    boardId: string;
    anchor: ElementAnchorRecord;
    relX: number;
    relY: number;
    screenPt: Point2D;
    layerName: string;
    rect: Rect2D;
    styleSummary: string;
  } | null = null;

  // Drag state
  private dragSession:
    | { kind: 'pan'; lastX: number; lastY: number; lastTime: number }
    | { kind: 'board-move'; boardId: string; startWorld: Point2D; origX: number; origY: number }
    | {
        kind: 'board-resize';
        boardId: string;
        handle: string;
        startWorld: Point2D;
        origRect: Rect2D;
      }
    | { kind: 'orbit-3d'; boardId: string; lastX: number; lastY: number }
    | null = null;

  // Coalesced frame flags
  private needsRender = true;
  private needsSpatialSync = true;
  private lastFrameMs = 0;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.viewportEl = document.getElementById('viewport') as HTMLElement;
    this.gridCanvas = document.getElementById('grid-canvas') as HTMLCanvasElement;
    this.gridCtx = this.gridCanvas.getContext('2d');
    this.worldLayerEl = document.getElementById('world-layer') as HTMLDivElement;
    this.flowSvgEl = document.getElementById('flow-svg') as unknown as SVGSVGElement;
    this.overlayEl = document.getElementById('overlay-layer') as HTMLDivElement;
    this.layersTreeEl = document.getElementById('layers-tree') as HTMLDivElement;
    this.inspectorDesignEl = document.getElementById('inspector-design-body') as HTMLDivElement;
    this.inspectorTweaksEl = document.getElementById('inspector-tweaks-body') as HTMLDivElement;
    this.syncPillEl = document.getElementById('sync-pill') as HTMLSpanElement;
    this.hudStatsEl = document.getElementById('hud-stats') as HTMLSpanElement;
    this.toastEl = document.getElementById('toast') as HTMLDivElement;
    this.commentPopoverEl = document.getElementById('comment-popover') as HTMLDivElement;

    const threeCanvas = document.getElementById('three-shared-canvas') as HTMLCanvasElement;
    this.threePlane = new SharedThreePlane(threeCanvas);

    this.bridge = new McpAppBridge({ name: 'AGY Design', version: '0.1.0' });
    this.scheduler = new BoundedRpcScheduler(14);
    this.camera = new CameraController({ tx: 64, ty: 64, z: 0.72 });
    this.boardTree = new STRTree<BoardSpatialEntry>(9);
    this.edgeTree = new STRTree<RoutedFlowEdge>(9);
    this.hydrationPool = new HydrationPool(DEFAULT_HYDRATION_BUDGET);
    this.bitmapCache = new BitmapLruCache<ImageBitmap>(DEFAULT_HYDRATION_BUDGET.maxBitmapBytes);
    this.undoRedo = new UndoRedoManager(200);

    this.manifest = {
      schemaVersion: 1,
      rev: 0,
      boards: {},
      edges: {},
    };

    this.persistence = new EagerPersistenceQueue({
      initialRev: 0,
      dispatch: (baseRev, ops) => this.dispatchApplyOps(baseRev, ops),
      onStatus: (status, detail) => this.updateSyncPill(status, detail),
    });

    const libRoot = document.getElementById('library-view');
    this.libraryView = libRoot
      ? new LibraryViewController(libRoot, {
          onOpenBoardInCanvas: (boardId) => {
            this.toggleLibraryView(false);
            const b = this.manifest.boards[boardId];
            if (b) {
              this.selectBoard(b.id, null);
              this.panToBoard(b);
            }
          },
          onSwitchToCanvas: () => this.toggleLibraryView(false),
          onOpenCanvas: () => this.toggleLibraryView(false),
          onSelectProject: (project) => void this.switchToProject(project),
          onCompareBoards: (leftId, rightId) =>
            void this.openDiffModal({ mode: 'boards', boardId: leftId, compareBoardId: rightId }),
          onBulkSetStatus: (boardIds, status) => void this.bulkSetBoardStatus(boardIds, status),
          onBulkExport: (boardIds, format) => this.requestBulkExport(boardIds, format),
          getSnapshotBitmap: (boardId, hash) => this.bitmapCache.get(boardId, hash),
          requestSnapshots: (boardIds) => void this.fetchSnapshotsBatch(boardIds),
          onPromptAgent: (prompt) => this.handlePromptAgent(prompt),
          onStartTemplate: (templateId, prompt) => this.handleStartTemplate(templateId, prompt),
          canMessageHost: this.bridge.canSendMessage(),
        })
      : null;

    const diffRoot = document.getElementById('diff-overlay');
    this.diffView = diffRoot
      ? new DiffViewController(diffRoot, {
          canAttachToChat: () => this.bridge.canUpdateModelContext(),
          onAttachDiscrepancies: async (block) => {
            if (!this.bridge.canUpdateModelContext()) return;
            await this.bridge.updateModelContext([block]);
            this.showToast('Diff discrepancies attached to chat');
          },
          onClose: () => {
            this.needsRender = true;
          },
        })
      : null;

    this.applyTheme(detectPreferredTheme());
    this.syncEmptyCanvasState();
    this.toggleLibraryView(false);
    this.bindToolbarAndShortcuts();
    this.bindCanvasEvents();
    this.bindResizeObserver();
    void this.bootBridge();
    this.startFrameLoop();
  }

  // --------------------------------------------------------------------------
  // MCP App Lifecycle & Hydration
  // --------------------------------------------------------------------------

  private async bootBridge(): Promise<void> {
    // Register handlers BEFORE connect() so no tool input/result is ever missed
    this.bridge.ontoolinput = () => {
      this.updateSyncPill('saving', 'Loading workspace…');
    };
    this.bridge.ontoolresult = (result: ToolCallResult) => {
      this.ingestToolResult(result);
    };
    this.bridge.onhostcontextchanged = (ctx) => {
      if (ctx.theme === 'dark' || ctx.theme === 'light') {
        this.applyTheme(ctx.theme);
      }
      this.needsRender = true;
    };

    try {
      const { hostContext } = await this.bridge.connect();
      this.applyTheme(detectPreferredTheme(hostContext.theme));

      const canMessage = this.bridge.canSendMessage();
      const canUpdateContext = this.bridge.canUpdateModelContext();
      this.gateCapabilityButtons(canUpdateContext, canMessage);
      this.syncBridgeStatus(canMessage);
      this.libraryView?.setCanMessageHost(canMessage);

      // Canvas-first startup across BOTH global and aux_pane surfaces
      this.toggleLibraryView(false);
      this.syncEmptyCanvasState();
      this.startRevisionPoller();
    } catch {
      // Standalone browser preview mode without MCP parent host
      this.applyTheme(detectPreferredTheme());
      this.gateCapabilityButtons(false, false);
      this.syncBridgeStatus(false);
      this.libraryView?.setCanMessageHost(false);
      this.toggleLibraryView(false);
      this.syncEmptyCanvasState();
      this.updateSyncPill('saved', 'Offline Preview');
    }
  }

  private gateCapabilityButtons(canUpdateContext: boolean, canMessage: boolean): void {
    const sendBtn = document.getElementById('btn-comment-send') as HTMLButtonElement | null;
    if (sendBtn) {
      sendBtn.style.display = canMessage || canUpdateContext ? 'inline-flex' : 'none';
    }
  }

  private syncBridgeStatus(isLiveChat: boolean): void {
    const statusEl = document.getElementById('bridge-status');
    const labelEl = document.getElementById('bridge-status-label');
    if (statusEl) {
      statusEl.dataset.mode = isLiveChat ? 'live' : 'standalone';
    }
    if (labelEl) {
      labelEl.textContent = isLiveChat ? 'Live Chat' : 'Standalone';
    }
  }

  private applyTheme(theme: 'light' | 'dark'): void {
    this.surfaceMode = theme;
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('data-surface-mode', theme);
    const appEl = document.getElementById('app');
    if (appEl) {
      appEl.dataset.theme = theme;
    }
    for (const m of this.mountedBoards.values()) {
      m.hostEl.setAttribute('data-surface-mode', theme);
    }
    this.syncSurfaceModeButton();
    this.needsRender = true;
  }

  private async copyTextToClipboard(text: string): Promise<boolean> {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fallback below
    }
    try {
      if (typeof document !== 'undefined') {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none;';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
      }
    } catch {
      return false;
    }
    return false;
  }

  private async handlePromptAgent(rawPrompt: string): Promise<void> {
    const prompt = rawPrompt.trim();
    if (!prompt) return;

    if (this.bridge.canSendMessage()) {
      await this.bridge.sendMessage(prompt);
      this.showToast('Sent to Antigravity — generating in chat…');
      return;
    }

    const res = await this.bridge.promptAgent(prompt, 'AGY Design Session', this.activeWorkspaceRoot);
    if (res.dispatched) {
      this.showToast('Started Antigravity conversation');
      return;
    }

    await this.copyTextToClipboard(res.prompt || prompt);
    this.showToast("Prompt copied — paste in Antigravity chat or open from '+' panel for live sync");
  }

  private async handleStartTemplate(templateId: string, prompt: string): Promise<void> {
    if (this.bridge.canSendMessage()) {
      await this.bridge.sendMessage(prompt);
      this.showToast('Sent to Antigravity — generating in chat…');
      return;
    }

    const scaffoldable = templateId === 'mobile-ios' || templateId === 'web-saas' || templateId === 'custom-blank';
    if (scaffoldable && this.bridge.isConnected()) {
      try {
        const initRes = await this.scheduler.schedule('write', () =>
          this.bridge.initStarterSpec(templateId, undefined, this.activeWorkspaceRoot),
        );
        if (!initRes.isError) {
          const refreshed = await this.scheduler.schedule('inspect', () =>
            this.bridge.callServerTool('design_open_canvas', {
              ...(this.activeWorkspaceRoot ? { workspaceRoot: this.activeWorkspaceRoot } : {}),
            }),
          );
          this.ingestToolResult(refreshed);
          this.toggleLibraryView(false);
        }
      } catch {
        // Non-fatal: still dispatch/copy prompt below
      }
    }

    await this.handlePromptAgent(prompt);
  }

  private syncEmptyCanvasState(): void {
    const visibleCount = Object.values(this.manifest.boards).filter((b) => !b.hidden).length;
    const isEmpty = visibleCount === 0;
    const appEl = document.getElementById('app');
    if (appEl) {
      appEl.dataset.emptyCanvas = String(isEmpty);
    }
    const newBtn = document.getElementById('btn-new-design') as HTMLButtonElement | null;
    if (newBtn) {
      newBtn.hidden = isEmpty;
    }
    const pageLabelEl = document.getElementById('page-switcher-label');
    if (pageLabelEl) {
      const title = this.manifest.title?.trim();
      pageLabelEl.textContent =
        title && title !== 'Untitled Design' && title.length <= 20 ? title : 'Page 1';
    }
  }

  private toggleAskPopover(forceOpen?: boolean): void {
    const popover = document.getElementById('ask-popover') as HTMLDivElement | null;
    if (!popover) return;
    const nextOpen = forceOpen !== undefined ? forceOpen : popover.hidden;
    popover.hidden = !nextOpen;
    if (nextOpen) {
      const input = document.getElementById('ask-agent-input') as HTMLInputElement | null;
      input?.focus();
    }
  }

  private async submitAskPopover(): Promise<void> {
    const input = document.getElementById('ask-agent-input') as HTMLInputElement | null;
    const text = input?.value.trim() ?? '';
    if (!text) return;
    if (input) input.value = '';
    this.toggleAskPopover(false);
    await this.handlePromptAgent(text);
  }

  private async createPresetArtboard(presetKey: string): Promise<void> {
    const key = presetKey as keyof typeof EMPTY_ARTBOARD_PRESETS;
    const spec = EMPTY_ARTBOARD_PRESETS[key];
    if (!spec) return;

    const existingCount = Object.keys(this.manifest.boards).length;
    const boardId = `${spec.preset}-${existingCount + 1}`;
    const label = `${String(existingCount + 1).padStart(2, '0')} ${spec.label.replace(/^\d+\s+/, '')}`;
    const html = spec.html.replace(spec.label, label);
    const contentHash = fnv1aHash32(html);
    const x = 80 + existingCount * (spec.width + 80);
    const y = 80;

    if (this.bridge.isConnected()) {
      try {
        await this.scheduler.schedule('write', () =>
          this.bridge.upsertBoard({
            id: boardId,
            title: label,
            html,
            platform: spec.platform,
            width: spec.width,
            height: spec.height,
            x,
            y,
            workspaceRoot: this.activeWorkspaceRoot,
          }),
        );
      } catch {
        // Optimistic local mount still proceeds cleanly below
      }
    }

    const created: BoardManifestItem = {
      id: boardId,
      label,
      file: `boards/${boardId}.html`,
      platform: spec.platform,
      renderMode: 'shadow-static',
      x,
      y,
      w: spec.width,
      h: spec.height,
      contentHash,
      dominantBg: spec.dominantBg,
      status: 'draft',
    };
    this.manifest.boards[boardId] = created;
    this.htmlCache.set(boardId, { html, css: '', contentHash });

    this.toggleLibraryView(false);
    this.syncEmptyCanvasState();
    this.rebuildSpatialIndices();
    this.fitAllBoards();
    this.selectBoard(boardId, null);
    this.syncLibraryData();
    this.showToast(`Created ${label} (${spec.width}×${spec.height})`);
  }

  private ingestToolResult(result: ToolCallResult): void {
    const sc = result.structuredContent;
    if (!sc || typeof sc !== 'object') return;

    const incomingManifest = (sc.manifest ?? sc) as Partial<CanvasManifestPayload>;
    if (!incomingManifest.boards || typeof incomingManifest.boards !== 'object') return;
    if (typeof sc.workspaceRoot === 'string') {
      this.activeWorkspaceRoot = sc.workspaceRoot;
    }

    const prevBoards = this.manifest.boards;
    this.manifest = {
      schemaVersion: incomingManifest.schemaVersion === 2 ? 2 : 1,
      projectId: incomingManifest.projectId,
      title: incomingManifest.title,
      rev: typeof incomingManifest.rev === 'number' ? incomingManifest.rev : this.manifest.rev,
      tokensHash: incomingManifest.tokensHash,
      tweaksHash: incomingManifest.tweaksHash,
      activePacks: Array.isArray(incomingManifest.activePacks) ? incomingManifest.activePacks : [],
      defaultCamera: incomingManifest.defaultCamera,
      sections: incomingManifest.sections ?? {},
      boards: incomingManifest.boards,
      edges: incomingManifest.edges ?? {},
    };
    this.persistence.setRev(this.manifest.rev);

    if (typeof sc.tokensCss === 'string') {
      this.tokensCss = sc.tokensCss;
    }
    if (typeof sc.packCss === 'string') {
      this.packCss = sc.packCss;
    }
    if (Array.isArray(sc.tweaks)) {
      this.tweaksControls = sc.tweaks as TweakControlSpec[];
      this.renderTweaksPanel();
    } else if (sc.tweaks && typeof sc.tweaks === 'object' && Array.isArray((sc.tweaks as { controls?: unknown[] }).controls)) {
      this.tweaksControls = (sc.tweaks as { controls: TweakControlSpec[] }).controls;
      this.renderTweaksPanel();
    }
    if (sc.comments && typeof sc.comments === 'object') {
      const threads = (sc.comments as { threads?: Record<string, CommentThreadRecord> }).threads ?? sc.comments;
      this.comments.clear();
      for (const [id, thread] of Object.entries(threads as Record<string, CommentThreadRecord>)) {
        if (thread && typeof thread === 'object' && thread.anchor) {
          this.comments.set(id, thread);
        }
      }
    }

    // Reconcile externally agent-modified boards (stale undo safety + cache invalidation)
    for (const [boardId, nextBoard] of Object.entries(this.manifest.boards)) {
      const oldBoard = prevBoards[boardId];
      if (oldBoard && oldBoard.contentHash !== nextBoard.contentHash) {
        this.undoRedo.markBoardExternallyModified(boardId, nextBoard.contentHash);
        this.htmlCache.delete(boardId);
        if (this.mountedBoards.has(boardId)) {
          void this.fetchBoardsBatch([boardId]);
        }
      }
    }

    // Auto-select flow mode based on board count
    const boardCount = Object.keys(this.manifest.boards).length;
    if (boardCount > 25 && this.flowMode === 'all') {
      this.flowMode = 'focus';
      const sel = document.getElementById('select-flow-mode') as HTMLSelectElement | null;
      if (sel) sel.value = 'focus';
    }

    this.rebuildSpatialIndices();
    this.syncPackSelect();
    this.syncEmptyCanvasState();
    if (Object.keys(prevBoards).length === 0 && boardCount > 0) {
      this.fitAllBoards();
    }
    this.renderLayersTree();
    this.renderDesignInspector();
    this.syncLibraryData();
    this.updateSyncPill('saved');
    this.needsSpatialSync = true;
    this.needsRender = true;
  }

  private toggleLibraryView(open: boolean): void {
    this.libraryView?.setVisible(open);
    const appEl = document.getElementById('app');
    if (appEl) appEl.dataset.view = open ? 'library' : 'canvas';
    const libBtn = document.getElementById('btn-toggle-library');
    if (libBtn) libBtn.dataset.active = String(open);
    const canvasBtn = document.getElementById('btn-canvas-tab');
    if (canvasBtn) canvasBtn.dataset.active = String(!open);
    if (open) {
      this.syncLibraryData();
      void this.refreshProjectsList();
    } else {
      this.handleResize();
    }
  }

  private syncLibraryData(): void {
    if (!this.libraryView) return;
    const commentCounts = new Map<string, number>();
    for (const c of this.comments.values()) {
      if (!c.resolved) {
        const bid = c.anchor.boardId;
        commentCounts.set(bid, (commentCounts.get(bid) ?? 0) + 1);
      }
    }
    const cards: LibraryBoardCard[] = Object.values(this.manifest.boards).map((b) => {
      const status = normalizeBoardStatus(b.status);
      const approvedModified =
        status === 'approved' &&
        Boolean(b.approval?.approvedContentHash && b.approval.approvedContentHash !== b.contentHash);
      return {
        id: b.id,
        label: b.label,
        platform: b.platform,
        status,
        tags: Array.isArray(b.tags) ? b.tags : [],
        sectionId: b.sectionId,
        sectionTitle: b.sectionId ? this.manifest.sections?.[b.sectionId]?.title : undefined,
        commentCount: commentCounts.get(b.id) ?? 0,
        dominantBg: b.dominantBg || '#FFFFFF',
        contentHash: b.contentHash,
        w: b.w,
        h: b.h,
        approvedModified,
      };
    });
    this.libraryView.setData(cards, Object.values(this.manifest.edges));
  }

  private async refreshProjectsList(): Promise<void> {
    if (!this.bridge.isConnected() || !this.libraryView) return;
    try {
      const res = await this.scheduler.schedule('inspect', () =>
        this.bridge.callServerTool('design_app_list_projects', {
          ...(this.activeWorkspaceRoot ? { workspaceRoot: this.activeWorkspaceRoot } : {}),
        }),
      );
      const sc = res.structuredContent as
        | { projects?: Array<Record<string, unknown>>; activeProject?: string }
        | undefined;
      if (Array.isArray(sc?.projects)) {
        const normalized = sc.projects.map(normalizeServerProjectSummary);
        this.libraryView.setProjects(normalized, sc.activeProject);
      }
    } catch {
      // Optional multi-project discovery
    }
  }

  private async switchToProject(project: ProjectSummaryItem): Promise<void> {
    if (!this.bridge.isConnected()) return;
    this.activeWorkspaceRoot = project.rootPath;
    try {
      const res = await this.scheduler.schedule('inspect', () =>
        this.bridge.callServerTool('design_open_canvas', { workspaceRoot: project.rootPath }),
      );
      this.ingestToolResult(res);
      this.showToast(`Switched project: ${project.title}`);
    } catch {
      this.showToast(`Could not switch to ${project.title}`);
    }
  }

  private async openDiffModal(params: {
    mode: 'git' | 'boards' | 'live';
    boardId: string;
    compareBoardId?: string;
    gitRef?: string;
  }): Promise<void> {
    if (!this.diffView) return;
    const baseBoard = this.manifest.boards[params.boardId];
    if (!baseBoard) {
      this.showToast('Select a board first to open Diff');
      return;
    }

    if (this.bridge.isConnected()) {
      try {
        const res = await this.scheduler.schedule('inspect', () =>
          this.bridge.callServerTool('design_app_get_diff_pair', {
            ...(this.activeWorkspaceRoot ? { workspaceRoot: this.activeWorkspaceRoot } : {}),
            mode: params.mode,
            boardId: params.boardId,
            compareBoardId: params.compareBoardId,
            gitRef: params.gitRef ?? 'HEAD',
          }),
        );
        const sc = res.structuredContent as Record<string, unknown> | undefined;
        if (sc) {
          const payload = normalizeServerDiffPair(sc, {
            mode: params.mode,
            leftLabel: params.gitRef ?? baseBoard.label,
            rightLabel: params.compareBoardId
              ? (this.manifest.boards[params.compareBoardId]?.label ?? baseBoard.label)
              : `${baseBoard.label} (Working)`,
            boardWidth: baseBoard.w,
            boardHeight: baseBoard.h,
          });
          this.diffView.open(payload);
          return;
        }
      } catch {
        // Fallback to local cached HTML below
      }
    }

    const leftCached = this.htmlCache.get(params.boardId);
    const rightId = params.compareBoardId ?? params.boardId;
    const rightCached = this.htmlCache.get(rightId);
    this.diffView.open({
      mode: params.mode,
      leftLabel: baseBoard.label,
      rightLabel: this.manifest.boards[rightId]?.label ?? `${baseBoard.label} (Current)`,
      leftHtml: leftCached?.html,
      rightHtml: rightCached?.html,
      leftCss: leftCached?.css,
      rightCss: rightCached?.css,
      boardWidth: baseBoard.w,
      boardHeight: baseBoard.h,
    });
  }

  private async triggerBranchBoard(board: BoardManifestItem): Promise<void> {
    const newId = `${board.id}_v2_${Date.now().toString(36).slice(-3)}`;
    if (this.bridge.isConnected()) {
      try {
        const res = await this.scheduler.schedule('write', () =>
          this.bridge.callServerTool('design_branch_board', {
            ...(this.activeWorkspaceRoot ? { workspaceRoot: this.activeWorkspaceRoot } : {}),
            sourceBoardId: board.id,
            newId,
            label: `${board.label} (Draft)`,
          }),
        );
        if (!res.isError) {
          this.showToast(`Branched draft copy: ${newId}`);
          const refreshed = await this.scheduler.schedule('inspect', () =>
            this.bridge.callServerTool('design_open_canvas', {
              ...(this.activeWorkspaceRoot ? { workspaceRoot: this.activeWorkspaceRoot } : {}),
            }),
          );
          this.ingestToolResult(refreshed);
          this.selectBoard(newId, null);
          return;
        }
      } catch {
        // Tool may be model-only in some host policies -> prompt via sendMessage
      }
      if (this.bridge.getHostCapabilities().message) {
        await this.bridge.sendMessage(
          `Branch approved board "${board.id}" (${board.label}) into a new editable draft using design_branch_board.`,
        );
        this.showToast('Requested branch copy in conversation');
        return;
      }
    }
    this.showToast('Run design_branch_board to create an editable draft copy');
  }

  private async bulkSetBoardStatus(boardIds: string[], status: BoardLifecycleStatus): Promise<void> {
    const ops: DesignOp[] = [];
    for (const id of boardIds) {
      const b = this.manifest.boards[id];
      if (!b) continue;
      const prev = normalizeBoardStatus(b.status);
      b.status = status;
      ops.push({
        opId: createOpId('st'),
        type: 'board.setStatus',
        boardId: id,
        payload: { status },
        inverse: { status: prev },
      });
    }
    if (ops.length > 0) {
      this.persistence.enqueue(ops, 'immediate');
      this.syncLibraryData();
      this.renderDesignInspector();
      this.needsRender = true;
      this.showToast(`Updated ${ops.length} board(s) -> ${status}`);
    }
  }

  private requestBulkExport(boardIds: string[], format: string): void {
    if (this.bridge.getHostCapabilities().message) {
      void this.bridge.sendMessage(
        `Export boards [${boardIds.join(', ')}] as ${format} via design_export.`,
      );
      this.showToast(`Requested ${format} export for ${boardIds.length} boards`);
    } else {
      this.showToast(`Selected ${boardIds.length} boards — run design_export(format="${format}")`);
    }
  }

  private async handleExportSelection(format: string): Promise<void> {
    const isClaudeFormat = format.startsWith('claude-');
    if (this.bridge.isConnected()) {
      try {
        this.showToast(`Exporting ${format}…`);
        const res = await this.scheduler.schedule('inspect', () =>
          this.bridge.callServerTool('design_export', {
            format,
            ...(this.activeWorkspaceRoot ? { workspaceRoot: this.activeWorkspaceRoot } : {}),
            ...(isClaudeFormat ? { privacyMode: 'block' } : {}),
          }),
        );
        const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
        if (res.isError || sc.ok === false) {
          const code = String(sc.code ?? '');
          const errText = String(sc.error ?? res.content?.[0]?.text ?? 'Export failed');
          if (code === 'ERR_PRIVACY_BLOCKED' || /privacy|ERR_PRIVACY_BLOCKED/i.test(errText)) {
            this.showToast('Export blocked by privacy scan — scrub sensitive data or use privacyMode="redact"');
          } else {
            this.showToast(`Export failed: ${errText.slice(0, 80)}`);
          }
          return;
        }
        const outPath = typeof sc.outputPath === 'string' ? sc.outputPath : '';
        this.showToast(outPath ? `Exported ${format} → ${outPath}` : `Exported ${format}`);
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/ERR_PRIVACY_BLOCKED|privacy/i.test(msg)) {
          this.showToast('Export blocked by privacy scan — scrub sensitive data or use privacyMode="redact"');
          return;
        }
        // Fall through to chat prompt when tool isn't directly callable
      }
    }

    if (this.bridge.canSendMessage()) {
      await this.bridge.sendMessage(`Export the current design workspace as ${format}.`);
      this.showToast(`Requested ${format} export`);
    } else {
      this.showToast(`Run design_export(format="${format}") in conversation`);
    }
  }

  private startRevisionPoller(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = setInterval(() => {
      if (!this.bridge.isConnected() || this.persistence.getPendingCount() > 0) return;
      void this.scheduler
        .schedule('inspect', () =>
          this.bridge.callServerTool('design_app_poll_revision', {
            sinceRev: this.persistence.getRev(),
          }),
        )
        .then((res) => {
          const sc = res.structuredContent as
            | { changed?: boolean; rev?: number; manifest?: CanvasManifestPayload }
            | undefined;
          if (sc?.changed && sc.manifest) {
            this.ingestToolResult(res);
          }
        })
        .catch(() => {
          // Non-fatal background poll ignore
        });
    }, 3000);
  }

  private async dispatchApplyOps(baseRev: number, ops: DesignOp[]): Promise<ApplyOpsResponse> {
    if (!this.bridge.isConnected()) {
      return { rev: baseRev + 1 };
    }
    const wireOps = ops.map(toServerApplyOp);
    const res = await this.scheduler.schedule('write', () =>
      this.bridge.callServerTool('design_app_apply_ops', {
        baseRev,
        ops: wireOps,
      }),
    );
    const sc = (res.structuredContent ?? {}) as {
      ok?: boolean;
      rev?: number;
      boardHashes?: Record<string, string>;
      conflict?: unknown;
    };
    if (sc.boardHashes) {
      for (const [bid, hash] of Object.entries(sc.boardHashes)) {
        const b = this.manifest.boards[bid];
        if (b) b.contentHash = hash;
      }
    }
    return {
      rev: typeof sc.rev === 'number' ? sc.rev : baseRev + 1,
      updatedHashes: sc.boardHashes,
      conflict: Boolean(sc.conflict),
    };
  }

  private async fetchBoardsBatch(boardIds: string[]): Promise<void> {
    const needed = boardIds.filter((id) => !this.fetchingBoards.has(id));
    if (needed.length === 0 || !this.bridge.isConnected()) return;

    for (const id of needed) this.fetchingBoards.add(id);

    try {
      const res = await this.scheduler.schedule(
        'hydrate',
        () => this.bridge.callServerTool('design_app_get_boards', { boardIds: needed }),
        `boards:${needed.join(',')}`,
      );
      const sc = res.structuredContent as
        | {
            boards?: Record<
              string,
              { html?: string; css?: string; contentHash?: string; sceneJson?: Scene3DSpec }
            >;
          }
        | undefined;
      if (sc?.boards) {
        for (const [id, data] of Object.entries(sc.boards)) {
          this.htmlCache.set(id, {
            html: data.html ?? '',
            css: data.css ?? '',
            contentHash: data.contentHash ?? this.manifest.boards[id]?.contentHash ?? '',
            sceneJson: data.sceneJson,
          });
          if (data.sceneJson) {
            const b = this.manifest.boards[id];
            if (b) this.threePlane.upsertBoard(id, { x: b.x, y: b.y, w: b.w, h: b.h }, data.sceneJson);
          }
          if (!this.pendingHydrateQueue.includes(id)) {
            this.pendingHydrateQueue.push(id);
          }
        }
        this.needsSpatialSync = true;
        this.needsRender = true;
      }
    } catch {
      // Transient fetch abort on close/reload
    } finally {
      for (const id of needed) this.fetchingBoards.delete(id);
    }
  }

  private async fetchSnapshotsBatch(boardIds: string[]): Promise<void> {
    const needed = boardIds.filter((id) => !this.fetchingSnapshots.has(id)).slice(0, 8);
    if (needed.length === 0 || !this.bridge.isConnected()) return;

    for (const id of needed) this.fetchingSnapshots.add(id);

    try {
      const res = await this.scheduler.schedule(
        'snapshot',
        () =>
          this.bridge.callServerTool('design_app_get_snapshots', {
            boardIds: needed,
            maxWidth: 420,
          }),
        `snaps:${needed.join(',')}`,
      );
      const sc = res.structuredContent as
        | { snapshots?: Record<string, { mime?: string; base64?: string; hash?: string }> }
        | undefined;
      if (sc?.snapshots && typeof createImageBitmap === 'function') {
        for (const [id, snap] of Object.entries(sc.snapshots)) {
          if (!snap.base64) continue;
          const bytes = Uint8Array.from(atob(snap.base64), (c) => c.charCodeAt(0));
          const blob = new Blob([bytes], { type: snap.mime || 'image/webp' });
          const bmp = await createImageBitmap(blob);
          this.bitmapCache.set(id, snap.hash ?? this.manifest.boards[id]?.contentHash ?? '', bmp);
        }
        this.needsRender = true;
      }
    } catch {
      // Non-fatal snapshot miss; falls back to LOD0 micro-card
    } finally {
      for (const id of needed) this.fetchingSnapshots.delete(id);
    }
  }

  // --------------------------------------------------------------------------
  // Spatial Index & 4-Tier LOD Reconciliation
  // --------------------------------------------------------------------------

  private rebuildSpatialIndices(): void {
    const entries: BoardSpatialEntry[] = [];
    const rectMap = new Map<string, Rect2D>();

    for (const board of Object.values(this.manifest.boards)) {
      if (board.hidden) continue;
      entries.push({
        id: board.id,
        label: board.label,
        x: board.x,
        y: board.y,
        w: board.w,
        h: board.h,
        minX: board.x,
        minY: board.y,
        maxX: board.x + board.w,
        maxY: board.y + board.h,
        platform: board.platform,
        dominantBg: board.dominantBg || '#FFFFFF',
        contentHash: board.contentHash,
        hasWebGL: board.renderMode === 'webgl-3d' || board.platform === '3d',
        hidden: board.hidden,
        locked: board.locked,
      });
      rectMap.set(board.id, { x: board.x, y: board.y, w: board.w, h: board.h });
    }

    this.boardTree.bulkLoad(entries);
    this.edgeTree = buildFlowEdgeIndex(
      Object.values(this.manifest.edges),
      rectMap,
      (boardId, ueId) => this.resolveHotspotWorldPort(boardId, ueId),
    );
  }

  private resolveHotspotWorldPort(boardId: string, ueId: string): Point2D | null {
    const board = this.manifest.boards[boardId];
    const mounted = this.mountedBoards.get(boardId);
    if (!board || !mounted) return null;
    const local = mounted.localRectsByUeId.get(ueId);
    if (!local) return null;
    return {
      x: board.x + local.x + local.w,
      y: board.y + local.y + local.h * 0.5,
    };
  }

  private syncSpatialAndLod(nowMs: number): void {
    const frustums = computeCullingFrustums(this.camera.state, this.viewportSize, {
      vx: this.camera.vx,
      vy: this.camera.vy,
    });
    const visibleBoards = this.boardTree.queryViewport(frustums.visible);
    const prefetchBoards = this.boardTree.queryViewport(frustums.prefetch);

    const visibleIds = new Set<string>(visibleBoards.map((b) => b.id));
    const prefetchIds = new Set<string>(prefetchBoards.map((b) => b.id));
    const desiredLod2Ids = new Set<string>();
    const snapshotRequests: string[] = [];
    const boardCenters = new Map<string, Point2D>();

    for (let i = 0; i < prefetchBoards.length; i++) {
      const b = prefetchBoards[i];
      if (!b) continue;
      boardCenters.set(b.id, { x: b.x + b.w * 0.5, y: b.y + b.h * 0.5 });

      const prevTier = this.boardTiers.get(b.id) ?? 'culled';
      const screenW = b.w * this.camera.state.z;
      const nextTier = evaluateBoardLodTier(
        screenW,
        prevTier,
        visibleIds.has(b.id),
        b.id === this.selectedBoardId,
        this.camera.isGesturing,
      );
      this.boardTiers.set(b.id, nextTier);

      if (nextTier === 'lod2') {
        desiredLod2Ids.add(b.id);
      } else if (nextTier === 'lod1' && !this.bitmapCache.get(b.id, b.contentHash)) {
        snapshotRequests.push(b.id);
      }
    }

    // Mark boards outside prefetch as culled
    for (const id of Array.from(this.boardTiers.keys())) {
      if (!prefetchIds.has(id)) {
        this.boardTiers.set(id, 'culled');
      }
    }

    const pinnedIds = new Set<string>();
    if (this.selectedBoardId) pinnedIds.add(this.selectedBoardId);

    const plan = this.hydrationPool.reconcile({
      desiredLod2Ids,
      prefetchIds,
      pinnedIds,
      boardCenters,
      viewportCenter: frustums.viewportCenterWorld,
      nowMs,
    });

    for (const id of plan.toUnmount) {
      this.unmountBoardShadowDom(id);
    }
    for (const id of plan.toDemoteToLod1) {
      this.unmountBoardShadowDom(id);
      this.boardTiers.set(id, 'lod1');
    }

    const needFetch: string[] = [];
    for (const id of plan.toHydrate) {
      if (this.htmlCache.has(id)) {
        if (!this.pendingHydrateQueue.includes(id)) {
          this.pendingHydrateQueue.push(id);
        }
      } else {
        needFetch.push(id);
      }
    }

    if (needFetch.length > 0) {
      void this.fetchBoardsBatch(needFetch.slice(0, 6));
    }
    if (snapshotRequests.length > 0 && !this.camera.isGesturing) {
      void this.fetchSnapshotsBatch(snapshotRequests);
    }

    this.hudStatsEl.textContent =
      `${this.boardTree.size()} boards · ${this.hydrationPool.getLiveCount()} live · ${Math.round(this.camera.state.z * 100)}%`;
  }

  // --------------------------------------------------------------------------
  // Shadow DOM Hydration (6-Layer CSS Cascade + Single-Pass Layer Extractor)
  // --------------------------------------------------------------------------

  private drainHydrationQueueWithinBudget(nowMs: number): void {
    if (this.camera.isGesturing || this.pendingHydrateQueue.length === 0) return;
    const deadline = performance.now() + DEFAULT_HYDRATION_BUDGET.hydrateFrameBudgetMs;

    while (this.pendingHydrateQueue.length > 0 && performance.now() < deadline) {
      const boardId = this.pendingHydrateQueue.shift();
      if (!boardId) break;
      const board = this.manifest.boards[boardId];
      const cached = this.htmlCache.get(boardId);
      if (!board || !cached) continue;
      if (this.boardTiers.get(boardId) !== 'lod2' && boardId !== this.selectedBoardId) continue;

      this.mountBoardShadowDom(board, cached, nowMs);
    }
  }

  private mountBoardShadowDom(board: BoardManifestItem, cached: CachedBoardHtml, nowMs: number): void {
    const existing = this.mountedBoards.get(board.id);
    if (existing && existing.contentHash === cached.contentHash) {
      this.hydrationPool.touch(board.id, nowMs);
      return;
    }

    if (existing) {
      existing.hostEl.remove();
      this.mountedBoards.delete(board.id);
    }

    const hostEl = document.createElement('div');
    hostEl.className = 'artboard-host';
    hostEl.dataset.boardId = board.id;
    hostEl.setAttribute('data-surface-mode', this.surfaceMode);
    hostEl.style.width = `${board.w}px`;
    hostEl.style.height = `${board.h}px`;
    hostEl.style.transform = `translate3d(${board.x}px, ${board.y}px, 0)`;

    const shadow = hostEl.attachShadow({ mode: 'open' });

    // 6-layer CSS cascade via adoptedStyleSheets when supported, with inline <style> fallback
    const cascadeHeader = '@layer tokens, pack, starter, board, overrides, tweaks;';
    const tweaksCss = formatTweaksCssBlock(this.tweaksControls);
    const overridesMap = this.localOverrides.get(board.id) ?? new Map<string, Record<string, string>>();
    const overridesCss = formatOverrideCssBlock(overridesMap);

    const baseCss = [
      cascadeHeader,
      `:host { display: block; width: 100%; height: 100%; container-type: inline-size; position: relative; }`,
      this.tokensCss,
      this.packCss,
      cached.css ? `@layer board {\n${cached.css}\n}` : '',
      tweaksCss,
    ]
      .filter(Boolean)
      .join('\n');

    let usedAdopted = false;
    try {
      if ('adoptedStyleSheets' in shadow && typeof CSSStyleSheet === 'function') {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(baseCss);
        shadow.adoptedStyleSheets = [sheet];
        usedAdopted = true;
      }
    } catch {
      usedAdopted = false;
    }

    if (!usedAdopted) {
      const styleEl = document.createElement('style');
      styleEl.textContent = baseCss;
      shadow.appendChild(styleEl);
    }

    const contentWrap = document.createElement('div');
    contentWrap.style.cssText = 'width:100%;height:100%;position:relative;';
    contentWrap.innerHTML = cached.html;
    shadow.appendChild(contentWrap);

    const overridesStyleEl = document.createElement('style');
    overridesStyleEl.id = 'ue-overrides';
    overridesStyleEl.textContent = overridesCss;
    shadow.appendChild(overridesStyleEl);

    this.worldLayerEl.appendChild(hostEl);

    const { layers, localRectsByUeId, domNodeCount } = this.extractLayersSinglePass(board, hostEl, shadow);
    this.mountedBoards.set(board.id, {
      boardId: board.id,
      hostEl,
      shadow,
      overridesStyleEl,
      contentHash: cached.contentHash,
      domNodeCount,
      layers,
      localRectsByUeId,
    });
    this.hydrationPool.recordMounted(board.id, domNodeCount, cached.contentHash, nowMs);

    if (board.id === this.selectedBoardId) {
      this.renderLayersTree();
      this.renderDesignInspector();
    }
    this.needsRender = true;
  }

  private unmountBoardShadowDom(boardId: string): void {
    const mounted = this.mountedBoards.get(boardId);
    if (!mounted) return;
    mounted.hostEl.remove();
    this.mountedBoards.delete(boardId);
    this.hydrationPool.recordUnmounted(boardId);
  }

  /**
   * Single-pass Shadow DOM projection extractor: measures `localRect` ONCE on hydration
   * so pan/zoom NEVER triggers `getBoundingClientRect()` reflows.
   */
  private extractLayersSinglePass(
    board: BoardManifestItem,
    hostEl: HTMLElement,
    shadow: ShadowRoot,
  ): {
    layers: LayerNodeSummary[];
    localRectsByUeId: Map<string, Rect2D>;
    domNodeCount: number;
  } {
    const hostRect = hostEl.getBoundingClientRect();
    const z = Math.max(0.001, this.camera.state.z);
    const layers: LayerNodeSummary[] = [];
    const localRectsByUeId = new Map<string, Rect2D>();
    let domNodeCount = 0;

    const walk = (el: Element, depth: number, pathPrefix: string, idx: number): void => {
      domNodeCount++;
      const tag = el.tagName.toLowerCase();
      if (tag === 'style' || tag === 'script' || tag === 'link' || tag === 'meta' || tag === 'template') {
        return;
      }

      const astPath = pathPrefix ? `${pathPrefix}/${tag}[${idx}]` : `${tag}[${idx}]`;
      const isChrome = el.getAttribute('data-ue-chrome') === 'true';
      let ueId = el.getAttribute('data-ue-id');
      if (!ueId) {
        ueId = `tmp_${fnv1aHash32(`${board.id}:${astPath}`).slice(0, 6)}`;
        el.setAttribute('data-ue-id', ueId);
      }

      const cs = window.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const localRect: Rect2D = {
        x: (r.left - hostRect.left) / z,
        y: (r.top - hostRect.top) / z,
        w: r.width / z,
        h: r.height / z,
      };
      localRectsByUeId.set(ueId, localRect);

      const kind = classifyLayerKind(el, tag, cs);
      const isPassThrough =
        !this.showRawDom &&
        tag === 'div' &&
        kind === 'frame' &&
        !el.getAttribute('data-ue-name') &&
        cs.backgroundColor === 'rgba(0, 0, 0, 0)' &&
        cs.borderWidth === '0px' &&
        el.children.length === 1;

      if (!isPassThrough && !isChrome) {
        layers.push({
          ueId,
          boardId: board.id,
          tag,
          name: deriveLayerName(el, tag),
          kind,
          depth,
          localRect,
          visible: cs.display !== 'none' && cs.visibility !== 'hidden',
          astPath,
        });
      }

      if (tag === 'svg' && !this.showRawDom) return;
      const children = el.children;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (child) walk(child, isPassThrough ? depth : depth + 1, astPath, i);
      }
    };

    const rootWrap = shadow.querySelector('div');
    if (rootWrap) {
      const kids = rootWrap.children;
      for (let i = 0; i < kids.length; i++) {
        const child = kids[i];
        if (child) walk(child, 1, '', i);
      }
    }

    return { layers, localRectsByUeId, domNodeCount };
  }

  // --------------------------------------------------------------------------
  // 4-Plane Render Loop (Read-Free Hot Path during Pan/Zoom)
  // --------------------------------------------------------------------------

  private startFrameLoop(): void {
    const tick = (nowMs: number) => {
      const dtMs = this.lastFrameMs > 0 ? nowMs - this.lastFrameMs : 16.67;
      this.lastFrameMs = nowMs;

      const camStep = this.camera.tick(nowMs, dtMs, this.dpr);
      if (camStep.changed) {
        this.needsRender = true;
        this.needsSpatialSync = true;
      }
      if (camStep.justSettled && this.bridge.isConnected()) {
        // Persist local camera into gitignored `.design/.local/session.json` via `camera.set`
        this.persistence.enqueue(
          [
            {
              opId: createOpId('cam'),
              type: 'camera.set',
              payload: { camera: { ...this.camera.state } },
              inverse: { camera: { ...this.camera.state } },
            },
          ],
          'debounced',
        );
      }

      if (this.needsSpatialSync) {
        this.syncSpatialAndLod(nowMs);
        this.needsSpatialSync = false;
      }

      if (this.needsRender) {
        this.renderAllPlanes(dtMs / 1000);
        this.needsRender = false;
      }

      // Time-sliced Shadow DOM hydration (only when camera settled)
      this.drainHydrationQueueWithinBudget(nowMs);

      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  private renderAllPlanes(dtSec: number): void {
    const cam = this.camera.state;
    const { transform, willChange } = formatWorldLayerTransform(cam, this.camera.isGesturing);
    this.worldLayerEl.style.willChange = willChange;
    this.worldLayerEl.style.transform = transform;

    const frustums = computeCullingFrustums(cam, this.viewportSize, {
      vx: this.camera.vx,
      vy: this.camera.vy,
    });
    const visibleBoards = this.boardTree.queryViewport(frustums.visible);

    const journey =
      this.flowMode === 'journey' && this.selectedBoardId
        ? computeJourneySubgraph(this.selectedBoardId, Object.values(this.manifest.edges))
        : null;

    const visibleEdges = selectVisibleFlowEdges({
      edgeTree: this.edgeTree,
      visibleWorldAABB: frustums.visible,
      mode: this.flowMode,
      boardCount: this.boardTree.size(),
      zoom: cam.z,
      selectedBoardId: this.selectedBoardId,
      journeyEdgeIds: journey ? journey.edgeIds : null,
    });

    const useFastCanvasFlows = this.camera.isGesturing || visibleEdges.length > 120;

    // Plane 0: Grid + LOD0 micro-cards + LOD1 snapshots + optional fast Canvas2D flows
    this.renderPlane0Canvas(visibleBoards, useFastCanvasFlows ? visibleEdges : []);

    // Plane 2: Single shared scissored WebGL 3D stage
    this.threePlane.renderFrame(cam, dtSec);

    // Plane 3a: Crisp screen-space SVG flow layer
    if (useFastCanvasFlows) {
      if (this.flowSvgEl.childNodes.length > 0) this.flowSvgEl.replaceChildren();
    } else {
      renderFlowSvg(this.flowSvgEl, visibleEdges, cam);
    }

    // Plane 3b: Screen-space selection box, resize handles, spacing redlines, comment pins
    this.renderScreenOverlay();
  }

  private renderPlane0Canvas(
    visibleBoards: readonly BoardSpatialEntry[],
    fastFlows: ReturnType<typeof selectVisibleFlowEdges>,
  ): void {
    const ctx = this.gridCtx;
    if (!ctx) return;

    const w = this.viewportSize.w;
    const h = this.viewportSize.h;
    const cam = this.camera.state;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // When boards exist, draw zoom-adaptive dot grid (empty canvas uses CSS #viewport 24px dot grid cleanly)
    if (this.boardTree.size() > 0) {
      const rawStep = 24 * cam.z;
      const step = rawStep < 12 ? rawStep * 4 : rawStep < 24 ? rawStep * 2 : rawStep;
      if (step >= 10) {
        const startX = ((cam.tx % step) + step) % step;
        const startY = ((cam.ty % step) + step) % step;
        ctx.fillStyle = this.surfaceMode === 'dark' ? 'rgba(255,255,255,0.065)' : 'rgba(0,0,0,0.06)';
        for (let gx = startX; gx < w; gx += step) {
          for (let gy = startY; gy < h; gy += step) {
            ctx.fillRect(Math.round(gx), Math.round(gy), 1, 1);
          }
        }
      }
    }

    // Draw LOD0 micro-cards and LOD1 cached bitmap snapshots for non-hydrated boards
    for (let i = 0; i < visibleBoards.length; i++) {
      const b = visibleBoards[i];
      if (!b || this.mountedBoards.has(b.id)) continue;

      const s = projectWorldRectToScreen({ x: b.x, y: b.y, w: b.w, h: b.h }, cam);
      const bmp = this.bitmapCache.get(b.id, b.contentHash);

      if (bmp && s.w >= 56) {
        ctx.drawImage(bmp, s.x, s.y, s.w, s.h);
      } else {
        // LOD0 micro-card placeholder
        ctx.fillStyle = b.dominantBg || '#FFFFFF';
        ctx.fillRect(s.x, s.y, s.w, s.h);
        if (s.w >= 28) {
          ctx.fillStyle = 'rgba(20,20,19,0.08)';
          ctx.fillRect(s.x + s.w * 0.08, s.y + s.h * 0.06, s.w * 0.55, Math.max(3, s.h * 0.04));
          ctx.fillRect(s.x + s.w * 0.08, s.y + s.h * 0.14, s.w * 0.84, Math.max(2, s.h * 0.025));
        }
      }

      ctx.strokeStyle = this.surfaceMode === 'dark' ? 'rgba(255,255,255,0.16)' : 'rgba(20,20,19,0.16)';
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(s.x) + 0.5, Math.round(s.y) + 0.5, Math.round(s.w), Math.round(s.h));

      if (s.w >= 44) {
        const boardMeta = this.manifest.boards[b.id];
        const status = normalizeBoardStatus(boardMeta?.status);
        const dotColor =
          status === 'approved'
            ? '#5B7A4B'
            : status === 'in-review'
              ? '#B45309'
              : status === 'implemented'
                ? '#4338CA'
                : '#8C8B86';
        ctx.fillStyle = dotColor;
        ctx.beginPath();
        ctx.arc(s.x + 4, s.y - 10, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = this.surfaceMode === 'dark' ? '#A3A19A' : '#5C5B57';
        ctx.font = '600 11px system-ui, -apple-system, sans-serif';
        ctx.fillText(status === 'approved' ? `${b.label} 🔒` : b.label, s.x + 11, s.y - 6);
      }
    }

    if (fastFlows.length > 0) {
      drawFlowsOnCanvas2D(ctx, fastFlows, cam);
    }

    ctx.restore();
  }

  private renderScreenOverlay(): void {
    const cam = this.camera.state;
    const frag = document.createDocumentFragment();

    // Selected artboard or inner element outline + 8-pt resize handles
    if (this.selectedBoardId) {
      const board = this.manifest.boards[this.selectedBoardId];
      if (board) {
        let targetWorld: Rect2D = { x: board.x, y: board.y, w: board.w, h: board.h };
        let isElementSelection = false;

        if (this.selectedUeId) {
          const mounted = this.mountedBoards.get(board.id);
          const local = mounted?.localRectsByUeId.get(this.selectedUeId);
          if (local) {
            targetWorld = { x: board.x + local.x, y: board.y + local.y, w: local.w, h: local.h };
            isElementSelection = true;
          }
        }

        const s = projectWorldRectToScreen(targetWorld, cam);
        const box = document.createElement('div');
        box.className = 'sel-box';
        box.style.left = `${s.x}px`;
        box.style.top = `${s.y}px`;
        box.style.width = `${s.w}px`;
        box.style.height = `${s.h}px`;

        const status = normalizeBoardStatus(board.status);
        const isFrozen = isFrozenBoardStatus(status);
        const statusTag = status === 'approved' ? ' · Approved 🔒' : status !== 'draft' ? ` · ${status}` : '';
        const pill = document.createElement('div');
        pill.className = 'sel-label';
        pill.textContent = isElementSelection
          ? `${board.label} › ${this.selectedUeId} (${Math.round(targetWorld.w)}×${Math.round(targetWorld.h)})`
          : `${board.label}${statusTag} (${Math.round(board.w)}×${Math.round(board.h)})`;
        pill.dataset.dragBoardId = board.id;
        box.appendChild(pill);

        if (!isElementSelection && !board.locked && !isFrozen) {
          const handles: Array<{ id: string; lx: number; ly: number; cursor: string }> = [
            { id: 'nw', lx: 0, ly: 0, cursor: 'nwse-resize' },
            { id: 'n', lx: 0.5, ly: 0, cursor: 'ns-resize' },
            { id: 'ne', lx: 1, ly: 0, cursor: 'nesw-resize' },
            { id: 'e', lx: 1, ly: 0.5, cursor: 'ew-resize' },
            { id: 'se', lx: 1, ly: 1, cursor: 'nwse-resize' },
            { id: 's', lx: 0.5, ly: 1, cursor: 'ns-resize' },
            { id: 'sw', lx: 0, ly: 1, cursor: 'nesw-resize' },
            { id: 'w', lx: 0, ly: 0.5, cursor: 'ew-resize' },
          ];
          for (const h of handles) {
            const el = document.createElement('div');
            el.className = 'resize-handle';
            el.style.left = `${h.lx * 100}%`;
            el.style.top = `${h.ly * 100}%`;
            el.style.cursor = h.cursor;
            el.dataset.resizeHandle = h.id;
            el.dataset.resizeBoardId = board.id;
            box.appendChild(el);
          }
        }
        frag.appendChild(box);

        // Alt-hover spacing redline guides
        if (this.altKeyHeld && this.hoveredUeRectWorld) {
          const hs = projectWorldRectToScreen(this.hoveredUeRectWorld, cam);
          const dx = Math.round(
            Math.max(
              0,
              Math.max(
                this.hoveredUeRectWorld.x - (targetWorld.x + targetWorld.w),
                targetWorld.x - (this.hoveredUeRectWorld.x + this.hoveredUeRectWorld.w),
              ),
            ),
          );
          const dy = Math.round(
            Math.max(
              0,
              Math.max(
                this.hoveredUeRectWorld.y - (targetWorld.y + targetWorld.h),
                targetWorld.y - (this.hoveredUeRectWorld.y + this.hoveredUeRectWorld.h),
              ),
            ),
          );
          const badge = document.createElement('div');
          badge.style.cssText =
            `position:absolute;left:${(s.x + hs.x) * 0.5}px;top:${(s.y + hs.y) * 0.5}px;` +
            `background:#C2413B;color:#FFF;font-size:10px;padding:1px 5px;border-radius:4px;font-family:var(--ag-mono);`;
          badge.textContent = `${dx}px × ${dy}px`;
          frag.appendChild(badge);
        }
      }
    }

    // Comment pins
    let pinIdx = 1;
    for (const thread of this.comments.values()) {
      if (thread.resolved) continue;
      const board = this.manifest.boards[thread.anchor.boardId];
      if (!board) continue;
      const worldPt = {
        x: board.x + thread.relX * board.w,
        y: board.y + thread.relY * board.h,
      };
      const screenPt = worldToScreen(worldPt.x, worldPt.y, cam);
      if (
        screenPt.x < -24 ||
        screenPt.y < -24 ||
        screenPt.x > this.viewportSize.w + 24 ||
        screenPt.y > this.viewportSize.h + 24
      ) {
        continue;
      }
      const pin = document.createElement('div');
      pin.className = 'comment-pin';
      pin.style.left = `${screenPt.x}px`;
      pin.style.top = `${screenPt.y}px`;
      pin.title = `${thread.anchor.screenLabel}: ${thread.text}`;
      pin.textContent = String(pinIdx++);
      pin.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.showToast(`${thread.anchor.screenLabel}: ${thread.text}`);
      });
      frag.appendChild(pin);
    }

    this.overlayEl.replaceChildren(frag);
  }

  // --------------------------------------------------------------------------
  // Inspector Panels (Layer Tree, Auto-Layout Flexbox, Tweaks)
  // --------------------------------------------------------------------------

  private renderLayersTree(): void {
    const frag = document.createDocumentFragment();
    const boards = Object.values(this.manifest.boards);

    for (const board of boards) {
      const row = document.createElement('div');
      row.className = 'layer-row';
      row.dataset.selected = String(board.id === this.selectedBoardId && this.selectedUeId === null);
      row.innerHTML = `<span class="layer-kind">${board.platform}</span><span>${escapeHtml(board.label)}</span>`;
      row.addEventListener('click', () => {
        this.selectBoard(board.id, null);
        this.panToBoard(board);
      });
      frag.appendChild(row);

      if (board.id === this.selectedBoardId) {
        const mounted = this.mountedBoards.get(board.id);
        if (mounted) {
          for (const layer of mounted.layers) {
            const lRow = document.createElement('div');
            lRow.className = 'layer-row';
            lRow.style.paddingLeft = `${10 + layer.depth * 12}px`;
            lRow.dataset.selected = String(layer.ueId === this.selectedUeId);
            lRow.innerHTML = `<span class="layer-kind">${layer.kind}</span><span>${escapeHtml(layer.name)}</span>`;
            lRow.addEventListener('click', () => {
              this.selectBoard(board.id, layer.ueId);
            });
            frag.appendChild(lRow);
          }
        }
      }
    }

    this.layersTreeEl.replaceChildren(frag);
  }

  private renderDesignInspector(): void {
    this.inspectorDesignEl.replaceChildren();
    if (!this.selectedBoardId) {
      const empty = document.createElement('div');
      empty.style.cssText = 'color:var(--ag-ink-muted);padding:12px 4px;';
      empty.textContent = 'Select an artboard or element to inspect Auto-Layout, spacing, radius, and colors.';
      this.inspectorDesignEl.appendChild(empty);
      return;
    }

    const board = this.manifest.boards[this.selectedBoardId];
    if (!board) return;

    const boardStatus = normalizeBoardStatus(board.status);
    const isFrozen = isFrozenBoardStatus(boardStatus);
    const approvedModified =
      boardStatus === 'approved' &&
      Boolean(board.approval?.approvedContentHash && board.approval.approvedContentHash !== board.contentHash);

    // Lifecycle Status & Branch-on-Edit Header
    const lifeSec = document.createElement('div');
    lifeSec.className = 'prop-section';
    lifeSec.innerHTML = `<div class="prop-title">Lifecycle · ${formatStatusBadgeHtml(boardStatus, approvedModified)}</div>`;

    const statusSel = document.createElement('select');
    statusSel.className = 'prop-input';
    const statuses: BoardLifecycleStatus[] = ['draft', 'in-review', 'approved', 'implemented', 'archived'];
    for (const st of statuses) {
      const opt = document.createElement('option');
      opt.value = st;
      opt.textContent = st;
      opt.selected = st === boardStatus;
      statusSel.appendChild(opt);
    }
    statusSel.addEventListener('change', () => {
      void this.bulkSetBoardStatus([board.id], statusSel.value as BoardLifecycleStatus);
    });
    lifeSec.appendChild(statusSel);

    if (isFrozen) {
      const banner = document.createElement('div');
      banner.className = 'frozen-banner';
      banner.style.marginTop = '8px';
      banner.innerHTML = `<span><strong>Read-only (${boardStatus})</strong>: Direct edits are locked to protect sign-off.</span>`;
      const actions = document.createElement('div');
      actions.style.cssText = 'display:flex;gap:6px;';
      const branchBtn = document.createElement('button');
      branchBtn.className = 'tb-btn';
      branchBtn.dataset.active = 'true';
      branchBtn.textContent = 'Branch Copy';
      branchBtn.addEventListener('click', () => void this.triggerBranchBoard(board));
      const diffBtn = document.createElement('button');
      diffBtn.className = 'tb-btn';
      diffBtn.textContent = 'Compare Git';
      diffBtn.addEventListener('click', () => void this.openDiffModal({ mode: 'git', boardId: board.id }));
      actions.append(branchBtn, diffBtn);
      banner.appendChild(actions);
      lifeSec.appendChild(banner);
    }
    this.inspectorDesignEl.appendChild(lifeSec);

    if (!this.selectedUeId) {
      // Artboard geometry inspector
      const sec = document.createElement('div');
      sec.className = 'prop-section';
      sec.innerHTML = `<div class="prop-title">Artboard · ${escapeHtml(board.label)}</div>`;
      const grid = document.createElement('div');
      grid.className = 'prop-grid';
      grid.appendChild(this.makeNumericProp('X', board.x, (val) => this.applyBoardMoveOp(board.id, val, board.y, 'immediate')));
      grid.appendChild(this.makeNumericProp('Y', board.y, (val) => this.applyBoardMoveOp(board.id, board.x, val, 'immediate')));
      grid.appendChild(this.makeNumericProp('W', board.w, (val) => this.applyBoardResizeOp(board.id, Math.max(120, val), board.h, 'immediate')));
      grid.appendChild(this.makeNumericProp('H', board.h, (val) => this.applyBoardResizeOp(board.id, board.w, Math.max(120, val), 'immediate')));
      sec.appendChild(grid);
      this.inspectorDesignEl.appendChild(sec);
      return;
    }

    const mounted = this.mountedBoards.get(board.id);
    const targetEl = mounted?.shadow.querySelector(`[data-ue-id="${CSS.escape(this.selectedUeId)}"]`) as HTMLElement | null;
    if (!mounted || !targetEl) return;

    const cs = window.getComputedStyle(targetEl);
    const isColumn = cs.flexDirection === 'column';

    // Auto-Layout Section
    const autoSec = document.createElement('div');
    autoSec.className = 'prop-section';
    autoSec.innerHTML = `<div class="prop-title">Auto-Layout · ${escapeHtml(this.selectedUeId)}</div>`;

    const dirRow = document.createElement('div');
    dirRow.style.cssText = 'display:flex;gap:4px;margin-bottom:8px;';
    const btnRow = document.createElement('button');
    btnRow.className = 'tb-btn';
    btnRow.textContent = 'Row →';
    btnRow.dataset.active = String(cs.display.includes('flex') && !isColumn);
    btnRow.addEventListener('click', () => {
      this.applyElementStyleOp(board.id, this.selectedUeId!, {
        display: 'flex',
        'flex-direction': 'row',
      }, 'immediate');
    });

    const btnCol = document.createElement('button');
    btnCol.className = 'tb-btn';
    btnCol.textContent = 'Col ↓';
    btnCol.dataset.active = String(cs.display.includes('flex') && isColumn);
    btnCol.addEventListener('click', () => {
      this.applyElementStyleOp(board.id, this.selectedUeId!, {
        display: 'flex',
        'flex-direction': 'column',
      }, 'immediate');
    });
    dirRow.append(btnRow, btnCol);
    autoSec.appendChild(dirRow);

    // 3x3 Alignment Matrix (automatically swaps justify-content / align-items for column!)
    const matrix = document.createElement('div');
    matrix.className = 'align-matrix';
    const positions = ['flex-start', 'center', 'flex-end'];
    for (let rowIdx = 0; rowIdx < 3; rowIdx++) {
      for (let colIdx = 0; colIdx < 3; colIdx++) {
        const cell = document.createElement('button');
        cell.className = 'align-cell';
        const horiz = positions[colIdx]!;
        const vert = positions[rowIdx]!;
        const targetJustify = isColumn ? vert : horiz;
        const targetAlign = isColumn ? horiz : vert;
        cell.dataset.active = String(cs.justifyContent === targetJustify && cs.alignItems === targetAlign);
        cell.title = `${targetJustify} / ${targetAlign}`;
        cell.textContent = '·';
        cell.addEventListener('click', () => {
          this.applyElementStyleOp(board.id, this.selectedUeId!, {
            display: 'flex',
            'justify-content': targetJustify,
            'align-items': targetAlign,
          }, 'immediate');
        });
        matrix.appendChild(cell);
      }
    }
    autoSec.appendChild(matrix);

    const spacingGrid = document.createElement('div');
    spacingGrid.className = 'prop-grid';
    spacingGrid.style.marginTop = '8px';
    spacingGrid.appendChild(
      this.makeTextProp('Gap', cs.gap === 'normal' ? '0px' : cs.gap, (val) =>
        this.applyElementStyleOp(board.id, this.selectedUeId!, { gap: val }, 'debounced'),
      ),
    );
    spacingGrid.appendChild(
      this.makeTextProp('Padding', cs.padding, (val) =>
        this.applyElementStyleOp(board.id, this.selectedUeId!, { padding: val }, 'debounced'),
      ),
    );
    spacingGrid.appendChild(
      this.makeTextProp('Radius', cs.borderRadius, (val) =>
        this.applyElementStyleOp(board.id, this.selectedUeId!, { 'border-radius': val }, 'debounced'),
      ),
    );
    spacingGrid.appendChild(
      this.makeTextProp('Opacity', cs.opacity, (val) =>
        this.applyElementStyleOp(board.id, this.selectedUeId!, { opacity: val }, 'debounced'),
      ),
    );
    autoSec.appendChild(spacingGrid);
    this.inspectorDesignEl.appendChild(autoSec);

    // Surface & Typography Section
    const styleSec = document.createElement('div');
    styleSec.className = 'prop-section';
    styleSec.innerHTML = `<div class="prop-title">Fill & Typography</div>`;
    const styleGrid = document.createElement('div');
    styleGrid.className = 'prop-grid';
    styleGrid.appendChild(
      this.makeTextProp('Background', cs.backgroundColor, (val) =>
        this.applyElementStyleOp(board.id, this.selectedUeId!, { 'background-color': val }, 'debounced'),
      ),
    );
    styleGrid.appendChild(
      this.makeTextProp('Text Color', cs.color, (val) =>
        this.applyElementStyleOp(board.id, this.selectedUeId!, { color: val }, 'debounced'),
      ),
    );
    styleGrid.appendChild(
      this.makeTextProp('Font Size', cs.fontSize, (val) =>
        this.applyElementStyleOp(board.id, this.selectedUeId!, { 'font-size': val }, 'debounced'),
      ),
    );
    styleGrid.appendChild(
      this.makeTextProp('Weight', cs.fontWeight, (val) =>
        this.applyElementStyleOp(board.id, this.selectedUeId!, { 'font-weight': val }, 'debounced'),
      ),
    );
    styleSec.appendChild(styleGrid);
    this.inspectorDesignEl.appendChild(styleSec);
  }

  private renderTweaksPanel(): void {
    this.inspectorTweaksEl.replaceChildren();
    if (this.tweaksControls.length === 0) {
      const msg = document.createElement('div');
      msg.style.cssText = 'color:var(--ag-ink-muted);padding:12px 4px;';
      msg.textContent = 'No Tweaks defined in .design/tweaks.json yet.';
      this.inspectorTweaksEl.appendChild(msg);
      return;
    }

    for (const ctrl of this.tweaksControls) {
      const wrap = document.createElement('div');
      wrap.className = 'prop-field';
      wrap.style.marginBottom = '10px';
      const label = document.createElement('label');
      label.textContent = `${ctrl.label}${ctrl.unit ? ` (${ctrl.unit})` : ''}`;
      wrap.appendChild(label);

      if (ctrl.type === 'range') {
        const input = document.createElement('input');
        input.type = 'range';
        input.min = String(ctrl.min ?? 0);
        input.max = String(ctrl.max ?? 100);
        input.step = String(ctrl.step ?? 1);
        input.value = String(ctrl.value);
        input.addEventListener('input', () => {
          this.applyTweakOp(ctrl.key, Number(input.value), 'debounced');
        });
        input.addEventListener('change', () => {
          this.applyTweakOp(ctrl.key, Number(input.value), 'immediate');
        });
        wrap.appendChild(input);
      } else if (ctrl.type === 'color') {
        const input = document.createElement('input');
        input.type = 'color';
        input.value = String(ctrl.value);
        input.addEventListener('input', () => this.applyTweakOp(ctrl.key, input.value, 'debounced'));
        input.addEventListener('change', () => this.applyTweakOp(ctrl.key, input.value, 'immediate'));
        wrap.appendChild(input);
      } else if (ctrl.type === 'select' && Array.isArray(ctrl.options)) {
        const sel = document.createElement('select');
        sel.className = 'prop-input';
        for (const opt of ctrl.options) {
          const o = document.createElement('option');
          o.value = opt;
          o.textContent = opt;
          o.selected = opt === String(ctrl.value);
          sel.appendChild(o);
        }
        sel.addEventListener('change', () => this.applyTweakOp(ctrl.key, sel.value, 'immediate'));
        wrap.appendChild(sel);
      } else if (ctrl.type === 'boolean') {
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = Boolean(ctrl.value);
        chk.addEventListener('change', () => this.applyTweakOp(ctrl.key, chk.checked, 'immediate'));
        wrap.appendChild(chk);
      } else {
        const input = document.createElement('input');
        input.className = 'prop-input';
        input.value = String(ctrl.value);
        input.addEventListener('change', () => this.applyTweakOp(ctrl.key, input.value, 'immediate'));
        wrap.appendChild(input);
      }

      this.inspectorTweaksEl.appendChild(wrap);
    }
  }

  private makeNumericProp(labelText: string, value: number, onCommit: (val: number) => void): HTMLElement {
    const field = document.createElement('div');
    field.className = 'prop-field';
    const label = document.createElement('label');
    label.textContent = labelText;
    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'prop-input';
    input.value = String(Math.round(value));
    input.addEventListener('change', () => {
      const parsed = Number(input.value);
      if (Number.isFinite(parsed)) onCommit(parsed);
    });
    field.append(label, input);
    return field;
  }

  private makeTextProp(labelText: string, value: string, onCommit: (val: string) => void): HTMLElement {
    const field = document.createElement('div');
    field.className = 'prop-field';
    const label = document.createElement('label');
    label.textContent = labelText;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'prop-input';
    input.value = value;
    input.addEventListener('change', () => onCommit(input.value.trim()));
    field.append(label, input);
    return field;
  }

  // --------------------------------------------------------------------------
  // Zero-Token Mutations + Undo/Redo Execution
  // --------------------------------------------------------------------------

  private applyBoardMoveOp(boardId: string, x: number, y: number, flush: 'immediate' | 'debounced'): void {
    const board = this.manifest.boards[boardId];
    if (!board) return;
    const op: DesignOp = {
      opId: createOpId('mv'),
      type: 'board.move',
      boardId,
      payload: { x: Math.round(x), y: Math.round(y) },
      inverse: { x: board.x, y: board.y },
    };
    this.executeLocalOp(op);
    this.undoRedo.pushTransaction(`Move ${board.label}`, [op], { [boardId]: board.contentHash });
    this.persistence.enqueue([op], flush);
    this.syncUndoRedoButtons();
  }

  private applyBoardResizeOp(boardId: string, w: number, h: number, flush: 'immediate' | 'debounced'): void {
    const board = this.manifest.boards[boardId];
    if (!board) return;
    if (isFrozenBoardStatus(normalizeBoardStatus(board.status))) {
      this.showToast(`Board "${board.label}" is ${board.status} — click Branch Copy to edit`);
      return;
    }
    const op: DesignOp = {
      opId: createOpId('rs'),
      type: 'board.resize',
      boardId,
      payload: { w: Math.round(w), h: Math.round(h) },
      inverse: { w: board.w, h: board.h },
    };
    this.executeLocalOp(op);
    this.undoRedo.pushTransaction(`Resize ${board.label}`, [op], { [boardId]: board.contentHash });
    this.persistence.enqueue([op], flush);
    this.syncUndoRedoButtons();
  }

  private applyElementStyleOp(
    boardId: string,
    ueId: string,
    styles: Record<string, string>,
    flush: 'immediate' | 'debounced',
  ): void {
    const board = this.manifest.boards[boardId];
    if (!board) return;
    if (isFrozenBoardStatus(normalizeBoardStatus(board.status))) {
      this.showToast(`Board "${board.label}" is ${board.status} — click Branch Copy to edit`);
      return;
    }
    const boardOverrides = this.localOverrides.get(boardId) ?? new Map<string, Record<string, string>>();
    const prevElStyles = boardOverrides.get(ueId) ?? {};
    const inverseStyles: Record<string, string | null> = {};
    for (const key of Object.keys(styles)) {
      inverseStyles[key] = prevElStyles[key] ?? null;
    }

    const op: DesignOp = {
      opId: createOpId('sty'),
      type: 'el.setStyle',
      boardId,
      ueId,
      payload: { styles, expectedContentHash: board.contentHash },
      inverse: { styles: inverseStyles },
    };
    this.executeLocalOp(op);
    this.undoRedo.pushTransaction(`Style ${ueId}`, [op], { [boardId]: board.contentHash });
    this.persistence.enqueue([op], flush);
    this.syncUndoRedoButtons();
  }

  private applyTweakOp(key: string, value: string | number | boolean, flush: 'immediate' | 'debounced'): void {
    const ctrl = this.tweaksControls.find((c) => c.key === key);
    if (!ctrl) return;
    const op: DesignOp = {
      opId: createOpId('twk'),
      type: 'tweak.set',
      payload: { key, value },
      inverse: { key, value: ctrl.value },
    };
    this.executeLocalOp(op);
    this.undoRedo.pushTransaction(`Tweak ${ctrl.label}`, [op], {});
    this.persistence.enqueue([op], flush);
    this.syncUndoRedoButtons();
  }

  private executeLocalOp(op: DesignOp): void {
    switch (op.type) {
      case 'board.move': {
        const b = op.boardId ? this.manifest.boards[op.boardId] : undefined;
        if (!b) return;
        b.x = Number(op.payload.x);
        b.y = Number(op.payload.y);
        const mounted = this.mountedBoards.get(b.id);
        if (mounted) {
          mounted.hostEl.style.transform = `translate3d(${b.x}px, ${b.y}px, 0)`;
        }
        this.rebuildSpatialIndices();
        this.needsRender = true;
        break;
      }
      case 'board.resize': {
        const b = op.boardId ? this.manifest.boards[op.boardId] : undefined;
        if (!b) return;
        b.w = Number(op.payload.w);
        b.h = Number(op.payload.h);
        const mounted = this.mountedBoards.get(b.id);
        if (mounted) {
          mounted.hostEl.style.width = `${b.w}px`;
          mounted.hostEl.style.height = `${b.h}px`;
        }
        this.rebuildSpatialIndices();
        this.needsRender = true;
        break;
      }
      case 'el.setStyle': {
        if (!op.boardId || !op.ueId) return;
        let boardMap = this.localOverrides.get(op.boardId);
        if (!boardMap) {
          boardMap = new Map<string, Record<string, string>>();
          this.localOverrides.set(op.boardId, boardMap);
        }
        const curr = { ...(boardMap.get(op.ueId) ?? {}) };
        const incoming = (op.payload.styles ?? {}) as Record<string, string | null>;
        for (const [k, v] of Object.entries(incoming)) {
          if (v === null || v === '') delete curr[k];
          else curr[k] = v;
        }
        boardMap.set(op.ueId, curr);
        const mounted = this.mountedBoards.get(op.boardId);
        if (mounted) {
          mounted.overridesStyleEl.textContent = formatOverrideCssBlock(boardMap);
        }
        this.renderDesignInspector();
        this.needsRender = true;
        break;
      }
      case 'el.setText': {
        if (!op.boardId || !op.ueId) return;
        const mounted = this.mountedBoards.get(op.boardId);
        const el = mounted?.shadow.querySelector(`[data-ue-id="${CSS.escape(op.ueId)}"]`) as HTMLElement | null;
        if (el) {
          el.textContent = String(op.payload.text ?? '');
        }
        break;
      }
      case 'tweak.set': {
        const key = String(op.payload.key ?? '');
        const ctrl = this.tweaksControls.find((c) => c.key === key);
        if (ctrl) {
          ctrl.value = op.payload.value as string | number | boolean;
          if (ctrl.cssVar) {
            const cssVal =
              typeof ctrl.value === 'number' && ctrl.unit ? `${ctrl.value}${ctrl.unit}` : String(ctrl.value);
            document.documentElement.style.setProperty(ctrl.cssVar, cssVal);
          }
        }
        break;
      }
      case 'comment.upsert': {
        const thread = op.payload.thread as CommentThreadRecord | undefined;
        if (thread?.id) {
          this.comments.set(thread.id, thread);
          this.needsRender = true;
        }
        break;
      }
      default:
        break;
    }
  }

  private performUndo(): void {
    const res = this.undoRedo.undo();
    if (res.skippedStaleLabels.length > 0) {
      this.showToast(`Skipped stale undo (updated by Agent): ${res.skippedStaleLabels[0]}`);
    }
    if (!res.applied) return;
    for (const op of res.ops) this.executeLocalOp(op);
    this.persistence.enqueue(res.ops, 'immediate');
    this.syncUndoRedoButtons();
  }

  private performRedo(): void {
    const res = this.undoRedo.redo();
    if (!res.applied) return;
    for (const op of res.ops) this.executeLocalOp(op);
    this.persistence.enqueue(res.ops, 'immediate');
    this.syncUndoRedoButtons();
  }

  // --------------------------------------------------------------------------
  // Pointer, Wheel, Keyboard & Comment Popover Interactions
  // --------------------------------------------------------------------------

  private bindCanvasEvents(): void {
    this.viewportEl.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        e.preventDefault();
        const rect = this.viewportEl.getBoundingClientRect();
        const cx = e.clientX - rect.left;
        const cy = e.clientY - rect.top;
        const now = performance.now();

        const action = normalizeWheelGesture(
          {
            deltaX: e.deltaX,
            deltaY: e.deltaY,
            deltaMode: e.deltaMode,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            shiftKey: e.shiftKey,
          },
          this.viewportSize.h,
        );

        this.camera.stopInertia();
        if (action.kind === 'zoom') {
          this.camera.applyZoomAt(cx, cy, action.factor, now);
        } else {
          this.camera.applyPan(action.dx, action.dy, now);
        }
        this.needsSpatialSync = true;
        this.needsRender = true;
      },
      { passive: false },
    );

    this.viewportEl.addEventListener('pointerdown', (e: PointerEvent) => {
      if ((e.target as HTMLElement)?.closest('#comment-popover, #bottom-hud, #canvas-dock, #ask-popover, #empty-canvas-stage')) {
        return;
      }
      const rect = this.viewportEl.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const worldPt = screenToWorld(sx, sy, this.camera.state);

      // Middle click, Space+drag, or Hand tool -> Pan
      if (e.button === 1 || this.spaceKeyHeld || this.tool === 'hand') {
        this.camera.stopInertia();
        this.dragSession = { kind: 'pan', lastX: e.clientX, lastY: e.clientY, lastTime: performance.now() };
        this.viewportEl.dataset.panning = 'true';
        this.viewportEl.setPointerCapture(e.pointerId);
        return;
      }

      // Resize handle drag
      const targetEl = e.target as HTMLElement;
      const handle = targetEl.dataset.resizeHandle;
      const resizeBoardId = targetEl.dataset.resizeBoardId;
      if (handle && resizeBoardId) {
        const b = this.manifest.boards[resizeBoardId];
        if (b) {
          this.undoRedo.beginGesture(`resize:${b.id}`, `Resize ${b.label}`, { [b.id]: b.contentHash });
          this.dragSession = {
            kind: 'board-resize',
            boardId: b.id,
            handle,
            startWorld: worldPt,
            origRect: { x: b.x, y: b.y, w: b.w, h: b.h },
          };
          this.viewportEl.setPointerCapture(e.pointerId);
          return;
        }
      }

      // Title pill drag -> move artboard
      const dragBoardId = targetEl.dataset.dragBoardId;
      if (dragBoardId) {
        const b = this.manifest.boards[dragBoardId];
        if (b && !b.locked) {
          this.undoRedo.beginGesture(`move:${b.id}`, `Move ${b.label}`, { [b.id]: b.contentHash });
          this.dragSession = { kind: 'board-move', boardId: b.id, startWorld: worldPt, origX: b.x, origY: b.y };
          this.viewportEl.setPointerCapture(e.pointerId);
          return;
        }
      }

      // Hit-test artboards via O(log N) R-tree
      const hits = this.boardTree.queryPoint(worldPt.x, worldPt.y);
      const topBoard = hits[hits.length - 1];
      if (!topBoard) {
        this.selectBoard(null, null);
        this.closeCommentPopover();
        return;
      }

      if (topBoard.hasWebGL && this.tool === 'select' && topBoard.id === this.selectedBoardId) {
        this.threePlane.setFocusedBoard(topBoard.id);
        this.dragSession = { kind: 'orbit-3d', boardId: topBoard.id, lastX: e.clientX, lastY: e.clientY };
        this.viewportEl.setPointerCapture(e.pointerId);
        return;
      }

      const hitUeId = this.hitTestShadowElement(topBoard.id, e.clientX, e.clientY, e.metaKey || e.ctrlKey);
      if (this.tool === 'comment') {
        this.openCommentPopover(topBoard.id, hitUeId, worldPt, { x: sx, y: sy });
        return;
      }

      this.selectBoard(topBoard.id, hitUeId);
      if (!hitUeId && !topBoard.locked) {
        const b = this.manifest.boards[topBoard.id];
        if (b) {
          this.undoRedo.beginGesture(`move:${b.id}`, `Move ${b.label}`, { [b.id]: b.contentHash });
          this.dragSession = { kind: 'board-move', boardId: b.id, startWorld: worldPt, origX: b.x, origY: b.y };
          this.viewportEl.setPointerCapture(e.pointerId);
        }
      }
    });

    this.viewportEl.addEventListener('pointermove', (e: PointerEvent) => {
      const rect = this.viewportEl.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (!this.dragSession) {
        if (this.altKeyHeld && this.selectedBoardId) {
          const wp = screenToWorld(sx, sy, this.camera.state);
          const board = this.manifest.boards[this.selectedBoardId];
          const mounted = this.mountedBoards.get(this.selectedBoardId);
          if (board && mounted) {
            const hId = this.hitTestShadowElement(board.id, e.clientX, e.clientY, true);
            const local = hId ? mounted.localRectsByUeId.get(hId) : undefined;
            this.hoveredUeRectWorld = local
              ? { x: board.x + local.x, y: board.y + local.y, w: local.w, h: local.h }
              : null;
            this.needsRender = true;
          }
        }
        return;
      }

      const now = performance.now();
      if (this.dragSession.kind === 'pan') {
        const dx = e.clientX - this.dragSession.lastX;
        const dy = e.clientY - this.dragSession.lastY;
        const dt = now - this.dragSession.lastTime;
        this.dragSession.lastX = e.clientX;
        this.dragSession.lastY = e.clientY;
        this.dragSession.lastTime = now;
        this.camera.applyPan(dx, dy, now);
        this.camera.recordDragVelocity(dx, dy, dt);
        this.needsSpatialSync = true;
        this.needsRender = true;
        return;
      }

      if (this.dragSession.kind === 'orbit-3d') {
        const dx = e.clientX - this.dragSession.lastX;
        const dy = e.clientY - this.dragSession.lastY;
        this.dragSession.lastX = e.clientX;
        this.dragSession.lastY = e.clientY;
        this.threePlane.orbitBoard(this.dragSession.boardId, dx * 0.01, dy * 0.01);
        this.needsRender = true;
        return;
      }

      const wp = screenToWorld(sx, sy, this.camera.state);
      if (this.dragSession.kind === 'board-move') {
        const nx = Math.round(this.dragSession.origX + (wp.x - this.dragSession.startWorld.x));
        const ny = Math.round(this.dragSession.origY + (wp.y - this.dragSession.startWorld.y));
        const op: DesignOp = {
          opId: createOpId('mv'),
          type: 'board.move',
          boardId: this.dragSession.boardId,
          payload: { x: nx, y: ny },
          inverse: { x: this.dragSession.origX, y: this.dragSession.origY },
        };
        this.executeLocalOp(op);
        this.undoRedo.recordGestureOp(op);
        return;
      }

      if (this.dragSession.kind === 'board-resize') {
        const dx = wp.x - this.dragSession.startWorld.x;
        const dy = wp.y - this.dragSession.startWorld.y;
        const o = this.dragSession.origRect;
        const h = this.dragSession.handle;
        let nw = o.w;
        let nh = o.h;
        if (h.includes('e')) nw = Math.max(160, Math.round(o.w + dx));
        if (h.includes('s')) nh = Math.max(160, Math.round(o.h + dy));
        if (h.includes('w')) nw = Math.max(160, Math.round(o.w - dx));
        if (h.includes('n')) nh = Math.max(160, Math.round(o.h - dy));
        const op: DesignOp = {
          opId: createOpId('rs'),
          type: 'board.resize',
          boardId: this.dragSession.boardId,
          payload: { w: nw, h: nh },
          inverse: { w: o.w, h: o.h },
        };
        this.executeLocalOp(op);
        this.undoRedo.recordGestureOp(op);
      }
    });

    this.viewportEl.addEventListener('pointerup', () => {
      if (!this.dragSession) return;
      const finished = this.dragSession;
      this.dragSession = null;
      this.viewportEl.dataset.panning = 'false';

      if (finished.kind === 'board-move' || finished.kind === 'board-resize') {
        const tx = this.undoRedo.commitGesture();
        if (tx && tx.ops.length > 0) {
          this.persistence.enqueue(tx.ops, 'immediate');
          this.syncUndoRedoButtons();
        }
      }
    });

    // Double-click inside hydrated Shadow DOM for inline zero-token text editing
    this.viewportEl.addEventListener('dblclick', (e: MouseEvent) => {
      if (!this.selectedBoardId) return;
      const board = this.manifest.boards[this.selectedBoardId];
      const mounted = this.mountedBoards.get(this.selectedBoardId);
      if (!board || !mounted) return;
      if (isFrozenBoardStatus(normalizeBoardStatus(board.status))) {
        this.showToast(`Board "${board.label}" is ${board.status} — click Branch Copy to edit`);
        return;
      }

      const deepUeId = this.hitTestShadowElement(board.id, e.clientX, e.clientY, true);
      if (!deepUeId) return;
      const el = mounted.shadow.querySelector(`[data-ue-id="${CSS.escape(deepUeId)}"]`) as HTMLElement | null;
      if (!el || el.children.length > 0) return;

      const prevText = el.textContent ?? '';
      el.contentEditable = 'plaintext-only';
      el.focus();

      const commitText = () => {
        el.contentEditable = 'inherit';
        el.removeEventListener('blur', commitText);
        el.removeEventListener('keydown', onKey);
        const nextText = el.textContent ?? '';
        if (nextText !== prevText) {
          const op: DesignOp = {
            opId: createOpId('txt'),
            type: 'el.setText',
            boardId: board.id,
            ueId: deepUeId,
            payload: { text: nextText, expectedContentHash: board.contentHash },
            inverse: { text: prevText },
          };
          this.undoRedo.pushTransaction(`Edit text (${deepUeId})`, [op], { [board.id]: board.contentHash });
          this.persistence.enqueue([op], 'immediate');
          this.syncUndoRedoButtons();
        }
      };

      const onKey = (ke: KeyboardEvent) => {
        if (ke.key === 'Enter' && !ke.shiftKey) {
          ke.preventDefault();
          el.blur();
        } else if (ke.key === 'Escape') {
          el.textContent = prevText;
          el.blur();
        }
      };

      el.addEventListener('blur', commitText);
      el.addEventListener('keydown', onKey);
    });
  }

  private hitTestShadowElement(boardId: string, clientX: number, clientY: number, deepSelect: boolean): string | null {
    const mounted = this.mountedBoards.get(boardId);
    if (!mounted) return null;

    const stack =
      typeof mounted.shadow.elementsFromPoint === 'function'
        ? mounted.shadow.elementsFromPoint(clientX, clientY)
        : [];
    const candidates: Element[] = [];
    for (const el of stack) {
      if (el.getAttribute('data-ue-chrome') === 'true') continue;
      if (el.hasAttribute('data-ue-id')) candidates.push(el);
    }
    if (candidates.length === 0) return null;

    const picked = deepSelect ? candidates[0] : candidates[candidates.length - 1];
    return picked?.getAttribute('data-ue-id') ?? null;
  }

  private openCommentPopover(boardId: string, ueId: string | null, worldPt: Point2D, screenPt: Point2D): void {
    const board = this.manifest.boards[boardId];
    if (!board) return;
    const mounted = this.mountedBoards.get(boardId);
    const layer = ueId ? mounted?.layers.find((l) => l.ueId === ueId) : undefined;
    const rect: Rect2D = layer?.localRect ?? { x: 0, y: 0, w: board.w, h: board.h };

    const anchor: ElementAnchorRecord = {
      boardId: board.id,
      screenLabel: board.label,
      ueId: ueId ?? `board_${board.id}`,
      astPath: layer?.astPath ?? 'root[0]',
      fingerprint: {
        tag: layer?.tag ?? 'section',
        relRect: [
          rect.x / Math.max(1, board.w),
          rect.y / Math.max(1, board.h),
          rect.w / Math.max(1, board.w),
          rect.h / Math.max(1, board.h),
        ],
      },
    };

    const targetEl = ueId ? mounted?.shadow.querySelector(`[data-ue-id="${CSS.escape(ueId)}"]`) : null;
    const cs = targetEl ? window.getComputedStyle(targetEl) : null;
    const styleSummary = cs
      ? `display=${cs.display}; flex=${cs.flexDirection}; gap=${cs.gap}; radius=${cs.borderRadius}; bg=${cs.backgroundColor}`
      : `board=${board.w}x${board.h}`;

    this.pendingCommentTarget = {
      boardId: board.id,
      anchor,
      relX: clampNumber((worldPt.x - board.x) / Math.max(1, board.w), 0, 1),
      relY: clampNumber((worldPt.y - board.y) / Math.max(1, board.h), 0, 1),
      screenPt,
      layerName: layer?.name ?? board.label,
      rect,
      styleSummary,
    };

    const lbl = document.getElementById('comment-anchor-label');
    if (lbl) lbl.textContent = `${board.label} › ${layer?.name ?? 'Board'}`;
    const input = document.getElementById('comment-input') as HTMLTextAreaElement | null;
    if (input) input.value = '';

    this.commentPopoverEl.style.left = `${clampNumber(screenPt.x + 12, 12, this.viewportSize.w - 276)}px`;
    this.commentPopoverEl.style.top = `${clampNumber(screenPt.y + 12, 12, this.viewportSize.h - 170)}px`;
    this.commentPopoverEl.dataset.open = 'true';
    input?.focus();
  }

  private closeCommentPopover(): void {
    this.commentPopoverEl.dataset.open = 'false';
    this.pendingCommentTarget = null;
  }

  private async submitComment(sendToAgent: boolean): Promise<void> {
    const target = this.pendingCommentTarget;
    const input = document.getElementById('comment-input') as HTMLTextAreaElement | null;
    const text = input?.value.trim() ?? '';
    if (!target || !text) return;

    const board = this.manifest.boards[target.boardId];
    if (!board) return;

    const nowIso = new Date().toISOString();
    const thread: CommentThreadRecord = {
      id: createOpId('cmt'),
      anchor: target.anchor,
      relX: target.relX,
      relY: target.relY,
      text,
      resolved: false,
      createdAt: nowIso,
      updatedAt: nowIso,
      replies: [],
    };

    const op: DesignOp = {
      opId: createOpId('cop'),
      type: 'comment.upsert',
      boardId: board.id,
      ueId: target.anchor.ueId,
      payload: { thread },
      inverse: { threadId: thread.id },
    };

    this.executeLocalOp(op);
    this.persistence.enqueue([op], 'immediate');

    const ctxBlock = buildMentionedElementContextBlock({
      board,
      anchor: target.anchor,
      layerName: target.layerName,
      rect: target.rect,
      styleSummary: target.styleSummary,
      commentText: text,
    });

    const caps = this.bridge.getHostCapabilities();
    if (caps.updateModelContext) {
      await this.bridge.updateModelContext([ctxBlock]);
    }
    if (sendToAgent && caps.message) {
      await this.bridge.sendMessage(
        `Please update ${board.label} (${target.anchor.ueId}): ${text}`,
      );
      this.showToast('Sent comment to Antigravity Agent');
    } else {
      this.showToast('Comment pinned & saved');
    }

    this.closeCommentPopover();
  }

  // --------------------------------------------------------------------------
  // Toolbar, Keyboard Shortcuts & Resize Observer
  // --------------------------------------------------------------------------

  private bindToolbarAndShortcuts(): void {
    const byId = (id: string) => document.getElementById(id);

    byId('btn-toggle-library')?.addEventListener('click', () => {
      this.toggleLibraryView(!this.libraryView?.isVisible());
    });

    byId('btn-canvas-tab')?.addEventListener('click', () => {
      this.toggleLibraryView(false);
    });

    byId('btn-new-design')?.addEventListener('click', () => {
      this.toggleAskPopover(true);
    });

    byId('btn-ask-agent')?.addEventListener('click', () => {
      this.toggleAskPopover();
    });

    byId('ask-agent-submit')?.addEventListener('click', () => {
      void this.submitAskPopover();
    });

    byId('ask-agent-input')?.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.submitAskPopover();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.toggleAskPopover(false);
      }
    });

    const presetButtons = document.querySelectorAll('.artboard-preset-card[data-preset]');
    for (let i = 0; i < presetButtons.length; i++) {
      const btn = presetButtons[i] as HTMLElement;
      btn.addEventListener('click', () => {
        const preset = btn.dataset.preset;
        if (preset) void this.createPresetArtboard(preset);
      });
    }

    byId('btn-open-diff')?.addEventListener('click', () => {
      const targetId = this.selectedBoardId ?? Object.keys(this.manifest.boards)[0];
      if (!targetId) {
        this.showToast('No boards to compare yet');
        return;
      }
      void this.openDiffModal({ mode: 'git', boardId: targetId, gitRef: 'HEAD' });
    });

    byId('btn-toggle-layers')?.addEventListener('click', (e) => {
      const panel = byId('layers-panel');
      if (!panel) return;
      const collapsed = panel.dataset.collapsed === 'true';
      panel.dataset.collapsed = String(!collapsed);
      (e.currentTarget as HTMLElement).dataset.active = String(collapsed);
      this.handleResize();
    });

    byId('btn-toggle-inspector')?.addEventListener('click', (e) => {
      const panel = byId('inspector-panel');
      if (!panel) return;
      const collapsed = panel.dataset.collapsed === 'true';
      panel.dataset.collapsed = String(!collapsed);
      (e.currentTarget as HTMLElement).dataset.active = String(collapsed);
      this.handleResize();
    });

    byId('btn-raw-dom')?.addEventListener('click', (e) => {
      this.showRawDom = !this.showRawDom;
      (e.currentTarget as HTMLElement).textContent = this.showRawDom ? 'Raw DOM' : 'Semantic';
      if (this.selectedBoardId) {
        const board = this.manifest.boards[this.selectedBoardId];
        const mounted = this.mountedBoards.get(this.selectedBoardId);
        if (board && mounted) {
          const { layers, localRectsByUeId } = this.extractLayersSinglePass(board, mounted.hostEl, mounted.shadow);
          mounted.layers = layers;
          mounted.localRectsByUeId = localRectsByUeId;
          this.renderLayersTree();
        }
      }
    });

    const setTool = (next: ToolMode) => {
      this.tool = next;
      this.viewportEl.dataset.tool = next;
      byId('btn-tool-select')!.dataset.active = String(next === 'select');
      byId('btn-tool-hand')!.dataset.active = String(next === 'hand');
      byId('btn-tool-comment')!.dataset.active = String(next === 'comment');
    };
    byId('btn-tool-select')?.addEventListener('click', () => setTool('select'));
    byId('btn-tool-hand')?.addEventListener('click', () => setTool('hand'));
    byId('btn-tool-comment')?.addEventListener('click', () => setTool('comment'));

    byId('select-flow-mode')?.addEventListener('change', (e) => {
      this.flowMode = (e.target as HTMLSelectElement).value as FlowDisplayMode;
      this.needsRender = true;
    });

    byId('select-pack')?.addEventListener('change', (e) => {
      const packId = (e.target as HTMLSelectElement).value;
      const op: DesignOp = {
        opId: createOpId('pk'),
        type: 'token.set',
        payload: { type: 'packs.set', activePacks: [packId] },
        inverse: { type: 'packs.set', activePacks: this.manifest.activePacks ?? [] },
      };
      this.manifest.activePacks = [packId];
      if (this.bridge.isConnected()) {
        void this.scheduler.schedule('write', () =>
          this.bridge.callServerTool('design_app_apply_ops', {
            baseRev: this.persistence.getRev(),
            ops: [{ type: 'packs.set', activePacks: [packId] }],
          }),
        );
      } else {
        this.persistence.enqueue([op], 'immediate');
      }
      this.showToast(`Active Pack: ${packId}`);
    });

    byId('btn-surface-mode')?.addEventListener('click', () => {
      this.applyTheme(this.surfaceMode === 'light' ? 'dark' : 'light');
    });

    byId('btn-undo')?.addEventListener('click', () => this.performUndo());
    byId('btn-redo')?.addEventListener('click', () => this.performRedo());

    byId('btn-zoom-in')?.addEventListener('click', () => {
      this.camera.applyZoomAt(this.viewportSize.w * 0.5, this.viewportSize.h * 0.5, 1.25, performance.now());
      this.needsSpatialSync = true;
      this.needsRender = true;
    });
    byId('btn-zoom-out')?.addEventListener('click', () => {
      this.camera.applyZoomAt(this.viewportSize.w * 0.5, this.viewportSize.h * 0.5, 0.8, performance.now());
      this.needsSpatialSync = true;
      this.needsRender = true;
    });
    byId('btn-zoom-reset')?.addEventListener('click', () => {
      this.camera.state.z = 1.0;
      this.camera.markGestureActive(performance.now());
      this.needsSpatialSync = true;
      this.needsRender = true;
    });
    byId('btn-zoom-fit')?.addEventListener('click', () => this.fitAllBoards());

    byId('tab-design')?.addEventListener('click', () => this.switchInspectorTab('design'));
    byId('tab-tweaks')?.addEventListener('click', () => this.switchInspectorTab('tweaks'));

    byId('btn-comment-close')?.addEventListener('click', () => this.closeCommentPopover());
    byId('btn-comment-save')?.addEventListener('click', () => void this.submitComment(false));
    byId('btn-comment-send')?.addEventListener('click', () => void this.submitComment(true));

    byId('select-export')?.addEventListener('change', (e) => {
      const sel = e.target as HTMLSelectElement;
      const fmt = sel.value;
      sel.value = '';
      if (!fmt) return;
      void this.handleExportSelection(fmt);
    });

    window.addEventListener('keydown', (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const isEditingInput =
        tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement)?.isContentEditable;

      if (e.key === 'Alt') this.altKeyHeld = true;
      if (e.code === 'Space' && !isEditingInput) {
        this.spaceKeyHeld = true;
        this.viewportEl.dataset.tool = 'hand';
      }

      if (e.key === 'Escape') {
        this.toggleAskPopover(false);
        if (this.libraryView?.isVisible()) {
          this.toggleLibraryView(false);
        }
        return;
      }

      if (isEditingInput) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.performRedo();
        else this.performUndo();
      } else if (e.key.toLowerCase() === 'v') {
        setTool('select');
      } else if (e.key.toLowerCase() === 'h') {
        setTool('hand');
      } else if (e.key.toLowerCase() === 'c') {
        setTool('comment');
      } else if (e.shiftKey && e.key === '!') {
        this.fitAllBoards();
      }
    });

    window.addEventListener('keyup', (e: KeyboardEvent) => {
      if (e.key === 'Alt') {
        this.altKeyHeld = false;
        this.hoveredUeRectWorld = null;
        this.needsRender = true;
      }
      if (e.code === 'Space') {
        this.spaceKeyHeld = false;
        this.viewportEl.dataset.tool = this.tool;
      }
    });
  }

  private bindResizeObserver(): void {
    this.handleResize();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => this.handleResize());
      ro.observe(this.viewportEl);
    } else {
      window.addEventListener('resize', () => this.handleResize());
    }
  }

  private handleResize(): void {
    const rect = this.viewportEl.getBoundingClientRect();
    this.viewportSize = { w: Math.max(1, rect.width), h: Math.max(1, rect.height) };
    this.dpr = window.devicePixelRatio || 1;
    this.gridCanvas.width = Math.round(this.viewportSize.w * this.dpr);
    this.gridCanvas.height = Math.round(this.viewportSize.h * this.dpr);
    this.threePlane.resize(this.viewportSize.w, this.viewportSize.h, this.dpr);
    this.needsSpatialSync = true;
    this.needsRender = true;
  }

  private selectBoard(boardId: string | null, ueId: string | null): void {
    this.selectedBoardId = boardId;
    this.selectedUeId = ueId;
    this.threePlane.setFocusedBoard(boardId);
    if (boardId && !this.mountedBoards.has(boardId)) {
      if (this.htmlCache.has(boardId)) {
        if (!this.pendingHydrateQueue.includes(boardId)) this.pendingHydrateQueue.unshift(boardId);
      } else {
        void this.fetchBoardsBatch([boardId]);
      }
    }
    this.renderLayersTree();
    this.renderDesignInspector();
    this.needsSpatialSync = true;
    this.needsRender = true;

    // Update Antigravity conversation context ONLY when host supports updateModelContext (aux_pane)
    if (boardId && this.bridge.canUpdateModelContext()) {
      const board = this.manifest.boards[boardId];
      if (board) {
        const mounted = this.mountedBoards.get(boardId);
        const layer = ueId ? mounted?.layers.find((l) => l.ueId === ueId) : undefined;
        const rect: Rect2D = layer?.localRect ?? { x: 0, y: 0, w: board.w, h: board.h };
        const block = buildMentionedElementContextBlock({
          board,
          anchor: {
            boardId: board.id,
            screenLabel: board.label,
            ueId: ueId ?? `board_${board.id}`,
            astPath: layer?.astPath ?? 'root[0]',
            fingerprint: {
              tag: layer?.tag ?? 'section',
              relRect: [
                rect.x / Math.max(1, board.w),
                rect.y / Math.max(1, board.h),
                rect.w / Math.max(1, board.w),
                rect.h / Math.max(1, board.h),
              ],
            },
          },
          layerName: layer?.name ?? board.label,
          rect,
          styleSummary: `board=${board.w}x${board.h}; platform=${board.platform}`,
        });
        void this.bridge.updateModelContext([block]).catch(() => {
          // Non-fatal selection sync failure
        });
      }
    }
  }

  private fitBoundsWithSafeChrome(bounds: AABB, maxFitZoom = 1.0): CameraState {
    const padTop = 88;    // Clears floating top glass pill + artboard title label above frame
    const padBottom = 88; // Clears floating #canvas-dock pill at bottom
    const padX = 48;
    const availW = Math.max(80, this.viewportSize.w - padX * 2);
    const availH = Math.max(80, this.viewportSize.h - padTop - padBottom);
    const bw = Math.max(1, bounds.maxX - bounds.minX);
    const bh = Math.max(1, bounds.maxY - bounds.minY);
    const z = clampNumber(Math.min(availW / bw, availH / bh), 0.05, maxFitZoom);
    const cx = (bounds.minX + bounds.maxX) * 0.5;
    const cy = (bounds.minY + bounds.maxY) * 0.5;
    return {
      z,
      tx: padX + availW * 0.5 - cx * z,
      ty: padTop + availH * 0.5 - cy * z,
    };
  }

  private panToBoard(board: BoardManifestItem): void {
    const bounds: AABB = { minX: board.x, minY: board.y, maxX: board.x + board.w, maxY: board.y + board.h };
    this.camera.state = this.fitBoundsWithSafeChrome(bounds, 1.0);
    this.camera.markGestureActive(performance.now());
    this.needsSpatialSync = true;
    this.needsRender = true;
  }

  private fitAllBoards(): void {
    const boards = Object.values(this.manifest.boards).filter((b) => !b.hidden);
    if (boards.length === 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const b of boards) {
      if (b.x < minX) minX = b.x;
      if (b.y < minY) minY = b.y;
      if (b.x + b.w > maxX) maxX = b.x + b.w;
      if (b.y + b.h > maxY) maxY = b.y + b.h;
    }
    this.camera.state = this.fitBoundsWithSafeChrome({ minX, minY, maxX, maxY }, 1.0);
    this.camera.markGestureActive(performance.now());
    this.needsSpatialSync = true;
    this.needsRender = true;
  }

  private switchInspectorTab(tab: 'design' | 'tweaks'): void {
    const tDesign = document.getElementById('tab-design');
    const tTweaks = document.getElementById('tab-tweaks');
    if (tDesign) tDesign.dataset.active = String(tab === 'design');
    if (tTweaks) tTweaks.dataset.active = String(tab === 'tweaks');
    this.inspectorDesignEl.style.display = tab === 'design' ? 'block' : 'none';
    this.inspectorTweaksEl.style.display = tab === 'tweaks' ? 'block' : 'none';
  }

  private syncSurfaceModeButton(): void {
    const btn = document.getElementById('btn-surface-mode');
    if (btn) {
      btn.textContent = getThemeToggleIcon(this.surfaceMode);
      btn.title = this.surfaceMode === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme';
    }
  }

  private syncPackSelect(): void {
    const sel = document.getElementById('select-pack') as HTMLSelectElement | null;
    const firstPack = this.manifest.activePacks?.[0];
    if (sel && firstPack) {
      const hasOption = Array.from(sel.options).some((o) => o.value === firstPack);
      if (!hasOption) {
        const opt = document.createElement('option');
        opt.value = firstPack;
        opt.textContent = firstPack;
        sel.appendChild(opt);
      }
      sel.value = firstPack;
    }
  }

  private syncUndoRedoButtons(): void {
    const undoBtn = document.getElementById('btn-undo') as HTMLButtonElement | null;
    const redoBtn = document.getElementById('btn-redo') as HTMLButtonElement | null;
    if (undoBtn) undoBtn.disabled = this.undoRedo.getUndoCount() === 0;
    if (redoBtn) redoBtn.disabled = this.undoRedo.getRedoCount() === 0;
  }

  private updateSyncPill(status: PersistenceStatus, detail?: string): void {
    this.syncPillEl.dataset.status = status;
    this.syncPillEl.textContent =
      detail ??
      (status === 'saved'
        ? 'Saved'
        : status === 'saving'
          ? 'Saving…'
          : status === 'conflict'
            ? 'Conflict'
            : 'Retry');
  }

  private showToast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.dataset.visible = 'true';
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastEl.dataset.visible = 'false';
    }, 2600);
  }
}

function classifyLayerKind(el: Element, tag: string, cs: CSSStyleDeclaration): LayerKind {
  if (el.hasAttribute('data-ue-component')) return 'component';
  if (tag === 'svg') return 'vector';
  if (tag === 'img' || tag === 'picture' || tag === 'video' || tag === 'canvas') return 'image';
  if (
    tag === 'button' ||
    tag === 'input' ||
    tag === 'select' ||
    tag === 'textarea' ||
    tag === 'a' ||
    el.getAttribute('role') === 'button'
  ) {
    return 'control';
  }
  if (cs.display.includes('flex') || cs.display.includes('grid')) return 'auto-layout';
  if (
    tag === 'p' ||
    tag === 'span' ||
    tag === 'label' ||
    /^h[1-6]$/.test(tag) ||
    (el.children.length === 0 && (el.textContent?.trim().length ?? 0) > 0)
  ) {
    return 'text';
  }
  return 'frame';
}

function deriveLayerName(el: Element, tag: string): string {
  const custom = el.getAttribute('data-ue-name') || el.getAttribute('data-ue-component') || el.getAttribute('aria-label');
  if (custom) return custom;
  const text = el.children.length === 0 ? el.textContent?.trim() : '';
  if (text) return text.length > 22 ? `${text.slice(0, 21)}…` : text;
  const ueId = el.getAttribute('data-ue-id');
  return ueId ? `${tag}#${ueId}` : tag;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Auto-boot in browser context (guard allows safe Node ESM import in unit tests)
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const start = () => {
    if (document.getElementById('viewport')) {
      (window as unknown as Record<string, unknown>).__ANTIGRAVITY_CANVAS__ = new AntigravityCanvasApp();
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}
