#!/usr/bin/env node
/** Read-only inventory for a frozen, local design_probe run. No aesthetic score. */
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

function within(root, file) {
  const target = realpathSync(join(root, file));
  if (!target.startsWith(root + sep)) throw Error('Evidence outside its run');
  return target;
}

function load(workspace, id) {
  if (!/^run-[0-9]+$/.test(id)) throw Error('Expected a run ID');
  const dir = within(realpathSync(workspace), '.design/.eval/' + id);
  const report = JSON.parse(readFileSync(within(dir, 'report.json'), 'utf8'));
  if (report.runId !== id) throw Error('Mismatched run ID');
  return { dir, report };
}

const sequence = r => (r.interactions ?? []).map(step => {
  if (!step.boardId || typeof step.click !== 'string' || !['journey', 'auto'].includes(step.mode)) {
    throw Error('Invalid action identity');
  }
  return JSON.stringify([step.boardId, step.mode, step.click]);
});

export function inventory(workspace, runId, previousId) {
  const { dir, report } = load(workspace, runId);
  const gaps = [];
  const images = [];
  const failed = [];
  const seen = new Set();
  const byBoard = new Map();
  function capture(board, name, kind) {
    if (!name || !/^(shots|steps)\/[^/\\]+\.png$/.test(name) || !name.startsWith(kind + '/')) {
      gaps.push(board + ': missing ' + kind);
      return;
    }
    try {
      const path = within(dir, name);
      if (seen.has(path)) throw Error('Reused file');
      const stat = statSync(path);
      if (!stat.isFile() || stat.size > 128 * 1024 * 1024) throw Error('Invalid capture');
      const bytes = readFileSync(path);
      if (bytes.length < 33 || bytes.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452') {
        throw Error('Invalid PNG header');
      }
      const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
      if (!width || !height) throw Error('Empty image');
      seen.add(path);
      images.push({ board, file: relative(dir, path), width, height,
        sha256: createHash('sha256').update(bytes).digest('hex') });
    } catch {
      gaps.push(board + ': unavailable, invalid or reused ' + name);
    }
  }
  const prefix = '.design/.eval/' + runId + '/';
  for (const [board, file] of Object.entries(report.screenshots ?? {})) {
    byBoard.set(board, 0);
    capture(board, typeof file === 'string' && file.startsWith(prefix) ? file.slice(prefix.length) : '', 'shots');
  }
  for (const board of Object.keys(report.metrics ?? {})) {
    if (!byBoard.has(board)) gaps.push('Missing board capture ' + board);
  }
  if (!byBoard.size || report.engine?.chromiumAvailable !== true) gaps.push('No live board captures');
  const actions = sequence(report);
  if (!actions.length) gaps.push('No click evidence');
  for (const [i, step] of (report.interactions ?? []).entries()) {
    if (step.passed !== true) failed.push(actions[i]);
    if (!byBoard.has(step.boardId)) gaps.push('Uncaptured board ' + step.boardId);
    else byBoard.set(step.boardId, byBoard.get(step.boardId) + 1);
    if (step.mode === 'journey') capture(step.boardId, step.screenshot, 'steps');
  }
  if (!report.interactions?.some(s => s.mode === 'journey')) gaps.push('No explicit journey');
  if (previousId === runId) throw Error('Expected a different baseline');
  if (previousId) {
    const prior = load(workspace, previousId).report;
    for (const board of Object.keys(prior.screenshots ?? {})) {
      if (!byBoard.has(board)) gaps.push('Removed board ' + board);
    }
    // Preserve repeated actions and journey order, but allow new steps in between.
    const remaining = [...actions];
    let last = -1;
    for (const key of sequence(prior)) {
      const ordered = JSON.parse(key)[1] === 'journey';
      const pos = remaining.indexOf(key, ordered ? last + 1 : 0);
      if (pos === -1) gaps.push('Missing or reordered ' + key);
      else {
        remaining[pos] = null;
        if (ordered) last = pos;
      }
    }
  }
  if (report.passed !== true || report.p0Count !== 0 || report.p1Count !== 0 ||
      report.findings?.some(f => ['P0', 'P1'].includes(f.severity))) failed.push('probe');
  return { runId, previousId, status: failed.length ? 'BLOCKED' : gaps.length ? 'INCOMPLETE' : 'REVIEW_REQUIRED',
    clicksByBoard: Object.fromEntries(byBoard), images, failed, gaps };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , root, id, prior] = process.argv;
  if (!root || !id) throw Error('Usage: node evals/review-run.mjs WORKSPACE RUN_ID [PRIOR_RUN_ID]');
  const result = inventory(root, id, prior);
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'REVIEW_REQUIRED') process.exitCode = 1;
}
