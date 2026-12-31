import { inspectionPage } from './inspection-page.mjs';
import { resolve, dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { png, json, save, check } from './core.mjs';
import { look, perceive } from '../../runtime/dist/eval/perception.js';
const fields = ['task', 'platform', 'state', 'theme', 'textScale', 'width', 'height'];
// A brief or a state name alone cannot distinguish one pending item
// from an entire completed collection. Counts are opt-in and caller-owned.
export function compareSurface(expected, surface) {
  if (expected === undefined) return { status: 'unspecified' };
  const valid = (s) => typeof s === 'string' && /^[a-zA-Z0-9._:-]{1,64}$/.test(s);
  check(
    Array.isArray(expected) &&
      expected.length > 0 &&
      expected.length <= 32 &&
      expected.some((x) => x?.count > 0),
    'Include a positive role count in the state description',
  );
  const seen = new Set();
  for (const rule of expected) {
    check(
      rule &&
        valid(rule.role) &&
        !seen.has(rule.role) &&
        Number.isInteger(rule.count) &&
        rule.count >= 0 &&
        rule.count <= 128 &&
        Object.keys(rule).every((k) => ['role', 'count', 'states', 'fullyVisible'].includes(k)) &&
        (rule.states === undefined ||
          (Array.isArray(rule.states) && rule.states.length === rule.count && rule.states.every(valid))) &&
        (rule.fullyVisible === undefined || typeof rule.fullyVisible === 'boolean'),
      'Invalid or repeated role description',
    );
    seen.add(rule.role);
  }
  if (!surface || surface.incomplete || !surface.roles.length) return { status: 'unverified' };
  const rows = expected.map(({ role, count, states, fullyVisible }) => {
    const matches = surface.roles.filter((r) => r.role === role);
    const actual = matches.map((r) => r.state);
    const complete = matches.filter((r) => r.complete).length;
    const agrees =
      count === matches.length &&
      (!states || states.every((s, i) => s === actual[i])) &&
      (!fullyVisible || complete === count);
    return { role, count, states, actual, complete, agrees };
  });
  return { status: rows.every((r) => r.agrees) ? 'matched' : 'mismatch', rows };
}

export function matchReferences(query, catalog, base, omit) {
  check(
    fields.slice(0, 4).every((k) => typeof query[k] === 'string' && query[k].trim()) &&
      [query.width, query.height].every(Number.isSafeInteger) &&
      (query.locale === undefined || (typeof query.locale === 'string' && query.locale.trim())) &&
      Number.isFinite(query.textScale) &&
      query.textScale > 0,
    'Specify task, platform, state, theme, scale and viewport',
  );
  const seen = new Set([omit]),
    matched = [];
  for (const r of catalog) {
    if (r.approved !== true || r.locale !== query.locale || !fields.every((k) => r[k] === query[k])) continue;
    check(
      ['project', 'expert'].includes(r.kind) &&
        [r.source, r.strength, r.limit].every((x) => typeof x === 'string' && x.trim()),
      'Record source, strength and limitation',
    );
    const path = resolve(base, r.file),
      p = png(path);
    check(
      p.hash === r.sha256 && p.w % r.width === 0 && p.w / r.width === p.h / r.height,
      'Changed reference or incompatible scale',
    );
    if (seen.has(p.hash)) continue;
    seen.add(p.hash);
    matched.push({
      path,
      source: r.source,
      kind: r.kind,
      strength: r.strength,
      limit: r.limit,
      sha256: p.hash,
    });
  }
  return matched.sort((a, b) => Number(b.kind === 'expert') - Number(a.kind === 'expert')).slice(0, 3);
}
function store(dir, slot, analysis) {
  const { pictures, ...observations } = analysis;
  return {
    ...observations,
    pictures: pictures.map(({ data, kind, width, height }) => {
      const file = slot + '-' + kind + '.png';
      save(join(dir, file), Buffer.from(data, 'base64'));
      return { kind, width, height, file, sha256: png(join(dir, file)).hash };
    }),
  };
}
export async function inspect(path, out) {
  const { query, workspace, board, runId, catalog = [], capture } = json(path);
  const base = dirname(path);
  check(!!workspace !== !!capture, 'Choose one verified run or archival PNG');
  let image, packet;
  if (workspace) {
    const result = await look(resolve(base, workspace), runId, board);
    packet = result.packet;
    check(
      query.width === packet.marks.viewport[0] &&
        query.height === packet.marks.viewport[1] &&
        query.textScale === 1,
      'Expected authored viewport and normal text',
    );
    image = { pictures: result.pictures, color: packet.color, composition: packet.composition };
  } else {
    const pic = png(resolve(base, capture.file));
    check(pic.hash === capture.sha256, 'Changed archival image');
    image = await perceive(Buffer.from(pic.url.split(',')[1], 'base64'), query.width, query.height);
    packet = {
      source: { sha256: pic.hash },
      scope: 'Archival pixels only. Startup, controls, DOM and behavior unverified.',
    };
  }
  const alignment = compareSurface(query.roles, packet.surface);
  const comparable = ['matched', 'unspecified'].includes(alignment.status);
  const matches = matchReferences(query, comparable ? catalog : [], base, packet.source.sha256);
  mkdirSync(out, { mode: 0o700 });
  const subject = { ...packet, ...store(out, 'subject', image) };
  const references = [];
  for (const [i, { path, ...r }] of matches.entries()) {
    const p = png(path);
    check(p.hash === r.sha256, 'Changed reference');
    const view = await perceive(Buffer.from(p.url.split(',')[1], 'base64'), query.width, query.height);
    references.push({ ...r, ...store(out, 'reference-' + (i + 1), view) });
  }
  const report = {
    query,
    alignment,
    subject,
    references,
    coverage: references.some((r) => r.kind === 'expert')
      ? 'expert-supplied'
      : references.length
        ? 'project-only'
        : 'missing',
    guidance:
      'Record the first impression at actual size before reading measurements or references. Compare emphasis, typography and reading path separately. Cite visible counterevidence and a detail worth keeping. Behavior needs replay.',
  };
  save(join(out, 'evidence.json'), report);
  save(join(out, 'index.html'), inspectionPage(report));
  return report;
}
