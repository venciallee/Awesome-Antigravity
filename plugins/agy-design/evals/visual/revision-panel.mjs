import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { check, json } from './core.mjs';
import { prepareRevision, prepareDiagnostic } from './revision.mjs';
import { issue, decode } from '../revision-study/ballot.mjs';
import { dimensions } from '../revision-study/analysis.mjs';

function loadPanel(plan) {
  const diagnostic = json(plan).diagnostic === true;
  const panel = diagnostic ? prepareDiagnostic(plan) : prepareRevision(plan);
  const flags = diagnostic
    ? { diagnostic: true, blocked: true, regressions: panel.record.regressions, missing: panel.record.missing }
    : {};
  return { ...panel, flags, arm: diagnostic ? 'diagnostic' : 'revision' };
}

// Reuse the offline study's locked primary and diagnostic votes. Only the
// coordinator has the position key, run identities and probe outcomes.
export function issueRevision(plan, folder, reviewer, file) {
  check(!existsSync(file), 'Use a new HTML file');
  const { cases, fingerprint, flags, arm } = loadPanel(plan);
  const entries = cases.map(({ id, task, states, pics }) => ({
    id,
    task,
    states,
    arm,
    stamp: fingerprint,
    pics: pics.map((side) => side.frames.map((frame) => frame.url)),
  }));
  issue(folder, reviewer, 'panel', entries, file);
  return { fingerprint, flows: entries.length, ...flags };
}

export function tallyRevision(plan, folder, files) {
  const { cases, fingerprint, record, flags, arm } = loadPanel(plan);
  check(files.length, 'Supply the saved review files');
  const reviewers = new Set();
  const answers = files.flatMap((file) => {
    const response = json(file);
    check(typeof response.token === 'string' && /^[a-f0-9-]{36}$/.test(response.token), 'Invalid ticket');
    const key = json(join(folder, 'keys', response.token + '.json'));
    check(key.kind === 'panel' && !reviewers.has(key.person), 'Duplicate reviewer or wrong role');
    reviewers.add(key.person);
    check(
      key.map.length === cases.length &&
        key.map.every(
          (slot, i) =>
            slot.arm === arm &&
            slot.stamp === fingerprint &&
            slot.id === cases[i].id &&
            (slot.swap === 0 || slot.swap === 1),
        ),
      'Review does not match this revision',
    );
    return decode(key, response);
  });
  const counts = cases.map(({ id }) => {
    const votes = answers.filter((row) => row.id === id);
    const totals = Object.fromEntries(
      dimensions.filter(k=>arm!=='diagnostic'||k!=='delivery').map((k) => [
        k,
        Object.fromEntries(
          ['before', 'after', 'tie', 'neither'].map((v) => [v, votes.filter((row) => row[k] === v).length]),
        ),
      ]),
    );
    return { id, totals };
  });
  return {
    fingerprint,
    ...flags,
    reviewers: reviewers.size,
    counts,
    probe: record.probe,
    regressions: record.regressions,
    unresolved: record.unresolved,
    scope:
      'Human preferences on the selected states only. Verify independence separately. Votes cannot clear regressions or approve a design.',
  };
}
