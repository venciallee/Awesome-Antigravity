#!/usr/bin/env node
/** Drive trusted, local, simulated previews. Never point this at a production application. */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findChromiumBinary, RawCdpClient } from '../../runtime/dist/export/cdp.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// These functions are serialized for Chrome. All supplied inputs are data.
function targetPoint(selector) {
  const matches = document.querySelectorAll(selector);
  if (matches.length !== 1) return { error: 'Expected one target, got ' + matches.length };
  const el = matches[0];
  el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  const rect = el.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const hit = document.elementFromPoint(x, y);
  if (!hit || !el.contains(hit) || el.matches(':disabled')) return { error: 'Target blocked or disabled' };
  return { x, y };
}

function observe({ selector, attribute }) {
  const nodes = document.querySelectorAll(selector);
  if (nodes.length !== 1) return null;
  const el = nodes[0];
  if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
  return attribute ? el.getAttribute(attribute) : el.innerText.trim();
}

export async function replay(preview, plan, outputDir) {
  const { width, height, steps, input = 'pointer' } = plan;
  if (!['pointer', 'keyboard'].includes(input)) throw Error('Unknown input mode');
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 4096) ||
      !Array.isArray(steps) || !steps.length) throw Error('A viewport and nonempty steps are required');
  for (const step of steps) {
    if (typeof step.click !== 'string' || !step.click || !step.expect?.selector ||
        typeof step.expect.value !== 'string') throw Error('Each click needs an exact visible outcome');
  }
  const chromePath = findChromiumBinary();
  if (!chromePath) throw Error('Chromium is required for interaction evidence');
  const client = new RawCdpClient({ chromePath, width, height, timeoutMs: 15000 });
  const errors = [];
  const html = readFileSync(preview);
  const result = { previewDigest: sha(html), planDigest: sha(JSON.stringify(plan)), width, height, steps: [], errors };
  mkdirSync(outputDir);
  const run = (fn, arg) => client.evaluate('(' + fn.toString() + ')(' + JSON.stringify(arg) + ')');
  try {
    await client.launch();
    await client.send('Network.enable');
    await client.send('Network.setBlockedURLs', { urls: ['http://*', 'https://*', 'ws://*', 'wss://*'] });
    await client.setViewport(width, height, 1, width <= 520);
    client.on('Runtime.exceptionThrown', ({ exceptionDetails: ex }) => errors.push(ex.exception?.description || ex.text));
    client.on('Runtime.consoleAPICalled', ({ type, args }) => {
      if (type === 'error') errors.push(args.map(arg => arg.value ?? arg.description).join(' '));
    });
    await client.navigate(pathToFileURL(preview).href);
    const key = async (key, windowsVirtualKeyCode) => {
      for (const type of ['keyDown', 'keyUp']) {
        const text = type === 'keyDown' && key === 'Enter' ? String.fromCharCode(13) : '';
        await client.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode, text });
      }
    };
    const save = async name => {
      const png = await client.screenshot();
      writeFileSync(join(outputDir, name + '.png'), png);
      return sha(png);
    };
    result.initialDigest = await save('initial');
    for (const { click, expect } of steps) {
      const before = await run(observe, expect);
      let point;
      if (input === 'keyboard') {
        const focused = selector => document.activeElement === document.querySelector(selector);
        let tabs = 0;
        while (tabs < 160 && !(await run(focused, click))) {
          await key('Tab', 9);
          tabs++;
        }
        point = await run(focused, click) ? { tabs } : { error: 'Target not reachable via Tab' };
      } else {
        point = await run(targetPoint, click);
      }
      const step = { click, expect, before, point };
      result.steps.push(step);
      if (point.error || errors.length || before === expect.value) {
        step.failure = point.error || (errors.length ? 'Runtime error' : 'Outcome already true before input');
        break;
      }
      if (input === 'keyboard') {
        await key('Enter', 13);
      } else {
        for (const type of ['mousePressed', 'mouseReleased']) {
          await client.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
        }
      }
      const end = Date.now() + 2500;
      do {
        await sleep(60);
        step.after = await run(observe, expect);
      } while (!errors.length && step.after !== expect.value && Date.now() < end);
      step.screenshotDigest = await save(String(result.steps.length));
      if (errors.length || step.after !== expect.value) {
        step.failure = errors.length ? 'Runtime error' : 'Expected change not observed';
        break;
      }
    }
    if (sha(readFileSync(preview)) !== result.previewDigest) throw Error('Preview changed during replay');
    result.passed = !errors.length && result.steps.length === steps.length && result.steps.every(s => !s.failure);
    writeFileSync(join(outputDir, 'trace.json'), JSON.stringify(result, null, 2));
    return result;
  } finally {
    await client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , preview, plan, out] = process.argv;
  if (!out) throw Error('Usage: node replay.mjs preview.html plan.json new-output-directory');
  const result = await replay(preview, JSON.parse(readFileSync(plan, 'utf8')), out);
  console.log(JSON.stringify(result, null, 2));
  if (!result.passed) process.exitCode = 1;
}
