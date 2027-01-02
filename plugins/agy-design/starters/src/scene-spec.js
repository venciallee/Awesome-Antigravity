/**
 * Canonical 3D scene schema normalizer and validator for AGY Design.
 * Browser-safe ES module with no imports; shared by canvas, stage, compiler and exporter.
 */

export const SCENE_KINDS = Object.freeze([
  'box', 'rounded-box', 'sphere', 'cylinder', 'torus', 'plane',
]);

const DEFAULT_COLOR = '#D97757';
const GLB_KEYS = ['glbPath', 'glb', 'modelPath', 'glbAsset', 'assetGlb'];
const LEGACY_KEYS = new Set(['objects', 'lighting', ...GLB_KEYS.slice(1)]);
const HANDLED_KEYS = new Set(['primitives', 'background', 'lightingPreset', 'glbPath', 'camera']);

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const readVec3 = (v) => (Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? [v[0], v[1], v[2]] : null);
const readScaleVec = (v) => (Number.isFinite(v) ? [v, v, v] : readVec3(v));

function normalizeHex(value) {
  if (typeof value !== 'string') return null;
  const m = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(value.trim());
  if (!m) return null;
  const h = m[1];
  return h.length === 3 ? `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}` : `#${h.slice(0, 6)}`;
}

function firstClamped(values, fallback) {
  for (const v of values) if (Number.isFinite(v)) return Math.max(0, Math.min(1, v));
  return fallback;
}

function readGlbPath(raw) {
  for (const key of GLB_KEYS) {
    if (typeof raw[key] !== 'string') continue;
    const cleaned = raw[key].trim().replace(/^\.\//, '').replace(/^\.design\//, '');
    if (cleaned) return cleaned;
  }
  return null;
}

function readPrimitiveList(raw) {
  if (Array.isArray(raw.primitives) && raw.primitives.length > 0) return ['primitives', raw.primitives];
  if (Array.isArray(raw.objects)) return ['objects', raw.objects];
  if (Array.isArray(raw.primitives)) return ['primitives', raw.primitives];
  return [null, []];
}

function normalizeScale(raw, kind) {
  const base = readScaleVec(raw.size) ?? (Number.isFinite(raw.radius) ? [raw.radius * 2, raw.radius * 2, raw.radius * 2] : null);
  const direct = readScaleVec(raw.scale);
  let scale = base && direct
    ? [base[0] * direct[0], base[1] * direct[1], base[2] * direct[2]]
    : (direct ?? base ?? [1, 1, 1]);
  if (kind === 'plane') {
    let axis = 1;
    if (Math.abs(scale[0]) < Math.abs(scale[axis])) axis = 0;
    if (Math.abs(scale[2]) < Math.abs(scale[axis])) axis = 2;
    if (Math.abs(scale[axis]) > 0.01) {
      scale = [...scale];
      scale[axis] = (scale[axis] < 0 ? -1 : 1) * 0.01;
    }
  }
  return scale;
}

function normalizePrimitive(raw, position) {
  const rawKind = raw.kind ?? raw.type ?? raw.primitive;
  const kind = SCENE_KINDS.includes(rawKind) ? rawKind : 'box';
  const mat = isObject(raw.material) ? raw.material : null;
  const rot = readVec3(raw.rotation) ?? [0, 0, 0];
  const rotation = rot.some((n) => Math.abs(n) > 6.3)
    ? rot.map((n) => (((n % 360) * Math.PI) / 180) || 0)
    : rot;
  const scale = normalizeScale(raw, kind);
  const out = {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id : `part-${position}`,
    kind,
    position: readVec3(raw.position) ?? [0, 0, 0],
    rotation,
    scale,
    color: normalizeHex(raw.color ?? mat?.color) ?? DEFAULT_COLOR,
    metalness: firstClamped([raw.metalness, raw.metallic, mat?.metalness, mat?.metallic], 0.15),
    roughness: firstClamped([raw.roughness, mat?.roughness], 0.35),
  };
  if (kind === 'torus') {
    const ringX = Math.abs(scale[0]);
    out.tube = Number.isFinite(raw.tube) && raw.tube > 0 ? Math.min(raw.tube, ringX / 2) : 0.16 * ringX;
  }
  return out;
}

function normalizeCamera(raw) {
  if (!isObject(raw)) return null;
  const cam = {};
  const position = readVec3(raw.position);
  const target = readVec3(raw.target);
  if (position) cam.position = position;
  if (target) cam.target = target;
  if (Number.isFinite(raw.fov) && raw.fov > 0) cam.fov = raw.fov;
  return cam;
}

/** Normalize any legacy or canonical 3D scene object into the canonical Scene shape. */
export function normalizeScene(raw) {
  if (!isObject(raw)) return { primitives: [] };
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined && !LEGACY_KEYS.has(key) && !HANDLED_KEYS.has(key)) out[key] = value;
  }
  const background = normalizeHex(raw.background);
  if (background) out.background = background;
  const lighting = typeof raw.lightingPreset === 'string' ? raw.lightingPreset : (typeof raw.lighting === 'string' ? raw.lighting : null);
  if (lighting !== null) out.lightingPreset = lighting;
  const camera = normalizeCamera(raw.camera);
  if (camera) out.camera = camera;
  const glbPath = readGlbPath(raw);
  if (glbPath) out.glbPath = glbPath;
  const [, list] = readPrimitiveList(raw);
  out.primitives = list.filter(isObject).map((item, i) => normalizePrimitive(item, i + 1));
  return out;
}

/** Return plain-English diagnostics for unreadable or fallback parts of a raw scene. */
export function sceneIssues(raw) {
  if (!isObject(raw)) return ['Scene must be a JSON object.'];
  const issues = [];
  if (raw.background !== undefined && !normalizeHex(raw.background)) {
    issues.push(`background ${JSON.stringify(raw.background)} is not a hex color and will be ignored.`);
  }
  const [listName, list] = readPrimitiveList(raw);
  if (!listName) {
    if (!readGlbPath(raw)) issues.push('Scene has no "primitives" list and no model path.');
    return issues;
  }
  const shapes = SCENE_KINDS.join(', ');
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!isObject(item)) { issues.push(`${listName}[${i}] is not an object and will be skipped.`); continue; }
    const label = typeof item.id === 'string' && item.id.trim() ? `${listName}[${i}] (${JSON.stringify(item.id)})` : `${listName}[${i}]`;
    const rawKind = item.kind ?? item.type ?? item.primitive;
    if (rawKind === undefined) issues.push(`${label} has no shape and is drawn as a box. Shapes: ${shapes}.`);
    else if (!SCENE_KINDS.includes(rawKind)) issues.push(`${label} has the shape ${JSON.stringify(rawKind)}, which is drawn as a box. Shapes: ${shapes}.`);
    const rawColor = item.color ?? (isObject(item.material) ? item.material.color : undefined);
    if (rawColor !== undefined && !normalizeHex(rawColor)) {
      issues.push(`${label} has color ${JSON.stringify(rawColor)}, which is not a hex color; using ${DEFAULT_COLOR}.`);
    }
  }
  return issues;
}
