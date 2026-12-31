import { createHash, randomInt } from 'node:crypto';
import { readFileSync, lstatSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const bundled = fileURLToPath(new URL('./library', import.meta.url));
export const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
export const digest = (data) => createHash('sha256').update(data).digest('hex');
export function check(ok, error) {
  if (!ok) throw Error(error);
}
export function save(path, data) {
  writeFileSync(
    path,
    typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2),
    { flag: 'wx', mode: 0o600 },
  );
}
function key(s) {
  check(typeof s === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(s), 'Use short lowercase identifiers');
  return s;
}
export function png(path) {
  const stat = lstatSync(path);
  check(stat.isFile() && stat.size <= 16 * 1024 * 1024, 'Expected local PNG up to 16 MiB');
  check(stat.size >= 45, 'Invalid or oversized PNG');
  const bytes = readFileSync(path);
  const w = bytes.readUInt32BE(16),
    h = bytes.readUInt32BE(20);
  check(
    bytes.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452' &&
      bytes.subarray(-12).toString('hex') === '0000000049454e44ae426082' &&
      w &&
      h &&
      w * h <= 16e6 &&
      Math.max(w, h) <= 8192,
    'Invalid or oversized PNG',
  );
  return { w, h, hash: digest(bytes), url: 'data:image/png;base64,' + bytes.toString('base64') };
}

export function search(query, dir = bundled, profile) {
  const words = new Set(
    query
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  );
  const catalog = json(join(dir, 'catalog.json'));
  const builtIn = resolve(dir) === resolve(bundled);
  const seen = new Set();
  return catalog
    .map((item) => {
      const { id, tags, cue, risk } = item;
      check(
        !seen.has(key(id)) &&
          typeof cue === 'string' &&
          cue &&
          typeof risk === 'string' &&
          risk &&
          Array.isArray(tags) &&
          tags.every((t) => typeof t === 'string') &&
          (builtIn || [item.source, item.rights].every((s) => typeof s === 'string' && s.trim())),
        'Invalid or duplicate reference',
      );
      seen.add(id);
      const path = resolve(dir, id + '.png');
      const matches = [...new Set(tags.map((t) => t.toLowerCase()))].filter((t) => words.has(t));
      if (!matches.length) return { matches };
      const { hash } = png(path);
      const votes = profile?.votes?.[hash] ?? 0;
      check(Number.isSafeInteger(votes), 'Invalid feedback');
      return { id, path, cue, risk, matches, votes, score: matches.length + Math.tanh(votes / 3) * 0.4 };
    })
    .filter((r) => r.matches.length)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}

export function loadCases(path) {
  const spec = json(path);
  const seen = new Set();
  const seenPairs = new Set();
  let total = 0;
  check(Array.isArray(spec) && spec.length && spec.length <= 100, 'Expected 1–100 trials');
  return spec.map(({ id, group, task, a, b, refs, states }) => {
    key(group);
    check(
      !seen.has(key(id)) && typeof task === 'string' && task.trim() && task.length <= 600,
      'Invalid trial',
    );
    seen.add(id);
    if (states !== undefined) {
      check(Array.isArray(states) && states.length === 2 && states.every(s => typeof s === 'string' && s.trim() && s.length <= 80), 'Identify both states');
      check(states[0] === states[1], 'Compare the same task state before judging a design change');
      task += '\nVisible task state: ' + states[0];
    }
    const pics = [a, b].map((p) => png(resolve(dirname(path), p)));
    total += pics[0].url.length + pics[1].url.length;
    check(total <= 96 * 1024 * 1024, 'Split large sets into batches');
    const [x, y] = pics;
    check(x.hash !== y.hash && x.w === y.w && x.h === y.h, 'Need distinct screenshots at equal size: ' + id);
    const hashes = pics.map((p) => p.hash);
    const identity = [...hashes].sort().join('');
    check(!seenPairs.has(identity), 'Duplicate screenshot pair: ' + id);
    seenPairs.add(identity);
    if (refs)
      check(
        Array.isArray(refs) && refs.length === 2 && refs.every((r) => key(r)) && refs[0] !== refs[1],
        'Invalid reference attribution',
      );
    const pair = digest(JSON.stringify([id, group, task, hashes, refs]));
    return { id, group, task, pics, hashes, refs, pair };
  });
}

// A paired flow is a single observation. Its frames stay in task order even
// when the two alternatives swap sides. Retained, identical frames are valid.
export function loadFlows(path) {
  return makeFlows(json(path), dirname(path));
}

// Product comparisons are explicitly selected. A normal flow review never
// follows extra paths supplied in a case file.
export function loadProductFlows(path) {
  const specs = json(path);
  const cases = makeFlows(specs, dirname(path));
  let total = 0;
  return cases.map((trial, i) => {
    const frames = specs[i].reference;
    check(Array.isArray(frames) && frames.length === trial.states.length, 'Supply one reference per state');
    const reference = frames.map((frame, j) => {
      check(frame?.state === trial.states[j] && typeof frame.file === 'string' && frame.file.length,
        'Match reference state labels in order');
      const image = png(resolve(dirname(path), frame.file));
      const view = trial.pics[0].frames[j];
      check(image.w === view.w && image.h === view.h, 'Match reference viewport and scale');
      total += image.url.length;
      check(total <= 48 * 1024 * 1024, 'Split large reference sets');
      return image;
    });
    const referenceHashes = reference.map(image => image.hash);
    const pair = digest(JSON.stringify(['product', trial.pair, referenceHashes]));
    return {...trial, pair, reference, referenceHashes};
  });
}

export function makeFlows(specs, base) {
  check(Array.isArray(specs) && specs.length > 0 && specs.length <= 24, 'Expected 1–24 flows');
  const seen = new Set(), pairs = new Set();
  let total = 0;
  return specs.map(({ id, group, task, a, b }) => {
    key(group);
    check(!seen.has(key(id)) && typeof task === 'string' && task.trim() && task.length <= 600, 'Invalid flow');
    seen.add(id);
    check(Array.isArray(a) && a.length >= 2 && a.length <= 4 && Array.isArray(b) && b.length === a.length,
      'Match 2–4 ordered states on each side');
    const states = a.map((s,i) => {
      check(typeof s?.state === 'string' && s.state.trim() && s.state.length <= 80 && s.state === b[i]?.state,
        'Supply matching state labels in the same order');
      return s.state;
    });
    check(new Set(states).size === states.length, 'Use distinct labels for repeat visits');
    const pics = [a,b].map(side => {
      const frames = side.map(({ file }) => {
        check(typeof file === 'string' && file.length > 0,'Missing frame file');
        const image = png(resolve(base,file));
        total += image.url.length;
        check(total <= 96 * 1024 * 1024, 'Split large sets into batches');
        return image;
      });
      return { frames, hash: digest(JSON.stringify(frames.map(f => f.hash))) };
    });
    check(pics[0].frames.every(({w,h},i)=>w===pics[1].frames[i].w && h===pics[1].frames[i].h),
      'Match viewport and scale at every state');
    const hashes=pics.map(p=>p.hash), signature=[...hashes].sort().join('');
    check(hashes[0]!==hashes[1] && !pairs.has(signature),'Need distinct flows without duplicate comparisons');
    pairs.add(signature);
    const pair = digest(JSON.stringify([id,group,task,states,hashes]));
    return {id,group,task,states,pair,pics,hashes};
  });
}

// A different question can reverse the verdict even with identical screenshots.
export function checkRevision(original, revised) {
  for (const trial of revised) {
    const prior = original.find((item) => item.id === trial.id);
    check(
      prior && prior.task === trial.task && prior.group === trial.group,
      'Restore the original trial ID, group and exact brief: ' + trial.id,
    );
    check(
      prior.pics[0].w === trial.pics[0].w && prior.pics[0].h === trial.pics[0].h,
      'Restore the original viewport and scale: ' + trial.id,
    );
    check(
      trial.hashes.some((hash) => !prior.hashes.includes(hash)),
      'Missing new render: ' + trial.id,
    );
  }
  return revised;
}

export function ballot(cases) {
  return cases.map(({ pair, task, pics }) => ({
    pair,
    task,
    images: randomInt(2) ? [...pics].reverse() : pics,
  }));
}

const outcomes = ['tie', 'neither'];
export function validate(cases, report, actor) {
  check(
    report.version === 1 &&
      report.actor === actor &&
      Array.isArray(report.rows) &&
      report.rows.length === cases.length,
    'Missing or invalid ' + actor + ' report',
  );
  return cases.map(({ pair, hashes, task, referenceHashes }) => {
    const row = report.rows.find((r) => r.pair === pair);
    check(
      row &&
        (actor !== 'model' || row.brief === task) &&
        Array.isArray(row.order) &&
        row.order.length === 2 &&
        new Set(row.order).size === 2 &&
        hashes.every((h) => row.order.includes(h)) &&
        typeof row.why === 'string' &&
        row.why.trim() &&
        row.why.length <= (actor === 'model' ? 2000 : 500) &&
        (!referenceHashes || (
          JSON.stringify(row.referenceHashes)===JSON.stringify(referenceHashes) &&
          [row.product, row.continuity].every(v=>[...hashes,...outcomes].includes(v))
        )) &&
        [row.craft, row.task].every((v) => [...hashes, ...outcomes].includes(v)),
      'Invalid ballot or changed trial',
    );
    return row;
  });
}
export function next(row, cycle) {
  check([0, 1, 2].includes(cycle), 'Invalid cycle');
  const { craft, task } = row;
  if (craft === 'neither' || task === 'neither') return cycle < 2 ? 'regenerate' : 'stop';
  if (craft === 'tie' && task === 'tie') return 'undecided';
  if (craft !== task && ![craft, task].includes('tie')) return cycle < 2 ? 'synthesize' : 'stop';
  return 'shortlist';
}
export function consensus(cases, first, swapped) {
  const a = validate(cases, first, 'model');
  const b = validate(cases, swapped, 'model');
  return a.map((r, i) => {
    check(r.order[0] === b[i].order[1], 'Need reversed order for ' + cases[i].id);
    return { row: r, stable: r.craft === b[i].craft && r.task === b[i].task };
  });
}

// Compare releases only when A and B have the same meaning across the input trials.
export function tally(cases, report) {
  const rows = validate(cases, report, 'human');
  const totals = Object.create(null);
  for (const [i, { group, hashes }] of cases.entries()) {
    const counts = (totals[group] ??= {
      craft: { a: 0, b: 0, tie: 0, neither: 0 },
      task: { a: 0, b: 0, tie: 0, neither: 0 },
    });
    for (const k of ['craft', 'task']) {
      const choice = rows[i][k];
      counts[k][['a', 'b'][hashes.indexOf(choice)] ?? choice]++;
    }
  }
  return totals;
}

export function compare(cases, human, first, swapped) {
  const h = validate(cases, human, 'human');
  const a = validate(cases, first, 'model');
  const b = validate(cases, swapped, 'model');
  const rows = cases.map(({ id, group }, i) => {
    check(a[i].order[0] === b[i].order[1], 'Need reversed order for ' + id);
    const row = { id, group };
    for (const k of ['craft', 'task']) {
      const stable = a[i][k] === b[i][k];
      row[k] = { stable, agrees: stable && a[i][k] === h[i][k] };
    }
    return row;
  });
  const summarize = (subset) =>
    Object.fromEntries(
      ['craft', 'task'].map((k) => [
        k,
        {
          n: subset.length,
          stable: subset.filter((r) => r[k].stable).length,
          agreed: subset.filter((r) => r[k].agrees).length,
        },
      ]),
    );
  return {
    overall: summarize(rows),
    groups: Object.fromEntries(
      [...new Set(rows.map((r) => r.group))].map((g) => [g, summarize(rows.filter((r) => r.group === g))]),
    ),
    rows,
  };
}

// Consent is checked at the command boundary. Keep no raw comments or user identifiers.
export function learn(cases, human, dir, prior = { version: 1, pairs: [], votes: {} }) {
  const rows = validate(cases, human, 'human');
  check(prior.version === 1 && Array.isArray(prior.pairs) && prior.votes, 'Invalid profile');
  const validHash = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
  check(
    prior.pairs.every(validHash) &&
      Object.entries(prior.votes).every(([hash, count]) => validHash(hash) && Number.isSafeInteger(count)),
    'Invalid profile contents',
  );
  const pairs = new Set(prior.pairs);
  const votes = { ...prior.votes };
  for (const [i, { hashes, refs }] of cases.entries()) {
    const row = rows[i];
    if (!refs || row.task !== row.craft || outcomes.includes(row.craft)) continue;
    const key = digest([...hashes].sort().join(''));
    if (pairs.has(key)) continue;
    const ids = refs.map((ref) => png(resolve(dir, ref + '.png')).hash);
    check(ids[0] !== ids[1], 'Identical references');
    pairs.add(key);
    ids.forEach((hash, j) => {
      votes[hash] = (votes[hash] ?? 0) + (hashes[j] === row.craft ? 1 : -1);
    });
  }
  return { version: 1, pairs: [...pairs], votes };
}
