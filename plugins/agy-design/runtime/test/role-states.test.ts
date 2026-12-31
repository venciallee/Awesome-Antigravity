import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { saveDirection } from '../src/storage/direction.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
const browser = { skip: !findChromiumBinary() };

test(
  'role comparisons name both instances and the changed properties, never the rendered values',
  browser,
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'role-scope-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    upsertBoard(root, {
      id: 'menu',
      platform: 'web',
      w: 490,
      h: 640,
      html:
        '<main>' +
        ['normal', 'active', 'accent', 'invalid', 'different']
          .map(
            (id) =>
              '<p data-ue-id="' +
              id +
              '" data-design-role="entry" ' +
              (id === 'active'
                ? 'aria-current="page"'
                : id === 'invalid'
                  ? 'aria-invalid="true"'
                  : id === 'accent'
                    ? 'data-variant="emphasis"'
                    : '') +
              '>Example label</p>',
          )
          .join('') +
        '</main>',
      css: 'p{background:blue}p:not(:first-child){background:maroon;border-radius:5px}',
    });
    saveDirection(root, {
      id: 'shelf',
      expectedRevision: 0,
      cue: 'test contrast',
      roles: ['entry'],
      boardIds: ['menu'],
      status: 'chosen',
      userSelected: true,
    });
    const result = await runDesignProbe(root, { boardIds: ['menu'], layers: [1, 3] });
    const warnings = result.findings.filter((f) => f.id === 'SYSTEM-ROLE-01');
    assert.equal(warnings.length, 1);
    const w = warnings[0]!;
    assert.equal(w.severity, 'P1');
    assert.equal(w.ueId, 'different');
    assert.match(w.message, /menu\/normal and menu\/different/);
    assert.match(w.message, /background, radius/);
    assert(!w.message.includes('Example label'));
  },
);

test(
  'a palette divergence introduced only after an action identifies the affected frame without treating normal state changes as drift',
  browser,
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'role-after-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const boardIds = ['delta', 'status', 'keyboard', 'unrelated', 'outside'];
    for (const id of boardIds)
      upsertBoard(root, {
        id,
        platform: 'web',
        w: 490,
        h: 640,
        html: '<main><button data-action="change" data-ue-id="go">Select</button><p data-design-role="entry" data-ue-id="one">First</p><p data-design-role="entry" data-ue-id="two">Next</p></main>',
        css:
          'p{color:#164477;font-size:18px}.changed{color:#997711}' +
          (id === 'outside' ? 'p:last-child{margin-top:800px}' : ''),
        logicJs: `const update=()=>{const target=boardRoot.querySelector('p:last-child');target.textContent='Active';target.classList.add('changed');${id === 'status' ? "target.dataset.state='active'" : ''}};
 ${id === 'keyboard' ? 'window.onkeydown=update;' : 'onAction("change",update);'}`,
      });
    saveDirection(root, {
      id: 'shelf',
      expectedRevision: 0,
      cue: 'compare rows',
      roles: ['entry'],
      boardIds: boardIds.filter((id) => id !== 'unrelated'),
      status: 'provisional',
    });
    const result = await runDesignProbe(root, {
      boardIds,
      layers: [1, 3],
      saveDraft: true,
      interactionChecks: ['delta', 'status', 'unrelated'].map((boardId) => ({
        boardId,
        click: 'go',
        expect: [{ ueId: 'two', text: 'Active', change: 'updates' }],
      })),
      playbackChecks: [
        { boardId: 'keyboard', keyDown: 'a', expect: { ueId: 'two', text: 'Active' } },
        { boardId: 'outside', click: 'go', expect: { ueId: 'go', text: 'Select' } },
      ],
    });
    assert(!result.findings.some((f) => f.id === 'SYSTEM-ROLE-01'));
    const live = result.findings.filter((f) => f.id === 'SYSTEM-STATE-ROLE');
    assert.deepEqual(live.map((f) => f.boardId).sort(), ['delta', 'keyboard']);
    assert(
      live.every(
        (f) => f.ueId === 'two' && f.message.includes('color between one and two') && f.severity === 'P2',
      ),
    );
    assert.match(live.find((f) => f.boardId === 'delta')!.message, /steps\/step-/);
    assert.match(live.find((f) => f.boardId === 'keyboard')!.message, /playback\//);
  },
);

test('a transient role needs a passing frame with a visible hit area', browser, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'role-proof-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  upsertBoard(root, {
    id: 'action',
    platform: 'web',
    w: 540,
    h: 580,
    html: '<main><button data-action="show" data-ue-id="open">Open</button><div hidden><span data-ue-id="status">Review</span><button data-design-role="confirm">Confirm</button><button data-design-role="cancel">Cancel</button><button data-design-role="below" style="position:absolute;top:1700px">Other</button><button data-design-role="masked" style="position:absolute;top:300px">Covered</button><aside style="position:absolute;top:290px;left:0;right:0;height:120px;background:white"></aside></div></main>',
    css: 'button{padding:12px}',
    logicJs:
      'function reveal(){boardRoot.querySelector("div").hidden=false;boardRoot.querySelectorAll("button")[2].focus()}onAction("show",reveal);window.onkeydown=reveal;',
  });
  saveDirection(root, {
    id: 'choice',
    expectedRevision: 0,
    roles: ['confirm', 'cancel', 'below', 'masked'],
    cue: 'Review before applying',
    boardIds: ['action'],
  });
  const probe = async (text: string) =>
    runDesignProbe(root, {
      layers: [1, 3],
      boardIds: ['action'],
      saveDraft: true,
      interactionChecks: [{ boardId: 'action', click: 'open', expect: [{ ueId: 'status', text }] }],
    });
  const bad = await probe('Unavailable');
  assert(bad.proof!.missing.some((x) => x.endsWith('role:cancel')));
  assert(!bad.interactions?.some((x) => x.observedRoles?.length));
  const good = await probe('Review');
  assert.deepEqual(good.interactions!.find((s) => s.mode === 'journey')!.observedRoles, [
    'confirm',
    'cancel',
  ]);
  assert.deepEqual(good.proof!.missing.filter((x) => x.includes(':role:')).sort(), [
    'choice:role:below',
    'choice:role:masked',
  ]);
  const playback = await runDesignProbe(root, {
    layers: [1, 3],
    boardIds: ['action'],
    playbackChecks: [{ boardId: 'action', keyDown: 'k', expect: { ueId: 'status', text: 'Review' } }],
  });
  assert.deepEqual(playback.playback![0]!.observedRoles, ['confirm', 'cancel']);
  assert(!playback.proof!.missing.some((x) => x.endsWith('role:cancel')));
});
