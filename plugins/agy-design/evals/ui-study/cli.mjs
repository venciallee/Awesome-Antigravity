#!/usr/bin/env node
import { matrixCommand } from './factorial.mjs';
import { join } from 'node:path';
import { check, json, save } from '../visual/core.mjs';
import { freeze, generationInput, prompt, suite, verify } from './plan.mjs';
import { inventory } from './evidence.mjs';
import { capture } from './capture.mjs';
import { panel, readPanel } from './review.mjs';
import { report } from './report.mjs';

const [command, root, ...args] = process.argv.slice(2);
const output = (data) => console.log(JSON.stringify(data, null, 2));
try {
  if(command==='matrix') output(matrixCommand(root,args));
  else if (command === 'list') {
    output(suite.map(({ id, group, viewport, question }) => ({ id, group, viewport, question })));
  } else if (command === 'freeze') {
    const plan = freeze(json(args[0]), args[1] ? json(args[1]) : suite);
    save(join(root, 'plan.json'), plan);
    output({ lock: plan.lock, jobs: plan.jobs.length });
  } else {
    const plan = json(join(root, 'plan.json'));
    verify(plan);
    switch (command) {
      case 'prompt':
        console.log(prompt(plan, args[0]));
        break;
      case 'input':
        output(generationInput(plan, args[0], args[1]));
        break;
      case 'capture':
        check(args[1] === '--trusted-local', 'Review local HTML before using --trusted-local');
        await capture(plan, root, args[0]);
        break;
      case 'panel':
        panel(plan, root, args[0], Number(args[1]), args[2] === undefined ? null : Number(args[2]));
        break;
      case 'report': {
        const rows = inventory(plan, root);
        const panels = args.map((dir) => readPanel(plan, rows, dir));
        output({
          ...report(plan, rows, panels),
          trials: rows.map(({ id, status, errors, pass, stamp, build, duplicateOf }) => ({
            id,
            status,
            errors,
            pass,
            stamp,
            build,
            duplicateOf,
          })),
          votes: panels.filter((p) => p.within === null).flatMap((p) => p.decisions),
        });
        break;
      }
      default:
        throw Error('Use list, freeze, prompt, input, capture, panel or report');
    }
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
