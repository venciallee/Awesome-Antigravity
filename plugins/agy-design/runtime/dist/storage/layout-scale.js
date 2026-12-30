import { cssRuleSpans } from './html-patcher.js';
import { readDependency } from './build-inputs.js';
import { layerSource,                 } from './source-edit.js';
import { roleTokens } from './role-tokens.js';
import { readManifest, sha256Hex } from './topology.js';

                                          
                                                                                  
const size = /^(?:0|[1-9]\d{0,4})(?:\.\d{1,6})?(?:rem|px)$/;
const key = (family        , value        ) => family + ':' + value;

// Never infer a relationship between equal numbers in different dimensions.
// Keep offsets in the original source, even inside responsive overrides.
function* sizes(css        , base = 0, depth = 0)                     {
  for (const { selector, bodyStart, bodyEnd } of cssRuleSpans(css)) {
    if (css[bodyEnd] !== '}' || !selector) continue;
    const body = css.slice(bodyStart, bodyEnd);
    if (selector.startsWith('@')) {
      if (depth < 3 && /^@(?:media|container|supports|layer)\b/i.test(selector))
        yield* sizes(body, base + bodyStart, depth + 1);
      continue;
    }
    // Skip nested rules, quoted data, escapes and comments. Split on
    // top-level semicolons only, so custom values cannot inject declarations.
    if (/["'{}\\]|\/\*|url\s*\(/i.test(body)) continue;
    let offset = 0,
      nesting = 0;
    for (let i = 0; i <= body.length; i++) {
      const ch = body[i];
      if (ch === '(' || ch === '[') nesting++;
      if (ch === ')' || ch === ']') nesting--;
      if (nesting < 0) break;
      if (nesting || (ch !== ';' && i !== body.length)) continue;
      const start = offset;
      offset = i + 1;
      const declaration = body.slice(start, i);
      const pair =
        /^\s*(font-size|border-radius|(?:row-|column-)?gap|(?:padding|margin)(?:-(?:top|left|right|bottom|(?:inline|block)(?:-start|-end)?))?)\s*:(.*)$/is.exec(
          declaration,
        );
      if (!pair) continue;
      const property = pair[1] .toLowerCase(),
        value = pair[2] .trim();
      const family = property === 'font-size' ? 'type' : property === 'border-radius' ? 'radius' : 'space';
      const limit =
        family === 'type' || /^(?:(?:row|column)-gap|.*-(?:left|right|top|bottom|start|end))$/.test(property)
          ? 1
          : /^(?:gap|.*-(?:inline|block))$/.test(property)
            ? 2
            : 4;
      const parts = [...value.matchAll(/\S+/g)];
      if (!parts.length || parts.length > limit || parts.some(([v]) => v !== '0' && !size.test(v))) continue;
      const at = base + bodyStart + start + declaration.indexOf(value, declaration.indexOf(':') + 1);
      for (const part of parts)
        if (parseFloat(part[0]) > 0) yield { family, property, start: at + part.index, value: part[0] };
    }
  }
}

function source(root        , m                                 , id         ) {
  if (typeof id !== 'string' || !Object.hasOwn(m.boards, id)) throw Error('Select an existing source draft.');
  const b = m.boards[id] ;
  if (
    b.hidden ||
    b.locked ||
    b.status !== 'draft' ||
    b.themePair ||
    b.zone === 'archive' ||
    b.renderMode === 'webgl-3d'
  )
    throw Error('Use visible unlocked source drafts only. Omit paired copies and approved work.');
  const css = layerSource(root, b, 'css');
  if (!css || css.text.length > 512000) throw Error('Use a local board stylesheet up to 512000 characters.');
  return { b, css };
}

export function measureScale(root        , ids         ) {
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > 32 || new Set(ids).size !== ids.length)
    throw Error('Select 2–32 distinct source drafts.');
  const m = readManifest(root);
  const entries = new Map                                                                              ();
  for (const id of ids) {
    const { b, css } = source(root, m, id);
    for (const { family, value } of sizes(css.text)) {
      const k = key(family, value),
        row = entries.get(k) ?? { family, value, uses: 0, boards: new Set        () };
      row.uses++;
      row.boards.add(b.id);
      entries.set(k, row);
    }
  }
  const repeated = [...entries.values()]
    .filter((r) => r.boards.size >= 2)
    .sort(
      (a, b) =>
        b.boards.size - a.boards.size ||
        b.uses - a.uses ||
        key(a.family, a.value).localeCompare(key(b.family, b.value)),
    );
  return {
    previewOnly: true,
    boardCount: ids.length,
    partial: repeated.length > 96,
    repeated: repeated.slice(0, 96).map((r) => ({ ...r, boards: r.boards.size })),
  };
}

export function scaleTransfer(root        , id        , bindings         ) {
  if (!Array.isArray(bindings) || !bindings.length || bindings.length > 96)
    throw Error('Supply 1–96 layout scale bindings.');
  const manifest = readManifest(root),
    { b, css } = source(root, manifest, id);
  const tokens = readDependency(root, 'tokens.css')?.toString() ?? '';
  const roles = new Map(roleTokens(root).map((r) => [r.role, r]));
  const selected = new Map                ();
  const names = new Set        ();
  for (const item of bindings) {
    const entry = roles.get(item?.role);
    if (
      !entry ||
      !['space', 'radius', 'type'].includes(item.family) ||
      !size.test(entry.value) ||
      !parseFloat(entry.value)
    )
      throw Error('Select registered positive rem or px roles with a space, radius or type family.');
    const k = key(item.family, entry.value);
    if (selected.has(k) || names.has(entry.role))
      throw Error('Each role and family/value combination must be unique.');
    const definitions = [...tokens.matchAll(new RegExp(entry.cssVar + '\\s*:\\s*([^;{}]+);', 'g'))];
    if (definitions.length !== 1 || definitions[0] [1] .trim() !== entry.value)
      throw Error('Project role definition changed. Reconcile project styles before binding.');
    selected.set(k, entry.cssVar);
    names.add(entry.role);
  }
  const html = layerSource(root, b, 'html');
  const local = [css.text, html?.text ?? ''].join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  const shadowed = new Set(Array.from(local.matchAll(/(--ag-inherited-[a-z0-9-]+)\s*:/g), (m) => m[1]));
  const changes = new Map 
           
                                                                                           
   ();
  let next = '',
    cursor = 0;
  for (const { family, property, start, value } of sizes(css.text)) {
    const k = key(family, value),
      token = selected.get(k);
    if (!token) continue;
    if (shadowed.has(token)) throw Error('Resolve the shadowed project role first.');
    if (start < cursor || css.text.slice(start, start + value.length) !== value)
      throw Error('Invalid declaration offset.');
    const item = changes.get(k) ?? { family, value, token, uses: 0, properties: new Set        () };
    item.uses++;
    item.properties.add(property);
    changes.set(k, item);
    next += css.text.slice(cursor, start) + 'var(' + token + ', ' + value + ')';
    cursor = start + value.length;
  }
  next += css.text.slice(cursor);
  const rows = [...changes.values()].map((r) => ({ ...r, properties: [...r.properties] }));
  const previewHash = sha256Hex(
    JSON.stringify([
      manifest.rev,
      b.uid,
      id,
      css.hash,
      html?.hash,
      sha256Hex(tokens),
      [...selected],
      sha256Hex(next),
    ]),
  );
  const edit             = {
    layer: 'css',
    expectedHash: css.hash,
    replacements: [{ find: css.text, replace: next }],
  };
  return { preview: { id, previewHash, changes: rows }, edit };
}
