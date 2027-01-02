import { existsSync, readdirSync, readFileSync, statSync, realpathSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type {
  AvailablePackSummary,
  PackManifest,
  ResolvedPackEntry,
  ResolvedPacksResult,
} from '../types.ts';

import { sceneFocus } from './quality.ts';

interface DiscoveredPack {
  manifest: PackManifest;
  dir: string;
  source: 'builtin' | 'user' | 'workspace';
}

function findPackDirs(rootDir: string): string[] {
  if (!existsSync(rootDir)) return [];
  const found: string[] = [];
  const stack: string[] = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    const packJson = join(current, 'pack.json');
    if (existsSync(packJson)) {
      found.push(current);
      continue;
    }
    let entries: string[];
    try {
      entries = readdirSync(current).sort();
    } catch {
      continue;
    }
    for (const name of entries) {
      if (name.startsWith('.')) continue;
      const child = join(current, name);
      try {
        if (lstatSync(child).isDirectory()) {
          stack.push(child);
        }
      } catch {
        // Ignore unreadable entries
      }
    }
  }
  return found.sort();
}

function getUserPacksDir(): string {
  const override = process.env.AGY_DESIGN_PACKS_DIR;
  if (override) return resolve(override);
  return join(homedir(), '.gemini', 'config', 'design-packs');
}

function discoverAllPacks(
  pluginRoot: string,
  workspaceRoot: string,
): { registry: Map<string, DiscoveredPack>; warnings: string[] } {
  const registry = new Map<string, DiscoveredPack>();
  const warnings: string[] = [];

  // 3-tier precedence: builtin < user < workspace (later tiers override earlier tiers by pack.id)
  const tiers: Array<{ dir: string; source: 'builtin' | 'user' | 'workspace' }> = [
    { dir: join(resolve(pluginRoot), 'packs'), source: 'builtin' },
    { dir: getUserPacksDir(), source: 'user' },
    { dir: join(resolve(workspaceRoot), '.design', 'packs'), source: 'workspace' },
  ];

  for (const tier of tiers) {
    for (const packDir of findPackDirs(tier.dir)) {
      const manifestPath = join(packDir, 'pack.json');
      try {
        const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as PackManifest;
        if (!raw || typeof raw.id !== 'string' || !raw.id.trim()) {
          warnings.push(`Skipping invalid pack without id at ${manifestPath}`);
          continue;
        }
        const kind: 'platform' | 'aesthetic' =
          raw.kind === 'aesthetic' ? 'aesthetic' : 'platform';
        const normalized: PackManifest = { ...raw, id: raw.id.trim(), kind };
        registry.set(normalized.id, {
          manifest: normalized,
          dir: packDir,
          source: tier.source,
        });
      } catch (err) {
        warnings.push(
          `Failed to parse pack manifest ${manifestPath}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  return { registry, warnings };
}

export function listAvailablePacks(
  pluginRoot: string,
  workspaceRoot: string,
): AvailablePackSummary[] {
  const { registry } = discoverAllPacks(pluginRoot, workspaceRoot);
  return [...registry.values()]
    .map((entry) => ({
      id: entry.manifest.id,
      kind: entry.manifest.kind,
      ...(entry.manifest.era ? { era: entry.manifest.era } : {}),
      ...(entry.manifest.extends ? { extends: entry.manifest.extends } : {}),
      source: entry.source,
      ...(sceneNames(entry).length ? { scenes: sceneNames(entry) } : {}),
      ...(practiceNames(entry).length ? { practices: practiceNames(entry) } : {}),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function wrapInPackLayer(css: string, packId: string): string {
  const trimmed = css.trim();
  if (!trimmed) return '';
  if (/@layer\s+pack\b/.test(trimmed)) {
    return `/* pack: ${packId} */\n${trimmed}\n`;
  }
  return `/* pack: ${packId} */\n@layer pack {\n${trimmed}\n}\n`;
}

function readPackRules(packDir: string, packId: string, warnings: string[]): Array<Record<string, unknown>> {
  const rulesPath = join(packDir, 'rules.json');
  if (!existsSync(rulesPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(rulesPath, 'utf8')) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'));
    }
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).rules)) {
      return ((parsed as Record<string, unknown>).rules as unknown[]).filter(
        (r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'),
      );
    }
    return [];
  } catch (err) {
    warnings.push(
      `Failed to parse rules.json for pack ${packId}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return [];
  }
}

export function resolveActivePacks(pluginRoot: string, workspaceRoot: string, packIds: string[]): ResolvedPacksResult {
  return resolveSources(pluginRoot, workspaceRoot, packIds).resolved;
}

// Allocate short notes first, then divide the remaining text budget between
// the longer sources. Keep source boundaries from discovery, including extends.
export function packContext(pluginRoot: string, workspaceRoot: string, packIds: string[]) {
  const { resolved, guidanceParts } = resolveSources(pluginRoot, workspaceRoot, packIds);
  const limit = 4000;
  if (resolved.mergedGuidance.length <= limit) return { resolved, text: resolved.mergedGuidance };
  const count = guidanceParts.length;
  let remaining = limit - 2 * (count - 1);
  if (remaining < count * 80) return { resolved, text: 'Too many guidance sources. Request fewer packIds at a time.' };
  const notes = new Array<string>(count);
  const ordered = guidanceParts.map((part, index) => ({ part, index })).sort((a,b) => a.part.length - b.part.length);
  const suffix = '\n[excerpt]';
  for (const [i, { part, index }] of ordered.entries()) {
    const share = Math.floor(remaining / (count - i));
    let note = part;
    if (part.length > share) {
      const prefix = part.slice(0, share - suffix.length);
      const end = Math.max(prefix.lastIndexOf('\n'), prefix.lastIndexOf('. ') + 1, prefix.lastIndexOf('。') + 1, prefix.lastIndexOf(' '));
      note = (end >= prefix.length * 0.65 ? prefix.slice(0, end) : prefix.replace(/[\uD800-\uDBFF]$/, '')).trimEnd() + suffix;
    }
    notes[index] = note;
    remaining -= note.length;
  }
  return { resolved, text: notes.join('\n\n') };
}

function resolveSources(
  pluginRoot: string,
  workspaceRoot: string,
  packIds: string[],
) {
  const { registry, warnings } = discoverAllPacks(pluginRoot, workspaceRoot);
  const orderedPacks: DiscoveredPack[] = [];
  const resolvedSet = new Set<string>();

  function visit(packId: string, chain: string[]): void {
    const cleanId = packId.trim();
    if (!cleanId) return;
    if (chain.includes(cleanId)) {
      warnings.push(`Cycle detected in pack extends chain: ${[...chain, cleanId].join(' -> ')}`);
      return;
    }
    if (resolvedSet.has(cleanId)) return;

    const entry = registry.get(cleanId);
    if (!entry) {
      warnings.push(`Requested design pack not found: ${cleanId}`);
      return;
    }

    if (entry.manifest.extends) {
      visit(entry.manifest.extends, [...chain, cleanId]);
    }
    resolvedSet.add(cleanId);
    orderedPacks.push(entry);
  }

  for (const id of packIds) {
    visit(id, []);
  }

  const packs: ResolvedPackEntry[] = [];
  const cssParts: string[] = [];
  const guidanceParts: string[] = [];
  const ruleById = new Map<string, Record<string, unknown>>();
  const anonymousRules: Array<Record<string, unknown>> = [];

  for (const entry of orderedPacks) {
    const { manifest, dir } = entry;
    packs.push({
      id: manifest.id,
      kind: manifest.kind,
      ...(manifest.era ? { era: manifest.era } : {}),
      meta: { ...manifest, _source: entry.source },
    });

    const tokensCssPath = join(dir, 'tokens.css');
    if (existsSync(tokensCssPath)) {
      const wrapped = wrapInPackLayer(readFileSync(tokensCssPath, 'utf8'), manifest.id);
      if (wrapped) cssParts.push(wrapped);
    }

    const guidancePath = join(dir, 'guidance.md');
    if (existsSync(guidancePath)) {
      const text = readFileSync(guidancePath, 'utf8').trim();
      if (text) {
        guidanceParts.push(`<!-- pack: ${manifest.id} (${entry.source}) -->\n${text}`);
      }
    }

    for (const rule of readPackRules(dir, manifest.id, warnings)) {
      const ruleId = typeof rule.id === 'string' ? rule.id : '';
      const tagged = { ...rule, _packId: manifest.id };
      if (ruleId) {
        ruleById.set(ruleId, tagged);
      } else {
        anonymousRules.push(tagged);
      }
    }
  }

  const resolved: ResolvedPacksResult = {
    packs,
    mergedTokensCss: cssParts.join('\n'),
    mergedRules: [...ruleById.values(), ...anonymousRules],
    mergedGuidance: guidanceParts.join('\n\n'),
    warnings,
  };
  return { resolved, guidanceParts };
}

// Optional scene content stays outside pack.json so enumeration and platform
// resolution do not load visual studies into every design task.
const validScene = (v: unknown): v is string => typeof v === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(v);
function sceneNames(pack: DiscoveredPack) {
  const names = pack.manifest.scenes;
  return Array.isArray(names) ? [...new Set(names.filter(validScene))].slice(0, 64) : [];
}

function practiceNames(pack: DiscoveredPack) {
  const names = pack.manifest.practices;
  return Array.isArray(names) ? [...new Set(names.filter(validScene))].slice(0, 32) : [];
}

// A practice addresses one decision across media. Load only requested data.
// Pack content has no authority to execute commands or fetch dependencies.
export function practiceNotes(
  pluginRoot: string,
  workspace: string,
  ids: unknown,
  packId: unknown = 'art-direction',
) {
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 3 ||
    !ids.every(validScene) ||
    new Set(ids).size !== ids.length ||
    typeof packId !== 'string'
  )
    throw Error('Choose one to three distinct practice names.');
  const { registry } = discoverAllPacks(pluginRoot, workspace);
  return ids.map((id: string) => {
    let pack = registry.get(packId);
    const visited = new Set<string>();
    while (pack && !practiceNames(pack).includes(id)) {
      if (visited.has(pack.manifest.id)) throw Error('Cyclic practice pack inheritance');
      visited.add(pack.manifest.id);
      pack = pack.manifest.extends ? registry.get(pack.manifest.extends) : undefined;
    }
    if (!pack) throw Error('Unknown practice. Check the pack catalog.');
    const file = join(realpathSync(pack.dir), 'practices', id + '.json');
    const info = lstatSync(file);
    if (!info.isFile() || realpathSync(file) !== file || info.size > 8192)
      throw Error('Expected a small local practice file.');
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const short = (s: unknown) => typeof s === 'string' && s.trim().length > 0 && s.length <= 320;
    if (
      !short(raw?.name) ||
      !Array.isArray(raw.actions) ||
      !raw.actions.length ||
      raw.actions.length > 4 ||
      !raw.actions.every(short)
    )
      throw Error('Malformed practice data');
    return {
      id,
      pack: pack.manifest.id,
      origin: pack.source,
      name: raw.name,
      actions: raw.actions,
      ...(short(raw.source) && /^https:\/\/[^\s]+$/.test(raw.source) ? { source: raw.source } : {}),
    };
  });
}

export function sceneStudy(
  pluginRoot: string,
  workspace: string,
  scene: unknown,
  task: unknown = 'create',
  packId: unknown = 'art-direction',
) {
  if (
    !validScene(scene) ||
    typeof packId !== 'string' ||
    !['create', 'extend', 'edit', 'review', 'recompose'].includes(String(task)) ||
    typeof task !== 'string'
  )
    throw Error('Expected a scene name, a pack and a design task');
  const { registry } = discoverAllPacks(pluginRoot, workspace);
  const visited = new Set<string>();
  let pack = registry.get(packId);
  while (pack && !sceneNames(pack).includes(scene)) {
    if (visited.has(pack.manifest.id)) throw Error('Cyclic scene pack inheritance');
    visited.add(pack.manifest.id);
    pack = pack.manifest.extends ? registry.get(pack.manifest.extends) : undefined;
  }
  if (!pack) throw Error('Scene unavailable in this pack. List the available scenes.');
  const folder = realpathSync(pack.dir);
  const file = join(folder, 'scenes', scene + '.json');
  const info = lstatSync(file);
  if (!info.isFile() || realpathSync(file) !== file || info.size > 8192)
    throw Error('Expected a small local scene definition.');
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  const phrase = (v: unknown) => {
    if (typeof v !== 'string' || !v.trim() || v.length > 320)
      throw Error('Expected a short scene observation');
    return v.trim();
  };
  const list = (x: unknown, min: number, max: number) => {
    if (!Array.isArray(x) || x.length < min || x.length > max) throw Error('Invalid scene list');
    return x.map(phrase);
  };
  const routes = list(raw.routes, 2, 3);
  const focus = sceneFocus(raw.focus, task);
  if (new Set(routes).size !== routes.length) throw Error('Expected distinct composition alternatives');
  return {
    scene,
    pack: pack.manifest.id,
    version: pack.manifest.version,
    source: pack.source,
    task,
    ...(task === 'create' || task === 'recompose' ? { question: phrase(raw.question), routes } : {}),
    ...(focus ? { focus } : {}),
    preserve: phrase(raw.preserve),
    checks: list(raw.checks, 1, 4),
  };
}

// A saved scene is a local design reference. Scope it to the current decision
// and avoid borrowing an unrelated platform's visual language.
export function studioStudy(
  pluginRoot: string,
  workspace: string,
  input: {
    task: string;
    platform?: unknown;
    scene?: unknown;
    pack?: unknown;
    profiles: string[];
  },
) {
  if (input.task === 'import') return {};
  if (input.scene !== undefined)
    return { study: sceneStudy(pluginRoot, workspace, input.scene, input.task, input.pack) };
  if (input.task !== 'extend' && input.task !== 'recompose') return {};
  const family = ['ios', 'android', 'miniprogram'].includes(String(input.platform))
    ? 'mobile'
    : input.platform === 'web'
      ? 'web'
      : input.platform === 'game'
        ? 'game'
        : input.platform === 'motion' || input.platform === '3d'
          ? 'cg'
          : undefined;
  const catalog = input.profiles.length
    ? discoverAllPacks(pluginRoot, workspace).registry.get('art-direction') : undefined;
  const available = catalog ? sceneNames(catalog) : [];
  const families = catalog?.manifest.sceneFamilies;
  const options = input.profiles.flatMap((p) => {
    const pair = p.split(':');
    if (pair.length === 2 && validScene(pair[0]) && validScene(pair[1]))
      return [{ pack: pair[0], id: pair[1] }];
    if (!validScene(p) || p === 'banana' || !available.includes(p)) return [];
    if (family && p !== family) {
      const allowed = families && typeof families === 'object' && Object.hasOwn(families,p)
        ? (families as Record<string,unknown>)[p] : undefined;
      if (!Array.isArray(allowed) || !allowed.includes(family)) return [];
    }
    return [{ pack: 'art-direction', id: p }];
  });
  const selected = input.pack === undefined && options.length === 1 ? options[0] : undefined;
  const scene = selected?.id ?? family;
  if (!scene) return {};
  try {
    return { study: sceneStudy(pluginRoot, workspace, scene, input.task, selected?.pack ?? input.pack) };
  } catch {
    // Optional local extensions can disappear. Keep core project access intact.
    return { studyUnavailable: scene };
  }
}
