import { isRoleColor } from '../shared/role-color.js';
import { isDeepStrictEqual } from 'node:util';
import { readDependency } from './build-inputs.js';
import { updateSystem } from './design-system.js';
import { applyOps } from './workspace.js';
import { compileTokensToCss, readManifest, sha256Hex, withBoardLock } from './topology.js';

const validRole = /^[a-z][a-z0-9-]{0,63}$/;
const validValue = (value        ) =>
  isRoleColor(value) || /^(?:0|[1-9]\d{0,4})(?:\.\d{1,6})?(?:px|rem|em|%|ms|s|deg)?$/.test(value);
                                               

export function roleTokens(root        ) {
  const tokens = JSON.parse(readDependency(root, 'tokens.json')?.toString() || '{}');
  return Object.entries(tokens.inherited ?? {}).flatMap(([role, entry]) => {
    const value = (entry                               )?.$value;
    return validRole.test(role) && typeof value === 'string' && validValue(value)
      ? [{ role, value, cssVar: '--ag-inherited-' + role }]
      : [];
  });
}

// Stored JSON is canonicalized by key. Compare only unique property lines
// inside the generated single block. Keep handwritten cascade order intact.
function equalCss(before        , generated        ) {
  if (before.trim() === generated.trim()) return true;
  const canonical = (css        ) => {
    const lines = css.trim().split('\n');
    if (
      lines.shift() !== '@layer tokens {' ||
      lines.shift() !== '  :host, :root {' ||
      lines.pop() !== '}' ||
      lines.pop() !== '  }'
    )
      return;
    if (
      !lines.every((s) => /^  --ag-[a-z0-9_-]+: [^{};]+;$/.test(s)) ||
      new Set(lines.map((s) => s.split(':')[0])).size !== lines.length
    )
      return;
    return lines.sort().join('\n');
  };
  const a = canonical(before);
  return a !== undefined && a === canonical(generated);
}

// Reuse the same token edit path as Studio. Preview first and reject any
// materialization which would discard unindexed styles or manual changes.
export function bindRoles(root        , args                         ) {
  const raw = args.roleTokens;
  if (!Array.isArray(raw) || !raw.length || raw.length > 96) throw Error('Supply 1–96 role tokens');
  const names = new Set        ();
  const rows = raw
    .map((b         , index) => {
      if (
        !b ||
        typeof b.role !== 'string' ||
        !validRole.test(b.role) ||
        ['constructor', 'prototype'].includes(b.role) ||
        names.has(b.role)
      )
        throw Error(
          'roleTokens[' +
            index +
            '].role must be unique and start with a lowercase letter. Use lowercase letters, digits and hyphens, up to 64 characters.',
        );
      if (typeof b.value !== 'string' || !validValue(b.value))
        throw Error(
          'roleTokens[' +
            index +
            '].value requires hex, comma-separated rgb/rgba with integer channels and optional decimal alpha, or a simple dimension.',
        );
      names.add(b.role);
      return { role: b.role, value: b.value };
    })
    .sort((a, b) => a.role.localeCompare(b.role));
  const run = () => {
    const m = readManifest(root);
    const source = readDependency(root, 'system-sources.json')?.toString();
    const json = readDependency(root, 'tokens.json')?.toString() ?? '{}',
      css = readDependency(root, 'tokens.css')?.toString() ?? '';
    const saved = JSON.parse(json);
    if (
      saved.inherited !== undefined &&
      (!saved.inherited ||
        typeof saved.inherited !== 'object' ||
        Array.isArray(saved.inherited) ||
        Object.hasOwn(saved.inherited, '$value'))
    )
      throw Error('Existing inherited token group conflict');
    const current = source ? updateSystem(root, {}, true) : { tokens: saved, css: compileTokensToCss(saved) };
    if (!isDeepStrictEqual(current.tokens, saved) || !equalCss(css, current.css))
      throw Error('Reconcile manually edited token files before binding roles.');
    const existing = new Map(roleTokens(root).map((r) => [r.role, r.value]));
    const changes = rows.map(({ role, value }) => {
      const cssVar = '--ag-inherited-' + role;
      if (!existing.has(role) && (Object.hasOwn(saved.inherited ?? {}, role) || css.includes(cssVar + ':')))
        throw Error('Existing token name conflict');
      return { role, value, cssVar, previous: existing.get(role) };
    });
    const previewHash = sha256Hex(JSON.stringify([m.rev, json, css, source, rows]));
    const result = {
      previewHash,
      changes,
      affectedDrafts: Object.values(m.boards)
        .filter((b) => b.status === 'draft')
        .map((b) => b.id),
    };
    if (args.previewOnly !== false) return { ...result, previewOnly: true };
    if (args.expectedHash !== previewHash)
      throw Error('Review the current role token preview before applying.');
    const ops = changes
      .filter((c) => c.previous !== c.value)
      .map((c) => ({ type: 'token.set'         , tokenPath: 'inherited.' + c.role, value: c.value }));
    if (ops.length) {
      const done = applyOps(root, ops, { expectedRev: m.rev });
      if (!done.ok) throw Error('Project changed. Preview the token edit again.');
    }
    return { ...result, previewOnly: false, applied: ops.length };
  };
  return args.previewOnly === false ? withBoardLock(root, 'role-tokens', run) : run();
}
