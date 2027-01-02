export type Vec3 = [number, number, number];
export type SceneKind = 'box' | 'rounded-box' | 'sphere' | 'cylinder' | 'torus' | 'plane';

export interface ScenePrimitive {
  id: string;
  kind: SceneKind;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  color: string;
  metalness: number;
  roughness: number;
  tube?: number;
}

export interface Scene {
  [key: string]: unknown;
  background?: string;
  transparentBackground?: boolean;
  lightingPreset?: string;
  camera?: { position?: Vec3; target?: Vec3; fov?: number };
  autoRotate?: boolean;
  glbPath?: string;
  primitives: ScenePrimitive[];
}

export const SCENE_KINDS: readonly SceneKind[];
export function normalizeScene(raw: unknown): Scene;
export function sceneIssues(raw: unknown): string[];
