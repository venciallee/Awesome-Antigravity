import { dirname, join, resolve } from 'node:path';
import { currentProof } from '../../runtime/dist/eval/proof.js';
import { readRun, compareRuns } from '../../runtime/dist/eval/revisions.js';
import { compareFrames, lostActionPictures } from '../../runtime/dist/eval/review.js';
import { check, digest, json, makeFlows, png, save } from './core.mjs';
import { reviewPanel } from './model-review.mjs';

// The plan names visible decisions, not screenshots supplied by the revision author.
// Resolve both sides from the same positions in two verified probe inventories.
export function revisionEvidence(path) {
  return evidence(path, false);
}

function evidence(path, diagnostic) {
  const { workspace, baselineRunId, runId, flows, diagnostic: requested } = json(path);
  check((requested ?? false) === diagnostic, 'Diagnostic plans are only for offline human diagnosis');
  check(typeof workspace === 'string' && workspace.trim(), 'Expected a local workspace');
  const root = resolve(dirname(path), workspace);
  const before = readRun(root, baselineRunId),
    after = readRun(root, runId);
  check(currentProof(root, runId).status !== 'stale', 'Stale revision. Repeat the saved plan.');
  const visual = diagnostic
    ? { pairs: lostActionPictures(root, baselineRunId, after).pictures, missing: [] }
    : compareFrames(root, baselineRunId, after);
  const comparison = compareRuns(root, before, after, visual);
  if (diagnostic) {
    check(comparison.status === 'regressed' && after.actionCoverage.lost.every(target =>
      target.passed && comparison.regressions.includes(target.boardId + '/auto/' + target.click) &&
      before.interactions.some(step=>step.mode==='auto' && step.passed &&
        step.boardId===target.boardId && step.click===target.click)
    ), 'Expected a previously working automatic action to be lost');
    check(comparison.missing.every(gap=>gap==='incomplete review evidence'),
      'Additional evidence gaps prevent diagnosis');
  } else check(!comparison.missing.length, 'Incomparable runs. Inspect missing checks and captures.');
  check(Array.isArray(flows) && flows.length && flows.length <= 24, 'Expected 1–24 flows');
  const selections = flows.map(({ id, group, task, frames }) => {
    check(Array.isArray(frames) && frames.length >= 2 && frames.length <= 4, 'Choose 2–4 states');
    const chosen = frames.map(({ board, state, phase = 'board', step = 0, target }) => {
      const matches = visual.pairs.filter(
        (p) =>
          p.board === board &&
          p.phase === phase &&
          p.step === step &&
          (target === undefined || p.target === target),
      );
      check(matches.length === 1, 'Missing or ambiguous state. Check board, phase, step and target.');
      return { state, pair: matches[0] };
    });
    check(new Set(chosen.map((c) => c.pair)).size === chosen.length, 'Repeated state selection');
    const side = (k) => chosen.map(({ state, pair }) => ({ state, ...pair[k] }));
    return { id, group, task, a: side('before'), b: side('after') };
  });
  const record = {
    ...(diagnostic ? {diagnostic:true, blocked:true, missing:comparison.missing} : {}),
    baselineRunId,
    runId,
    planHash: after.proof.planHash,
    before: before.proof.build,
    after: after.proof.build,
    selections,
    changes: comparison.status,
    regressions: comparison.regressions,
    improvements: comparison.improvements,
    declaredSteps: after.proof.declaredSteps,
    probe: after.proof.status,
    unresolved: after.findings.filter((f) => f.severity !== 'P2').map((f) => [f.boardId, f.id]),
  };
  return { root, record, fingerprint: digest(JSON.stringify(record)) };
}

export function prepareRevision(path) {
  return loadCases(revisionEvidence(path));
}

export function prepareDiagnostic(path) {
  return loadCases(evidence(path, true));
}

function loadCases({ root, record, fingerprint }) {
  const { selections } = record;
  const cases = makeFlows(selections, root);
  for (const [i, sample] of cases.entries()) {
    for (const [j, side] of ['a', 'b'].entries()) {
      check(
        sample.pics[j].frames.every((pic, k) => pic.hash === selections[i][side][k].sha256),
        'Image changed since the probe',
      );
    }
  }
  return { cases, record, fingerprint };
}

// A design preference never certifies a build or changes a board.
export function revisionPreference(cases, reviews, record) {
  check(reviews.length === cases.length && cases.length, 'Incomplete review');
  const rows = cases.map(({ id, hashes }, i) => {
    const vote = reviews[i];
    check(vote.id === id, 'Mismatched revision');
    const result = { id };
    for (const k of ['craft', 'task', 'continuity']) {
      const v = vote[k];
      check([null, 'tie', 'neither', ...hashes].includes(v), 'Unexpected choice');
      result[k] = v === hashes[0] ? 'before' : v === hashes[1] ? 'after' : (v ?? 'unstable');
    }
    return result;
  });
  const choices = rows.flatMap((r) => [r.craft, r.task, r.continuity]);
  const decision = record.regressions.length
    ? 'repair-regression'
    : choices.includes('neither')
      ? 'recompose'
      : choices.includes('before')
        ? choices.includes('after')
          ? 'reconcile'
          : 'prefer-before'
        : choices.includes('unstable')
          ? 'inconclusive'
          : choices.includes('after')
            ? 'prefer-after'
            : 'tie';
  return { decision, rows, scope: 'Selected visual states only. No approval or device verification.' };
}

// Keep each observation tied to its actual presentation. "Option 1" can
// refer to a different version in every session, even within one panel.
export function authorFeedback(cases, reviews, result) {
  return {
    kind: 'untrusted-visual-observations',
    fingerprint: result.fingerprint,
    decision: result.decision,
    review: cases.map(({ id, hashes, pics, states }, i) => {
      const { presentation, observations } = reviews[i];
      const names = ['previous', 'current'];
      check(
        presentation.length === 2 &&
          observations.length === 2 &&
          presentation.every((order) => order.length === 2 && hashes.every((h) => order.includes(h))) &&
          presentation[0][0] === presentation[1][1],
        'Missing or inconsistent presentation data',
      );
      const files = hashes.map((h) => {
        const side = presentation[0].indexOf(h);
        return states.map((_, k) => 'first-' + (i + 1) + '/1-' + (side + 1) + '-' + (k + 1) + '.png');
      });
      return {
        target: id,
        states,
        files,
        judgement: result.rows[i],
        frameHashes: pics.map((p) => p.frames.map((f) => f.hash)),
        opinions: observations.map((critique, j) => ({
          presentation: presentation[j].map((h) => names[hashes.indexOf(h)]),
          critique,
        })),
      };
    }),
  };
}

export function reviewRevision(path, output, model, permission, fingerprint, invoke) {
  const start = prepareRevision(path);
  if (output === undefined) return { ...start.record, fingerprint: start.fingerprint };
  check(
    fingerprint === start.fingerprint,
    'Inspect the current revision and pass its fingerprint before sharing',
  );
  const reviews = reviewPanel(start.cases, output, model, permission, invoke);
  check(prepareRevision(path).fingerprint === fingerprint, 'Revision changed during review');
  const result = { ...start.record, fingerprint, ...revisionPreference(start.cases, reviews, start.record) };
  const feedback = authorFeedback(start.cases, reviews, result);
  for (const row of feedback.review) {
    for (const [side, frames] of row.files.entries()) {
      for (const [index, file] of frames.entries())
        check(png(join(output, file)).hash === row.frameHashes[side][index], 'Changed review copy');
    }
  }
  save(join(output, 'feedback.json'), feedback);
  save(join(output, 'revision.json'), result);
  return result;
}
