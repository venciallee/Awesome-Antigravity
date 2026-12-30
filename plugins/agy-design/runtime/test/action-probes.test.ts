import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { InteractionResult } from '../src/eval/action-probes.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';

const root = mkdtempSync(join(tmpdir(), 'agy-actions-'));
after(() => rmSync(root, { recursive: true, force: true }));
ensureDesignWorkspace(root);
const html = `<div role="radiogroup">
<button data-ue-id="a" role="radio" aria-checked="true" data-action="choose">A</button>
<button data-ue-id="b" role="radio" aria-checked="false" data-action="choose"><span>B</span></button></div>
<output data-ue-id="total">10</output>
<button data-ue-id="save" data-action="save">Save</button>
<button hidden data-action="hidden">Later</button><button disabled data-action="disabled">Unavailable</button>`;
const good = `onAction('choose', (event, button) => {
  boardRoot.querySelector('[aria-checked=true]').setAttribute('aria-checked','false');
  button.setAttribute('aria-checked','true');
  boardRoot.querySelector('output').textContent = '14';
});
onAction('save', (_, button) => setTimeout(() => button.textContent = 'Saved ' + boardRoot.querySelector('output').textContent, 45));`;
for (const [id, logicJs] of Object.entries({
  good,
  exception: "onAction('choose', el => { el.dataset.option = 'on' })",
  silent: "onAction('choose', el => { if (!el.getAttribute) return })",
  noop: "onAction('save', () => {})",
  wrong: good.replace("'14'", "'12'"),
  covered: good,
})) {
  upsertBoard(root, {
    id,
    html,
    logicJs,
    platform: 'game',
    w: 600,
    h: 400,
    css:
      'button{min-height:48px;min-width:60px}' +
      (id === 'covered' ? '[data-ue-id=b]{pointer-events:none}' : ''),
  });
}
const checks = (boardId: string) => [
  { boardId, click: 'b', expect: [{ ueId: 'total', text: '14' }] },
  { boardId, click: 'save', expect: [{ ueId: 'save', text: 'Saved 14' }] },
];

test(
  'click exceptions, silent radios, blocked targets and no-op buttons fail even without scripted journeys',
  { skip: !findChromiumBinary() },
  async () => {
    const res = await runDesignProbe(root, { boardIds: ['exception', 'silent', 'noop', 'covered'] });
    assert.equal(res.passed, false);
    for (const [boardId, ueId, id] of [
      ['exception', 'b', 'ACTION-ERROR'],
      ['silent', 'b', 'ACTION-STATE'],
      ['noop', 'save', 'ACTION-NO-CHANGE'],
      ['covered', 'b', 'ACTION-BLOCKED'],
    ]) {
      assert.ok(
        res.findings.some((f) => f.id === id && f.boardId === boardId && f.ueId === ueId),
        JSON.stringify(res.findings),
      );
    }
  },
);

test(
  'journeys use live targets and verify postconditions beyond a selection change',
  { skip: !findChromiumBinary() },
  async () => {
    const res = await runDesignProbe(root, {
      boardIds: ['good', 'wrong'],
      interactionChecks: [...checks('good'), ...checks('wrong')],
    });
    const report = JSON.parse(readFileSync(res.reportPath, 'utf8'));
    assert.ok(
      !res.findings.some((f) => f.boardId === 'good' && f.id.startsWith('ACTION-')),
      JSON.stringify(res.findings),
    );
    assert.ok(
      report.interactions.some(
        (r: InteractionResult) =>
          r.boardId === 'good' && r.click === 'save' && r.passed && r.mode === 'journey',
      ),
    );
    for (const r of report.interactions as InteractionResult[]) {
      assert.ok(r.screenshot);
      assert.ok(readFileSync(join(res.reportPath, '..', r.screenshot)).length > 0);
    }
    assert.ok(res.findings.some((f) => f.id === 'ACTION-EXPECT' && f.boardId === 'wrong' && f.ueId === 'b'));
    assert.equal(res.passed, false);
  },
);

test('interaction checks cannot pass silently on skipped, invalid or missing targets', async () => {
  const res = await runDesignProbe(root, {
    boardIds: ['good'],
    layers: [1],
    interactionChecks: checks('good'),
  });
  assert.equal(res.passed, false);
  assert.ok(res.findings.some((f) => f.id === 'ACTION-UNVERIFIED'));
  await assert.rejects(
    runDesignProbe(root, { boardIds: ['good'], interactionChecks: checks('absent') }),
    /board/i,
  );
  await assert.rejects(
    runDesignProbe(root, { interactionChecks: [{ boardId: 'good', click: 'b', expect: [] }] }),
    /expect/i,
  );
});

test(
  'mobile clicks can reach the edge of the board at its own viewport',
  { skip: !findChromiumBinary() },
  async () => {
    upsertBoard(root, {
      id: 'mobile-edge',
      platform: 'ios',
      w: 390,
      h: 844,
      html: '<button type="button" data-ue-id="edge" data-action="edge">Go</button>',
      css: '#ag-preview-root button { position:absolute;left:0;top:200px;width:25px;height:48px; }',
      logicJs:
        "onAction('edge', (_, button) => { button.textContent = String(boardRoot.getBoundingClientRect().left); });",
    });
    const result = await runDesignProbe(root, {
      boardIds: ['mobile-edge'],
      interactionChecks: [{ boardId: 'mobile-edge', click: 'edge', expect: [{ ueId: 'edge', text: '0' }] }],
    });
    assert.equal(result.interactions?.[0]?.passed, true, JSON.stringify(result.interactions));
  },
);

test('expectation failure identifies a missing baseline separately from wrong copy without logging values',
  { skip: !findChromiumBinary() }, async () => {
    upsertBoard(root, {
      id: 'reveal',
      html: html.replace('<output', '<output hidden'),
      logicJs: good.replace('button.setAttribute', "boardRoot.querySelector('output').hidden = false; button.setAttribute"),
      platform: 'web',
    });
    const result = await runDesignProbe(root, {
      boardIds: ['reveal', 'wrong'],
      interactionChecks: [
        { boardId: 'reveal', click: 'b', expect: [{ ueId: 'total', text: '14', change: 'updates' }] },
        { boardId: 'wrong', click: 'b', expect: [{ ueId: 'total', text: 'private phrase', exact: true }] },
      ],
    });
    const failures = result.findings.filter(f => f.id === 'ACTION-EXPECT');
    assert.ok(failures.some(f => f.boardId === 'reveal' && f.message.includes('no visible value before')));
    assert.ok(failures.some(f => f.boardId === 'wrong' && f.message.includes('exact value')));
    assert.ok(failures.every(f => !f.message.includes('private phrase')));
  });
