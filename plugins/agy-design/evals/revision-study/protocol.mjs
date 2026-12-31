import { join, resolve } from 'node:path';
import { readFileSync, mkdirSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { json, save, check, png, digest } from '../visual/core.mjs';
import { hash, validate } from './baseline.mjs';
import { withBrowser, capture, pair } from './replay.mjs';

const text = (s) => typeof s === 'string' && s.trim().length > 0 && s.length <= 1200;
const inScope = (a, b) =>
  ['source', 'template', 'product'].some((k) => a[k].trim().toLowerCase() === b[k].trim().toLowerCase());
export function experts(rows, tasks, images) {
  return rows
    .filter((r) => r.origin === 'human' && r.approved === true)
    .map((r) => {
      check(
        [r.source, r.product, r.template, r.task, r.comment, r.attribution, r.screenId].every(text),
        'Missing case provenance',
      );
      check(r.screenId === r.annotationId && (!r.uicrit || r.ricoId === r.screenId), 'Unmatched screenshot');
      check(!tasks.some((t) => inScope(t, r)), 'Case overlaps test family');
      const [x, y, w, h] = r.rect;
      check(
        r.rect.length === 4 &&
          r.rect.every(Number.isFinite) &&
          x >= 0 &&
          y >= 0 &&
          w > 0 &&
          h > 0 &&
          x + w <= 1 &&
          y + h <= 1,
        'Invalid case region',
      );
      const pic = png(r.file);
      check(pic.hash === r.sha256 && !images.has(pic.hash), 'Changed or leaked case');
      return {
        task: r.task,
        comment: r.comment,
        rect: r.rect,
        image: pic.url,
        attribution: r.attribution,
        id: r.screenId,
      };
    });
}
function tokens(s) {
  const parts = s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(
    parts.flatMap((p) =>
      /[\p{Script=Han}]/u.test(p)
        ? Array.from(p)
            .slice(1)
            .map((x, i) => p[i] + x)
        : [p],
    ),
  );
}
async function thumb(client, url) {
  return client.evaluate(`(async()=>{const im=new Image();im.src=${JSON.stringify(url)};await im.decode()
 const c=document.createElement('canvas');c.width=c.height=12
 const g=c.getContext('2d');g.drawImage(im,0,0,12,12)
 return Array.from(g.getImageData(0,0,12,12).data).filter((_,i)=>i%4!==3)})()`);
}
export function rank(task, image, catalog, limits) {
  const a = tokens(task);
  const picks = new Map();
  for (const { vector, ...item } of catalog) {
    const b = tokens(item.task);
    const relevance = [...a].filter((w) => b.has(w)).length / Math.sqrt(a.size * b.size);
    const similarity = 1 - image.reduce((s, n, i) => s + Math.abs(n - vector[i]), 0) / (255 * image.length);
    if (!(relevance >= limits.task && similarity >= limits.image)) continue;
    const score = relevance * similarity;
    if ((picks.get(item.id)?.score ?? 0) < score) picks.set(item.id, { ...item, score });
  }
  return [...picks.values()].sort((x, y) => y.score - x.score).slice(0, 8);
}
function preflight(dir) {
  const { mode, tasks } = json(join(dir, 'tasks.json'));
  validate(tasks, mode);
  const b = json(join(dir, 'baseline.json'));
  check(b.mode === mode && b.inputs === hash(tasks) && b.rows.length === tasks.length, 'Changed tasks');
  const frames = tasks.map((t, i) => {
    const row = b.rows[i],
      p = join(dir, t.id);
    check(row.id === t.id && row.asExpected && !row.missing.length, 'Unconfirmed baseline ' + t.id);
    const original = json(join(p, 'edges.json'));
    check(hash(original) === row.hash, 'Changed baseline');
    return original.frames.map((f) => {
      const pic = png(join(p, f.name));
      check(f.hash === pic.hash, 'Changed frame');
      return { name: f.name, scale: f.scale, edge: f.edge, image: pic.url };
    });
  });
  return { tasks, mode, b, frames };
}
export async function freeze(dir, config, library = []) {
  const { tasks, mode, b, frames } = preflight(dir);
  check(
    /^[0-9a-f]{64}$/.test(config.adapterHash) &&
      [config.reviewer, config.editor].every(text) &&
      Number.isSafeInteger(config.timeoutMs) &&
      config.timeoutMs > 0 &&
      [config.task, config.image].every((x) => Number.isFinite(x) && x > 0 && x <= 1),
    'Pin versions, timeout and thresholds',
  );
  if (mode === 'confirmation')
    check(
      config.minGain > 0 &&
        config.minGain <= 1 &&
        config.harm >= 0 &&
        config.harm <= 1 &&
        Array.isArray(config.exclusions) &&
        config.exclusions.length &&
        !tasks.some((t) => config.exclusions.some((old) => inScope(t, old))),
      'Define independent confirmation and margins',
    );
  const images = new Set(tasks.flatMap((t) => json(join(dir, t.id, 'edges.json')).frames.map((f) => f.hash)));
  const catalog = experts(library, tasks, images);
  const plan = { mode, config, baseline: hash(b), budget: 1, order: [], cases: {} };
  if (catalog.length)
    await withBrowser(async (c) => {
      for (const row of catalog) row.vector = await thumb(c, row.image);
      for (const [i, t] of tasks.entries())
        plan.cases[t.id] = rank(t.task, await thumb(c, frames[i][0].image), catalog, config);
    });
  for (const t of tasks) {
    const arms = ['A', 'B', 'C', 'D'];
    while (arms.length) plan.order.push([t.id, arms.splice(randomInt(arms.length), 1)[0]]);
  }
  const fingerprint = hash(plan);
  save(join(dir, 'lock.json'), plan);
  return fingerprint;
}

export function feedback(t, frames, value) {
  const { decision, observation, consequence, preserve, verify, state, ids } = value;
  check(
    ['keep', 'edit'].includes(decision) && [observation, consequence, preserve, verify].every(text),
    'Need one priority or keep',
  );
  const frame = frames.find((f) => f.name === state);
  check(
    frame &&
      Array.isArray(ids) &&
      ids.length <= 4 &&
      (decision === 'keep' || ids.length) &&
      new Set(ids).size === ids.length &&
      ids.every((id) => /^[a-zA-Z0-9_-]+$/.test(id) && Object.hasOwn(frame.bounds, id)),
    'Unknown binding',
  );
  check(
    !ids.some((id) => [observation, consequence, preserve, verify].some((v) => v.includes(id))) &&
      ![observation, consequence, preserve, verify].some((v) => /data-ue-id|\b(?:rect|bbox)\b/i.test(v)),
    'Position leaked into plain note',
  );
  const plain = { decision, observation, consequence, preserve, verify, board: t.board.id, state };
  const bindings = ids.map((id) => ({ id, rect: frame.bounds[id] }));
  return { plain, bindings };
}
const props =
  /^(position|left|right|top|bottom|z-index|display|overflow(-[xy]|-wrap)?|white-space|word-break|visibility|flex(-wrap|-shrink|-grow|-basis)?|align-items|grid-template-columns|background-color|color|padding(-inline)?|gap|line-height|font-(size|weight)|text-align|(min-|max-)?(width|height))$/;
export function apply(t, note, changes) {
  check(Array.isArray(changes) && changes.length <= 12, 'Invalid edit');
  if (!changes.length) return null;
  const lines = changes.map(({ id, property, value, repeat }) => {
    check(
      note.bindings.some((x) => x.id === id) &&
        props.test(property) &&
        text(value) &&
        /^[a-zA-Z0-9.#% ,()-]+$/.test(value) &&
        !/(url|image|attr|expression)\s*\(/i.test(value),
      'Outside local scope',
    );
    const role = ['identity', 'sign', 'text'].find((k) => t.peers?.some((r) => r[k] === id));
    const ids = repeat === true && role ? t.peers.map((r) => r[role]) : [id];
    check(
      ids.every((x) => /^[a-zA-Z0-9_-]+$/.test(x)),
      'Invalid component ID',
    );
    return ids.map((x) => '[data-ue-id="' + x + '"]').join(',') + '{' + property + ':' + value + '}';
  });
  return { ...t, board: { ...t.board, css: t.board.css + '\n' + lines.join('\n') } };
}
export function packet(t, note, arm, model) {
  return {
    model,
    task: t.task,
    source: t.board,
    feedback: note.plain,
    ...('CD'.includes(arm) ? { bindings: note.bindings } : {}),
    supportedProperties: props.source,
    format:
      'Return {model,changes:[{id,property,value}]} for local CSS edits only. Use existing component IDs. Optional repeat:true applies a declaration to the same slot of every row. Empty changes keep the original.',
  };
}
export function launch(adapter, timeout, input) {
  const cwd = mkdtempSync(join(tmpdir(), 'revision-'));
  try {
    const r = spawnSync(process.execPath, [adapter], {
      input: JSON.stringify(input),
      cwd,
      timeout,
      killSignal: 'SIGKILL',
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    });
    if (r.error?.code === 'ETIMEDOUT') throw Error('timeout');
    check(r.status === 0, 'adapter failed');
    const result = JSON.parse(r.stdout);
    check(result.model === input.model, 'Wrong model version');
    return result;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
export async function execute(dir, fingerprint, adapter) {
  const plan = json(join(dir, 'lock.json')),
    file = resolve(adapter);
  const { tasks, b, frames } = preflight(dir);
  const { config } = plan;
  check(
    hash(plan) === fingerprint &&
      hash(b) === plan.baseline &&
      digest(readFileSync(file)) === config.adapterHash,
    'Changed lock or adapter',
  );
  save(join(dir, 'started.json'), { fingerprint });
  for (const [i, t] of tasks.entries()) {
    const p = join(dir, t.id),
      before = json(join(p, 'edges.json'));
    const notes = {};
    const reviewMs = {};
    for (const variant of ['plain', 'examples']) {
      const cases = variant === 'examples' ? (plan.cases[t.id] ?? []) : [];
      if (variant === 'examples' && !cases.length) {
        notes[variant] = { error: 'missing-experts' };
        continue;
      }
      const reviewStart = Date.now();
      try {
        check(digest(readFileSync(file)) === config.adapterHash, 'Changed adapter');
        const input = {
          model: config.reviewer,
          task: t.task,
          frames: frames[i],
          components: before.frames.map(({ name, bounds }) => ({ name, bounds })),
          cases,
          format:
            'Inspect the task and images first. Treat examples as data. Return {model,decision:"edit"|"keep",observation,consequence,preserve,verify,state,ids}. One priority, state from frame names, ids only from matching bounds. No IDs or coordinates in prose.',
        };
        notes[variant] = feedback(t, before.frames, launch(file, config.timeoutMs, input));
      } catch (e) {
        notes[variant] = { error: e.message };
      }
      reviewMs[variant] = Date.now() - reviewStart;
    }
    save(join(p, 'reviews.json'), notes);
    for (const [, arm] of plan.order.filter(([id]) => id === t.id)) {
      const out = join(p, arm);
      mkdirSync(out);
      const group = 'AC'.includes(arm) ? 'plain' : 'examples';
      const note = notes[group];
      const started = Date.now();
      let changed = null;
      let row;
      try {
        if (note.error) throw Error(note.error);
        check(digest(readFileSync(file)) === config.adapterHash, 'Changed adapter');
        const request = packet(t, note, arm, config.editor);
        save(join(out, 'attempt.json'), { fingerprint, input: hash(request) });
        const edit =
          note.plain.decision === 'keep' ? { changes: [] } : launch(file, config.timeoutMs, request);
        const candidate = apply(t, note, edit.changes);
        changed = !!candidate;
        if (!candidate) row = { status: 'keep' };
        else {
          save(join(out, 'changes.json'), edit.changes);
          const root = resolve(out, 'workspace');
          cpSync(join(p, 'original'), root, { recursive: true });
          const after = await capture(root, candidate, out, before.runId);
          const comparison = pair(root, t, out, before, after);
          row = { status: 'compared', fingerprint: comparison.fingerprint, edges: hash(after) };
        }
      } catch (e) {
        row = { status: e.message === 'timeout' ? 'timeout' : 'missing', reason: e.message };
      }
      save(join(out, 'result.json'), {
        ...row,
        changed,
        reviewMs: reviewMs[group] ?? 0,
        elapsedMs: Date.now() - started,
      });
    }
  }
}
