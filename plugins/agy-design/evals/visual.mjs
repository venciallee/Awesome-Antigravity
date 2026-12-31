#!/usr/bin/env node
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  ballot,
  bundled,
  check,
  checkRevision,
  compare,
  consensus,
  tally,
  json,
  learn,
  loadCases,
  loadFlows,
  loadProductFlows,
  next,
  save,
  search,
  validate,
} from './visual/core.mjs';
import {critique} from './visual/critique.mjs';
import {reviewPanel} from './visual/model-review.mjs';
import { page } from './visual/review.mjs';
import { fidelity } from './visual/fidelity.mjs';

const [command, arg, b, c, d, e, f] = process.argv.slice(2);
const output = (value) => console.log(JSON.stringify(value, null, 2));
function createPanel(cases, folder) {
  mkdirSync(folder, { mode: 0o700 });
  const deck = ballot(cases);
  save(join(folder, 'blind.html'), page(deck));
  for (const pass of ['first', 'reverse']) {
    const target = join(folder, pass);
    mkdirSync(target, { mode: 0o700 });
    const rows = deck.map(({ pair, task, images }, i) => {
      const shown = pass === 'first' ? images : [...images].reverse();
      shown.forEach((img, j) => saveBytes(target, i, j, img));
      return { pair, brief: task, order: shown.map((pic) => pic.hash), craft: null, task: null, why: '' };
    });
    save(join(target, 'ballot.json'), { version: 1, actor: 'model', rows });
  }
}
function saveBytes(target, i, j, img) {
  const bytes = Buffer.from(img.url.split(',')[1], 'base64');
  save(join(target, i + 1 + '-' + (j + 1) + '.png'), bytes);
}

try {
  switch (command) {
    case 'inherit': {
      const {inheritance}=await import('./visual/inheritance.mjs');
      const result=await inheritance(arg);
      output(result);
      if (!result.verified) process.exitCode=1;
      break;
    }
    case 'inspect': {
      const {inspect}=await import('./visual/inspect.mjs');
      output(await inspect(arg,b));
      break;
    }
    case 'calibrate': {
      const {calibrate}=await import('./visual/calibration.mjs');
      output(calibrate(arg));
      break;
    }
    case 'find':
      output(search(arg, b === '-' ? bundled : b, c ? json(c) : undefined));
      break;
    case 'revision-panel': {
      const {issueRevision}=await import('./visual/revision-panel.mjs');
      check(process.argv.length===7, 'Use revision-panel PLAN KEY_DIR REVIEWER OUT_HTML');
      output(issueRevision(arg,b,c,d));
      break;
    }
    case 'revision-tally': {
      const {tallyRevision}=await import('./visual/revision-panel.mjs');
      output(tallyRevision(arg,b,process.argv.slice(5)));
      break;
    }
    case 'revision-review': {
      const {reviewRevision} = await import('./visual/revision.mjs');
      output(reviewRevision(arg,b,c,d,e));
      break;
    }
    case 'critique':
      output(critique(arg,b,c,d));
      break;
    case 'agreement': {
      const {agreement} = await import('./visual/agreement.mjs');
      const load=Array.isArray(json(arg)?.[0]?.a)?loadFlows:loadCases;
      output(agreement(load(arg),process.argv.slice(4)));
      break;
    }
    case 'product-review':
      output(reviewPanel(loadProductFlows(arg), b, c, d));
      break;
    case 'flow-review':
      output(reviewPanel(loadFlows(arg), b, c, d));
      break;
    case 'model-review':
      output(reviewPanel(loadCases(arg), b, c, d));
      break;
    case 'panel':
      createPanel(loadCases(arg), b);
      break;
    case 'recheck':
      createPanel(checkRevision(loadCases(arg), loadCases(b)), c);
      break;
    case 'tally':
      output(tally(loadCases(arg), json(b)));
      break;
    case 'compare':
      output(compare(loadCases(arg), json(b), json(c), json(d)));
      break;
    case 'route': {
      const trials = loadCases(arg);
      const report = json(b);
      check(['model', 'human'].includes(report.actor), 'Unknown actor');
      const reviews =
        report.actor === 'model'
          ? consensus(trials, report, json(d))
          : validate(trials, report, 'human').map((row) => ({ row, stable: true }));
      output(
        reviews.map(({ row: r, stable }, i) => {
          const decision = stable ? next(r, Number(c)) : 'independent-review';
          const trial = trials[i];
          const winner =
            decision === 'shortlist' ? trial.hashes.find((h) => h === r.craft || h === r.task) : null;
          const side = (value) => ['a', 'b'][trial.hashes.indexOf(value)] ?? value;
          return {
            id: trial.id,
            decision,
            winner,
            craft: side(r.craft),
            task: side(r.task),
            why: r.why,
            ...(stable ? {} : { warning: 'Reversed judgment differs. Do not promote.' }),
          };
        }),
      );
      break;
    }
    case 'learn':
      check(d === '--consent' && process.argv.length <= 9, 'Explicit consent required after the output path');
      save(c, learn(loadCases(arg), json(b), !e || e === '-' ? bundled : e, f ? json(f) : undefined));
      break;
    case 'diff':
      output(await fidelity(arg, b));
      break;
    default:
      throw Error('See evals/visual/README.md: inspect | inherit | calibrate | find | panel | model-review | critique | revision-panel | revision-tally | revision-review | product-review | flow-review | agreement | recheck | tally | compare | route | learn | diff');
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
