import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { ObservedStyles } from '../eval/rendered-styles.ts';

// A deliberately small, read-only subset of the DESIGN.md alpha spec.
// https://github.com/google-labs-code/design.md/blob/main/docs/spec.md
const dimension = /^(?:0|[1-9]\d{0,4})(?:\.\d{1,6})?(?:px|rem|em|%)$/;
const color = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;
const key = /^[A-Za-z][\w-]{0,47}$/;
function valid(path: string, value: string) {
  if (path.startsWith('colors.') && path.split('.').length === 2) return color.test(value);
  if (/^(spacing|rounded)\.[^.]+$/.test(path)) return dimension.test(value) || value === '0';
  if (/^typography\.[^.]+\.fontFamily$/.test(path)) return /^[\p{L}\d][\p{L}\d ,_-]{0,79}$/u.test(value);
  if (/^typography\.[^.]+\.fontWeight$/.test(path)) return /^(?:[1-9]\d{0,2}|1000)$/.test(value);
  if (/^typography\.[^.]+\.fontSize$/.test(path)) return dimension.test(value);
  if (/^typography\.[^.]+\.lineHeight$/.test(path))
    return dimension.test(value) || /^[0-9](?:\.\d{1,5})?$/.test(value);
  if (/^typography\.[^.]+\.letterSpacing$/.test(path)) return dimension.test(value.replace(/^-/, ''));
  if (/^components\.[^.]+\.(?:backgroundColor|textColor|borderColor)$/.test(path)) return color.test(value);
  if (/^components\.[^.]+\.(?:rounded|padding|gap)$/.test(path)) return dimension.test(value);
  return false;
}
export function parseDesignDocument(text: string) {
  if (Buffer.byteLength(text) > 65536) throw Error('DESIGN.md exceeds 64 KiB.');
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  let fence = '',
    reading = false,
    skipped = 0;
  const paths = new Map<string, string>(),
    seen = new Set<string>(),
    stack: string[] = [];
  for (const [index, line] of lines.entries()) {
    const tick = String.fromCharCode(96).repeat(3);
    if (fence && line === fence) {
      fence = '';
      reading = false;
      continue;
    }
    if (!fence) {
      if (index === 0 && line === '---') {
        fence = '---';
        reading = true;
      } else if (line.trim().startsWith(tick)) {
        fence = line.trim().match(/^[\x60]+/)![0];
        reading = line.trim() === tick + 'yaml';
      }
      stack.length = 0;
      continue;
    }
    if (!reading || !line.trim() || line.trimStart().startsWith('#')) continue;
    const match = /^( *)([\w-]+):(?: +(.*))?$/.exec(line);
    if (
      !match ||
      match[1]!.length % 2 ||
      !key.test(match[2]!) ||
      ['prototype', 'constructor', '__proto__'].includes(match[2]!)
    )
      throw Error('Expected simple DESIGN.md maps with two-space indentation at line ' + (index + 1));
    const depth = match[1]!.length / 2;
    if (depth > stack.length || depth > 6)
      throw Error('Unsupported DESIGN.md nesting at line ' + (index + 1));
    stack.length = depth;
    const leaf = match[2]!,
      name = [...stack, leaf].join('.');
    if (seen.has(name)) throw Error('Duplicate DESIGN.md key at line ' + (index + 1));
    seen.add(name);
    const raw = (match[3] ?? '').trim();
    if (!raw || raw.startsWith('# ')) {
      stack.push(leaf);
      continue;
    }
    if (/^[!&*|>]/.test(raw)) throw Error('Unsupported YAML tag, anchor or multiline value.');
    if (!depth) continue;
    const quoted = /^(["'])([^"']*)\1(?:\s+#.*)?$/.exec(raw);
    paths.set(name, quoted ? quoted[2]! : raw.replace(/\s+#.*$/, '').trim());
  }
  if (reading) throw Error('Unclosed DESIGN.md token block.');
  const resolve = (name: string, trail: string[] = []): string | undefined => {
    if (trail.includes(name) || trail.length >= 12) return;
    const raw = paths.get(name);
    if (!raw) return;
    const link = /^\{([\w.-]+)\}$/.exec(raw);
    const value = link ? resolve(link[1]!, [...trail, name]) : raw;
    if (value && valid(name, value)) return value;
  };
  const tokens: Record<string, string> = {};
  for (const name of paths.keys()) {
    const value = resolve(name);
    if (value && Object.keys(tokens).length < 96) tokens[name] = value;
    else skipped++;
  }
  return { tokens, skipped, format: 'DESIGN.md scalar subset', previewOnly: true };
}

export function readDesignDocument(root: string) {
  const dir = realpathSync(root),
    file = join(dir, 'DESIGN.md'),
    info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return { available: false, previewOnly: true };
  if (!info.isFile() || info.size > 65536 || realpathSync(file) !== file)
    throw Error('Only a small regular project-root DESIGN.md can be inspected.');
  return { available: true, ...parseDesignDocument(readFileSync(file, 'utf8')) };
}

// Export neutral, observed values. Do not infer semantic role names from frequency.
export function observedDocument(styles: ObservedStyles) {
  const colors = new Set<string>(),
    radii = new Set<string>(),
    type = new Set<string>();
  const addColor = (value: string) => {
    const parts = /^rgb\(\s*(\d{1,3}),\s*(\d{1,3}),\s*(\d{1,3})\s*\)$/.exec(value);
    if (parts && parts.slice(1).every((x) => Number(x) <= 255))
      colors.add(
        '#' +
          parts
            .slice(1)
            .map((v) => Number(v).toString(16).padStart(2, '0'))
            .join(''),
      );
  };
  for (const t of styles.surfaces.slice(0, 10)) {
    addColor(t.fill);
    if (dimension.test(t.radius)) radii.add(t.radius);
  }
  for (const t of styles.type.slice(0, 10)) {
    addColor(t.color);
    if (!dimension.test(t.size)) continue;
    let sample = '    fontSize: ' + t.size;
    if (t.family && valid('typography.sample.fontFamily', t.family))
      sample += '\n    fontFamily: ' + JSON.stringify(t.family);
    if (valid('typography.sample.fontWeight', t.weight)) sample += '\n    fontWeight: ' + t.weight;
    if (valid('typography.sample.lineHeight', t.lineHeight)) sample += '\n    lineHeight: ' + t.lineHeight;
    type.add(sample);
  }
  const lines = ['---', 'version: alpha', 'name: Rendered study'];
  for (const [category, values] of [
    ['colors', colors],
    ['rounded', radii],
    [
      'spacing',
      new Set((styles.spacing ?? []).filter((s) => typeof s === 'string' && dimension.test(s)).slice(0, 10)),
    ],
    ['typography', type],
  ] as const) {
    if (values.size) lines.push(category + ':');
    [...values].forEach((v, i) =>
      lines.push(
        '  sample-' + (i + 1) + ':' + (category === 'typography' ? '\n' + v : ' ' + JSON.stringify(v)),
      ),
    );
  }
  lines.push(
    '---',
    '',
    '## Overview',
    'Observed at one viewport. Confirm palette roles, declared font preferences, repeated insets and gaps, and interaction states before reuse.',
  );
  return {
    markdown: lines.join('\n') + '\n',
    previewOnly: true,
    truncated: styles.truncated,
    source: 'rendered observations',
  };
}
