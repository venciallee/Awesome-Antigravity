/**
 * Shared Wire, Scene & Engine State Contracts for the AGY Design 4-Plane Canvas UI.
 * Pure type definitions (zero runtime footprint after TypeScript stripping).
 */

import type { CameraState, Rect2D, ViewportSize } from '../camera.ts';
import type { FlowEdge } from '../flow-layer.ts';
import type { BoardLifecycleStatus } from '../library-view.ts';
import type { LodTier } from '../lod.ts';
import type { Scene3DSpec } from '../three-plane.ts';
import type { CompiledBoardArtifact } from '../../src/types.ts';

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
  pageId?: string;
  sectionId?: string;
  dominantBg?: string;
  frameInsets?: { x: number; y: number }; // Included in zoom-to-fit, excluded from content coordinates.
  surfaceMode?: 'light' | 'dark';
  status?: BoardLifecycleStatus;
  zone?: 'canonical'|'exploration'|'archive';
  themePair?: {sourceId:string; sourceUid?:string; mode:'light'|'dark'};
  tags?: string[];
  approval?: {
    approvedAt?: string;
    approvedBy?: string;
    approvedContentHash?: string;
  };
  locked?: boolean;
  hidden?: boolean;
}

export interface CanvasPageItem {
  id: string;
  name: string;
  order?: number;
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
  pages?: CanvasPageItem[];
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

export interface MountedBoardState {
  boardId: string;
  hostEl: HTMLDivElement;
  shadow: ShadowRoot;
  overridesStyleEl: HTMLStyleElement;
  contentHash: string;
  domNodeCount: number;
  layers: LayerNodeSummary[];
  localRectsByUeId: Map<string, Rect2D>;
}

export interface CachedBoardHtml {
  externalAssets?: CompiledBoardArtifact['externalAssets'];
  html: string;
  css: string;
  contentHash: string;
  sceneJson?: Scene3DSpec;
}

export type ToolMode = 'select' | 'hand' | 'comment';

export interface CanvasSelectionState {
  selectedBoardId: string | null;
  selectedUeId: string | null;
  hoveredUeRectWorld: Rect2D | null;
}

export interface CanvasRenderSnapshot {
  manifest: CanvasManifestPayload;
  camera: CameraState;
  viewport: ViewportSize;
  isGesturing: boolean;
  isMobileViewport: boolean;
  surfaceMode: 'light' | 'dark';
  selection: CanvasSelectionState;
  boardTiers: ReadonlyMap<string, LodTier>;
}
