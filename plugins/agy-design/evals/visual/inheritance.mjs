import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RawCdpClient } from '../../runtime/dist/export/cdp.js';
import { compileStandaloneBoardPreviewHtml } from '../../runtime/dist/export/board-preview.js';
import { isolatePreview } from '../../runtime/dist/eval/action-probes.js';
import { initialEvidence } from '../../runtime/dist/eval/review.js';
import { currentProof } from '../../runtime/dist/eval/proof.js';
import { check, json, digest } from './core.mjs';

const pluginRoot = fileURLToPath(new URL('../../', import.meta.url));

// Measure a causal response in a disposable document. Never modify project CSS.
// A real color and a matching literal are indistinguishable in a still frame.
async function measure(tests) {
  const root = document.getElementById('ag-preview-root');
  if (!root) throw Error('Missing preview root');
  // Change the declaration itself. An inline override could bypass a
  // board-local shadow and falsely certify a copied or unrelated color.
  const sheets = Array.from(document.styleSheets).filter((s) => !s.href);
  const declarations = sheets
    .flatMap((sheet) => Array.from(sheet.cssRules))
    .filter((layer) => layer instanceof CSSLayerBlockRule && layer.name === 'tokens')
    .flatMap((layer) => Array.from(layer.cssRules))
    .filter((rule) => rule instanceof CSSStyleRule && root.matches(rule.selectorText))
    .map((rule) => rule.style);
  const live = (role) =>
    Array.from(root.querySelectorAll('[data-design-role]')).filter(
      (node) =>
        node.dataset.designRole === role &&
        node.getClientRects().length &&
        node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
        node.getBoundingClientRect().width > 0 &&
        node.getBoundingClientRect().height > 0,
    );
  const freeze = document.createElement('style');
  freeze.textContent =
    '*,*::before,*::after{transition:none!important;animation-play-state:paused!important}';
  document.head.append(freeze);
  await document.fonts.ready;
  const next = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await next();
  const results = [];
  for (const { role, property, variable, expect, count } of tests) {
    const targets = live(role);
    const sources = declarations.filter((s) => s.getPropertyValue(variable));
    const token = sources[0];
    const original = token?.getPropertyValue(variable),
      priority = token?.getPropertyPriority(variable);
    const read = () => targets.map((node) => getComputedStyle(node)[property]);
    const current = read(),
      defined = sources.length === 1 && !!getComputedStyle(root).getPropertyValue(variable).trim();
    const trials = [];
    let stable = true;
    if (defined && targets.length === count) {
      const sample = async () => {
        await next();
        const now = live(role);
        stable &&= now.length === targets.length && now.every((el, i) => el === targets[i] && el.isConnected);
        return read();
      };
      try {
        for (const value of ['rgb(17, 119, 221)', 'rgb(229, 61, 108)']) {
          token.setProperty(variable, value, priority);
          const colors = await sample();
          stable &&= getComputedStyle(root).getPropertyValue(variable).trim() === value;
          trials.push({ value, colors });
        }
      } finally {
        token.setProperty(variable, original, priority);
      }
      const restored = await sample();
      stable &&= restored.every((v, i) => v === current[i]);
    }
    const status =
      sources.length > 1
        ? 'ambiguous-source'
        : !defined
          ? 'missing-source'
          : targets.length !== count
            ? 'different-count'
            : !stable
              ? 'unstable'
              : trials.every((t) =>
                    t.colors.every((color, i) => color === (expect === 'follow' ? t.value : current[i])),
                  )
                ? 'verified'
                : 'mismatch';
    results.push({
      role,
      property,
      variable,
      expect,
      count,
      observed: targets.length,
      status,
      current: current.slice(0, 8),
      trials: trials.map((t) => ({ ...t, colors: t.colors.slice(0, 8) })),
    });
  }
  freeze.remove();
  return results;
}

export function validateBindings(tests) {
  check(Array.isArray(tests) && tests.length > 0 && tests.length <= 24, 'Supply 1–24 color checks per board');
  const seen = new Set();
  for (const row of tests) {
    check(
      row &&
        typeof row.role === 'string' &&
        /^[\w.:-]{1,64}$/.test(row.role) &&
        typeof row.variable === 'string' &&
        /^--[\w-]{1,100}$/.test(row.variable) &&
        ['color', 'backgroundColor', 'borderTopColor', 'fill', 'stroke'].includes(row.property) &&
        ['follow', 'preserve'].includes(row.expect) &&
        Number.isSafeInteger(row.count) &&
        row.count > 0 &&
        row.count <= 128,
      'Use an exact role, count, root variable, color property and follow/preserve expectation',
    );
    const id = JSON.stringify([row.role, row.variable, row.property]);
    check(!seen.has(id), 'Repeated color check');
    seen.add(id);
  }
}

export async function inheritance(path) {
  const { workspace, boards } = json(path);
  check(
    typeof workspace === 'string' &&
      workspace.trim() &&
      Array.isArray(boards) &&
      boards.length &&
      boards.length <= 32,
    'Expected a local project and 1–32 boards',
  );
  const root = resolve(dirname(path), workspace);
  const seen = new Set();
  function snapshot({ board, runId, tests }) {
    validateBindings(tests);
    check(typeof board === 'string' && typeof runId === 'string', 'Supply board and runId');
    const { source, observation } = initialEvidence(root, runId, board);
    check(currentProof(root, runId).status !== 'stale', 'Stale board. Repeat the original probe.');
    const html = compileStandaloneBoardPreviewHtml(root, board, { pluginRoot }).html;
    return { source, viewport: observation.marks.viewport, html };
  }
  const frames = boards.map((entry) => {
    check(!seen.has(entry.board), 'Duplicate board');
    seen.add(entry.board);
    return snapshot(entry);
  });
  const client = new RawCdpClient({ stableRaster: true });
  const results = [];
  try {
    await client.launch();
    await client.send('Network.enable');
    await client.send('Network.setBlockedURLs', {
      urls: ['http://*', 'https://*', 'file://*', 'ws://*', 'wss://*'],
    });
    const errors = [];
    client.on('Runtime.exceptionThrown', () => errors.push('exception'));
    client.on('Runtime.consoleAPICalled', (event) => {
      if (event.type === 'error') errors.push('console');
    });
    for (const [i, frame] of frames.entries()) {
      await client.navigate('about:blank');
      errors.length = 0;
      await client.setViewport(...frame.viewport, 1, false);
      await client.setContent(isolatePreview(frame.html));
      const checks = await client.evaluate(
        '(' + measure.toString() + ')(' + JSON.stringify(boards[i].tests) + ')',
      );
      check(!errors.length, 'Preview reported a runtime error');
      results.push({ source: frame.source, preview: digest(frame.html), checks });
    }
  } finally {
    await client.close();
  }
  for (const [i, frame] of frames.entries()) {
    const after = snapshot(boards[i]);
    check(
      after.source.reviewHash === frame.source.reviewHash && after.html === frame.html,
      'Changed during color test',
    );
  }
  return {
    results,
    verified: results.every((r) => r.checks.every((t) => t.status === 'verified')),
    scope:
      'Computed direct colors on declared roles in a fresh preview only. No approval, contrast or aesthetic verdict.',
  };
}
