import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { RawCdpClient } from '../../runtime/dist/export/cdp.js';
import { isolatePreview } from '../../runtime/dist/eval/action-probes.js';
import { measureMobileText } from '../../runtime/dist/eval/mobile-text.js';
import { compileStandaloneBoardPreviewHtml } from '../../runtime/dist/export/board-preview.js';
import { ensureDesignWorkspace, upsertBoard } from '../../runtime/dist/storage/workspace.js';
import { runDesignProbe } from '../../runtime/dist/eval/index.js';
import { check, digest, save, png } from '../visual/core.mjs';
import { revisionEvidence } from '../visual/revision.mjs';
const pluginRoot = fileURLToPath(new URL('../../', import.meta.url));

export async function withBrowser(fn) {
  const client = new RawCdpClient({ stableRaster: true });
  try {
    await client.launch();
    await client.send('Network.enable');
    await client.send('Network.setBlockedURLs', {
      urls: ['http://*', 'https://*', 'file://*', 'ws://*', 'wss://*'],
    });
    return await fn(client);
  } finally {
    await client.close();
  }
}

// Renderer-side, including nested clipping and opaque siblings at each sampled point.
async function inspect({ scroller, identity, sign, text }, edge, peers) {
  const get = (id) => document.querySelector('[data-ue-id="' + CSS.escape(id) + '"]');
  const box = get(scroller),
    key = get(identity),
    mark = get(sign),
    body = get(text);
  const val = body.firstChild;
  if (val.nodeType !== 3 || !val.length || body.childNodes.length !== 1) throw Error('Expected plain text');
  const r = document.createRange();
  const last = edge === 'end';
  r.setStart(val, last ? Math.max(0, val.length - 6) : 0);
  r.setEnd(val, last ? val.length : Math.min(5, val.length));

  const checked = [];
  // Walk every glyph at overlapping scroll offsets. A sticky column can hide
  // characters in the middle even when the first and last glyphs are clear.
  for (const peer of peers) {
    const wrap = get(peer.scroller),
      cell = get(peer.text),
      index = get(peer.identity),
      flag = get(peer.sign);
    if (!cell || !index || !flag || !wrap || cell.childNodes.length !== 1 || cell.firstChild.nodeType !== 3)
      throw Error('Missing peer');
    cell.scrollIntoView({ block: 'center', inline: 'start', behavior: 'instant' });
    const chars = new Set();
    for (let j = 0; j < cell.textContent.length; j++) if (cell.textContent[j].trim()) chars.add(j);
    const range = document.createRange();
    const limit = wrap.scrollWidth - wrap.clientWidth,
      step = Math.max(1, Math.floor(wrap.clientWidth / 3));
    if (limit / step > 128 || chars.size > 2000) throw Error('Split oversized reading task');
    const labels = [];
    for (let pos = 0; pos < limit + step; pos += step) {
      wrap.scrollLeft = Math.min(pos, limit);
      labels.push(visible(index) && visible(flag));
      for (const j of chars) {
        range.setStart(cell.firstChild, j);
        range.setEnd(cell.firstChild, j + 1);
        if (visible(cell, range.getClientRects())) chars.delete(j);
      }
      if (pos >= limit) break;
    }
    checked.push({
      id: peer.text,
      labels: labels.every(Boolean),
      missing: chars.size,
      content: [index.innerText, flag.innerText, cell.innerText],
    });
  }
  body.scrollIntoView({ block: 'center', inline: last ? 'end' : 'start', behavior: 'instant' });
  box.scrollLeft = last ? box.scrollWidth : 0;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  function visible(el, rects = el.getClientRects()) {
    return (
      el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
      rects.length > 0 &&
      Array.from(rects).every(
        (b) =>
          b.width > 0 &&
          b.height > 0 &&
          [0.05, 0.5, 0.95].every((t) =>
            el.contains(document.elementFromPoint(b.x + t * b.width, b.y + b.height / 2)),
          ),
      )
    );
  }
  const bounds = Object.fromEntries(
    [box, key, mark, body].map((e) => {
      const { x, y, width, height } = e.getBoundingClientRect();
      return [e.dataset.ueId, [x, y, width, height]];
    }),
  );
  return {
    bounds,
    checked,
    content: [key.innerText, mark.innerText, body.innerText],
    width: box.clientWidth,
    total: box.scrollWidth,
    scroll: box.scrollLeft,
    userReachable:
      box.scrollWidth <= box.clientWidth + 1 || ['scroll', 'auto'].includes(getComputedStyle(box).overflowX),
    identity: visible(key),
    symbol: visible(mark),
    value: visible(body, r.getClientRects()),
  };
}

export function targets(t) {
  return (
    t.targets ?? {
      scroller: 'items',
      identity: 'key-' + t.focus,
      sign: 'mark-' + t.focus,
      text: 'text-' + t.focus,
    }
  );
}

export async function readEdges(client, html, t, out) {
  const frames = [];
  const { w, h } = t.board;
  await client.setViewport(w, h, 1, false);
  await client.navigate('about:blank');
  await client.setContent(isolatePreview(html));
  await client.evaluate('document.fonts.ready.then(()=>true)');
  for (const scale of [1, 2]) {
    const sample = scale === 2 ? await client.evaluate('(' + measureMobileText.toString() + ')()') : null;
    check(!sample || (sample.sampled > 0 && sample.scaled === sample.sampled), 'Incomplete text scaling');
    for (const edge of ['start', 'end']) {
      const info = await client.evaluate(
        '(' +
          inspect.toString() +
          ')(' +
          JSON.stringify(targets(t)) +
          ',"' +
          edge +
          '",' +
          JSON.stringify(edge === 'end' ? (t.peers ?? [targets(t)]) : []) +
          ')',
      );
      const name = scale + '-' + edge + '.png';
      save(join(out, name), await client.screenshot());
      const pic = png(join(out, name));
      check(pic.w === w && pic.h === h, 'Changed viewport');
      frames.push({
        scale,
        edge,
        name,
        hash: pic.hash,
        ...info,
        pass: !!(
          info.identity &&
          info.symbol &&
          info.value &&
          info.userReachable &&
          info.checked.every((r) => r.labels && !r.missing)
        ),
      });
    }
  }
  return frames;
}
export async function capture(root, t, out, baseline, recheck = false) {
  ensureDesignWorkspace(root);
  if (!recheck) upsertBoard(root, t.board);
  const run = await runDesignProbe(root, {
    pluginRoot,
    saveDraft: true,
    ...(baseline
      ? { baselineRunId: baseline, repeatBaseline: true }
      : { boardIds: [t.board.id], interactionChecks: t.interactionChecks }),
  });
  const { runId, build, planHash } = run.proof;
  const html = compileStandaloneBoardPreviewHtml(root, t.board.id, { pluginRoot }).html;
  const frames = await withBrowser((client) => readEdges(client, html, t, out));
  const result = {
    runId,
    build,
    planHash,
    frames,
    preview: digest(html),
    missing: run.proof.missing,
    findings: run.findings.filter((f) => f.severity !== 'P2').map((f) => f.id),
  };
  save(join(out, 'edges.json'), result);
  return result;
}

export function pair(root, t, out, before, after) {
  check(
    before.planHash === after.planHash && before.build !== after.build,
    'Changed plan or unchanged build',
  );
  const board = t.board.id;
  const file = join(out, 'pair.json');
  save(file, {
    workspace: root,
    baselineRunId: before.runId,
    runId: after.runId,
    flows: [
      {
        id: t.id,
        group: t.family,
        task: t.task,
        frames: [
          { board, state: 'Overview' },
          { board, state: 'Details', phase: 'action', step: 1 },
        ],
      },
    ],
  });
  return revisionEvidence(file);
}
