#!/usr/bin/env node
/** Read-only inventory for a frozen, local design_probe run. No aesthetic score. */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inventory } from '../runtime/dist/eval/review.js';
export { inventory };

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , root, id, prior] = process.argv;
  if (!root || !id) throw Error('Usage: node evals/review-run.mjs WORKSPACE RUN_ID [PRIOR_RUN_ID]');
  const result = inventory(root, id, prior);
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'REVIEW_REQUIRED') process.exitCode = 1;
}
