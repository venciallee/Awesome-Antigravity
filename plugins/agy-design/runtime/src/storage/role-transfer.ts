import { cssRuleSpans, parseCssDeclarations } from './html-patcher.ts';
import { approvedRoot, readDependency } from './build-inputs.ts';
import { roleTokens } from './role-tokens.ts';
import { layerSource, type SourceEdit } from './source-edit.ts';
import { readManifest, sha256Hex } from './topology.ts';

type Declaration = { selector: string; property: string; value: string; start: number };

// Only consider simple top-level rules. Match selectors literally, including
// appearance scopes. Never match a declaration in a string, URL or nested rule.
function declarations(css: string) {
  const entries = new Map<string, Declaration | null>();
  for (const span of cssRuleSpans(css)) {
    const { selector, bodyStart, bodyEnd } = span;
    if (
      css[bodyEnd] !== '}' ||
      !/^(?:[.#][\w-]+|:root|:host)?(?:\[data-(?:surface-mode|theme)=["'](?:light|dark)["']\])?$/.test(
        selector,
      ) ||
      !selector
    )
      continue;
    const body = css.slice(bodyStart, bodyEnd);
    const declared = parseCssDeclarations(body);
    if (/["'{}\\]|\/\*|url\s*\(/i.test(body)) continue;
    for (const m of body.matchAll(/(?:^|;)\s*(--[\w-]+)\s*:\s*([^;]*?)(?=;|$)/g)) {
      const property = m[1]!,
        value = m[2]!.trim(),
        key = selector + ' ' + property;
      if (!value || property.startsWith('--ag-')) continue;
      if (declared.get(property) !== value) {
        entries.set(key, null);
        continue;
      }
      const start = bodyStart + m.index + m[0].indexOf(value, m[0].indexOf(':') + 1);
      entries.set(key, entries.has(key) ? null : { selector, property, value, start });
    }
  }
  return entries;
}

export function roleTransfer(root: string, id: string, referenceId: string) {
  const manifest = readManifest(root);
  const target = manifest.boards[id],
    reference = manifest.boards[referenceId];
  if (
    !Object.hasOwn(manifest.boards, id) ||
    !Object.hasOwn(manifest.boards, referenceId) ||
    !target ||
    !reference ||
    target.id === reference.id ||
    target.platform !== reference.platform ||
    target.status !== 'draft' ||
    target.locked ||
    target.hidden ||
    target.themePair ||
    target.zone === 'archive' ||
    reference.hidden ||
    reference.zone === 'archive' ||
    reference.status === 'archived'
  )
    throw Error('Select a visible reference and a different unlocked source draft on the same platform.');
  const sourceRoot = approvedRoot(root, reference);
  const css = layerSource(root, target, 'css'),
    prior = layerSource(sourceRoot, reference, 'css');
  if (!css || !prior) throw Error('Expected separate board CSS layers on the target and reference.');
  const tokens = readDependency(root, 'tokens.css')?.toString() ?? '';
  const roles = new Map(roleTokens(root).map((r) => [r.cssVar, r.value]));
  const referenceRoles = new Map(roleTokens(sourceRoot).map((r) => [r.cssVar, r.value]));
  const originals = declarations(prior.text);
  const local = new Set(
    Array.from((css.text + '\n' + prior.text).matchAll(/(--ag-inherited-[a-z0-9-]+)\s*:/g), (m) => m[1]!),
  );
  const definitions = new Map<string, string | null>();
  for (const m of tokens.matchAll(/(--ag-inherited-[a-z0-9-]+)\s*:\s*([^;{}]+);/g)) {
    definitions.set(m[1]!, definitions.has(m[1]!) ? null : m[2]!.trim());
  }
  const changes: { selector: string; property: string; literal: string; token: string; start: number }[] = [];
  for (const [key, item] of declarations(css.text)) {
    const previous = originals.get(key);
    if (!previous || !item) continue;
    const m = /^var\(\s*(--ag-inherited-[a-z0-9-]+)\s*(?:,\s*([a-zA-Z0-9#%.]+|rgba?\([0-9., \t]+\))\s*)?\)$/i.exec(previous.value);
    if (!m) continue;
    const token = m[1]!,
      literal = item.value,
      value = roles.get(token);
    if (
      !value ||
      value !== referenceRoles.get(token) ||
      value.toLowerCase() !== literal.toLowerCase() ||
      (m[2] && m[2].toLowerCase() !== value.toLowerCase())
    )
      continue;
    if (definitions.get(token) !== value || local.has(token)) continue;
    changes.push({ selector: item.selector, property: item.property, literal, token, start: item.start });
  }
  if (changes.length > 96) throw Error('Too many aliases for one preview. Edit a smaller source layer.');
  const previewHash = sha256Hex(
    JSON.stringify([
      manifest.rev,
      id,
      referenceId,
      target.uid,
      reference.uid,
      css.hash,
      prior.hash,
      sha256Hex(tokens),
      changes,
    ]),
  );
  const preview = { id, referenceId, previewHash, changes: changes.map(({ start, ...item }) => item) };
  let next = css.text;
  for (const { start, literal, token } of changes.reverse()) {
    if (next.slice(start, start + literal.length) !== literal) throw Error('Unexpected CSS offset');
    next = next.slice(0, start) + 'var(' + token + ', ' + literal + ')' + next.slice(start + literal.length);
  }
  const edit: SourceEdit = {
    layer: 'css',
    expectedHash: css.hash,
    replacements: [{ find: css.text, replace: next }],
  };
  return { preview, edit };
}
