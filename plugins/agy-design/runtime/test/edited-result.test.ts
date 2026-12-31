import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { upsertBoard } from '../src/storage/workspace.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { validateChecks } from '../src/eval/action-probes.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
const check = {
  boardId: 'draft',
  click: 'save',
  edit: { ueId: 'draft', text: 'Field 7', position: 'start' as const },
  expect: [{ ueId: 'saved', change: 'updates' as const, text: 'Field 7' }],
};
test('a typed value requires a separate visible result and a fresh bounded marker', () => {
  const ids = new Set(['draft']);
  validateChecks([check], ids);
  for (const ueId of ['save', 'draft'])
    assert.throws(() => validateChecks([{ ...check, expect: [{ ...check.expect[0]!, ueId }] }], ids), /edit/);
  for (const text of ['', 'x'.repeat(161)])
    assert.throws(() => validateChecks([{ ...check, edit: { ueId: 'draft', text } }], ids), /edit/);
  assert.throws(
    () => validateChecks([{ ...check, expect: [{ ueId: 'saved', text: 'Saved' }] }], ids),
    /edit/,
  );
});
test(
  'actual browser editing distinguishes content from feedback, inaccessible fields and lost edits',
  { skip: !findChromiumBinary() },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'edit-result-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const ids = [
      'draft',
      'status',
      'ignored',
      'protected',
      'readonly',
      'covered',
      'limited',
      'duplicate',
      'body',
    ];
    for (const id of ids) {
      const field =
        id === 'body'
          ? '<textarea data-ue-id="draft"> sample</textarea>'
          : '<input data-ue-id="draft" type="' +
            (id === 'protected' ? 'password' : 'text') +
            '" ' +
            (id === 'readonly' ? 'readonly' : id === 'limited' ? 'maxlength="2"' : '') +
            ' value="' +
            (id === 'duplicate' ? 'Field 7' : ' sample') +
            '">';
      upsertBoard(dir, {
        id,
        platform: 'web',
        w: 480,
        h: 700,
        html:
          field +
          '<button data-action="save" data-ue-id="save">Save</button><p data-ue-id="saved" ' +
          (id === 'status' ? 'role="status"' : '') +
          '>Before</p>',
        css: 'button,input,textarea{padding:15px}' + (id === 'covered' ? 'input{pointer-events:none}' : ''),
        logicJs: `const field=boardRoot.querySelector('input,textarea');let changed=false;
 field.addEventListener('input',()=>changed=true);
 onAction('save',()=>{boardRoot.querySelector('p').textContent=${id === 'ignored' ? "'Edited'" : "changed?field.value:'Not edited'"};})`,
      });
    }
    const result = await runDesignProbe(dir, {
      layers: [3],
      boardIds: ids,
      interactionChecks: ids.map((boardId) => ({ ...check, boardId })),
    });
    assert.deepEqual(
      result
        .interactions!.filter((x) => x.passed)
        .map((x) => x.boardId)
        .sort(),
      ['body', 'draft'],
      JSON.stringify(result.interactions),
    );
    assert.equal(result.findings.filter((x) => x.id === 'ACTION-EDIT').length, 2);
    assert.equal(result.findings.filter((x) => x.id === 'ACTION-INPUT').length, 5);
  },
);

test('a blur update cannot stand in for a click lost to a replaced descendant', {
  skip: !findChromiumBinary(),
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'click-after-edit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ids = ['stable', 'replaced'];
  for (const id of ids) upsertBoard(dir, {
    id, platform: 'web', w: 480, h: 700,
    html: '<input data-ue-id="draft"><button data-action="save" data-ue-id="save"><span>Save</span></button><p data-ue-id="saved">Before</p>',
    css: 'button span {display:block;padding:24px}',
    logicJs: `const field=boardRoot.querySelector('input');
      field.onchange=()=>{
        boardRoot.querySelector('p').textContent=field.value;
        ${id==='replaced' ? 'boardRoot.querySelector("button").innerHTML="<span>Save</span>";' : ''}
      };
      onAction("save",()=>{boardRoot.querySelector("p").textContent=field.value;});`,
  });
  const result = await runDesignProbe(dir, {
    layers: [3], boardIds: ids, interactionChecks: ids.map(boardId => ({ ...check, boardId })),
  });
  assert.deepEqual(result.interactions!.filter(x=>x.passed).map(x=>x.boardId), ['stable']);
  assert.ok(result.findings.some(x=>x.id==='ACTION-CLICK-LOST' && x.boardId==='replaced'));
});
