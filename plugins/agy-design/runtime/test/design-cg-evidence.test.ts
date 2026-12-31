import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { measure, template } from '../../evals/game-cg/measure.mjs';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';

test('Game & CG uses the public probe for recovery, visible light changes and observed support drift',
  { skip: !findChromiumBinary() }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'game-cg-evidence-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    ensureDesignWorkspace(root, { activePacks: [] });
    const controls = (names: string[]) => names.map(s =>
      `<button type="button" data-action="${s}" data-ue-id="${s}">${s}</button>`).join('');
    // Same controls in both versions. Only the defective one locks after a miss.
    for (const id of ['normal', 'stuck']) {
      upsertBoard(root, {
        id, platform: 'game', w: 390, h: 480,
        html: controls(['miss','hit']) + '<output data-ue-id="hits">0</output>',
        logicJs: `let n = 0, locked = false;
          onAction('miss', () => { locked = ${id === 'stuck'}; });
          onAction('hit', () => {
            if (!locked) boardRoot.querySelector('output').textContent = String(++n);
          });`,
      });
    }
    // Controlled bright patch, not a claim of optical realism. The whole frame
    // changes on all three steps so the local measurement must reject the HUD.
    upsertBoard(root, {
      id: 'light', platform: 'motion', w: 390, h: 480,
      html: '<canvas data-ue-id="orb" width="320" height="180"></canvas>' + controls(['left','block','right']),
      css: 'canvas { display:block; width:320px; height:180px; }',
      logicJs: `const ctx = boardRoot.querySelector('canvas').getContext('2d');
        function draw(x) {
          ctx.fillStyle = '#102030'; ctx.fillRect(0, 0, 320, 180);
          ctx.fillStyle = 'white'; ctx.fillRect(280, 12, 20 + x / 20, 15);
          if (x > 0) ctx.fillRect(x, 60, 18, 18);
        }
        draw(0);
        onAction('left', () => draw(48));
        onAction('block', () => draw(0));
        onAction('right', () => draw(110));`,
    });
    const playbackChecks = ['normal','stuck'].flatMap(boardId =>
      ['miss','hit','hit'].map((click, i) => ({boardId, click, advanceMs: 160, expect:{ueId:'hits',text:String(i)}})));
    const res = await runDesignProbe(root, { layers: [3], playbackChecks: [
      ...playbackChecks,
      ...['left','block','right'].map(click => ({boardId:'light',click,advanceMs:80,changed:'orb'})),
    ] });
    const steps = res.playback ?? [];
    const outcomes = (id: string) => steps.filter(s=>s.boardId===id).map(s=>s.passed);
    assert.deepEqual(outcomes('normal'), [true,true,true]);
    assert.deepEqual(outcomes('stuck'), [true,false,false]);
    assert.deepEqual(outcomes('light'), [true,true,true]);
    const report = JSON.parse(readFileSync(res.reportPath, 'utf8'));
    const captures = steps.filter(s=>s.boardId==='light').map(s=>join(dirname(res.reportPath),s.screenshot));
    const plan = { ...template(res.reportPath, 'light', 'light'), region:[50,80,300,180], threshold:230 };
    assert.equal(plan.runId,report.runId);
    assert.equal(plan.inputSha256, report.evidence.light.inputSha256);
    const result = await measure(res.reportPath, plan);
    assert.equal(result.diagnosticOnly, true);
    assert.deepEqual(result.measured.map((s:{bright:number})=>s.bright>0),[true,false,true]);
    await assert.rejects(measure(res.reportPath, {...plan,runId:'other'}), /original run/);
    await assert.rejects(measure(res.reportPath, {...plan,region:[0,0,9000,20]}), /outside/);
    const support = template(res.reportPath, 'light', 'support');
    const stance = {...support,samples:support.samples.map((s:{step:number},i:number)=>({
      ...s, contact:[100+i*2,120],reference:[50+i*2,120],
    }))};
    assert.equal((await measure(res.reportPath,stance)).maxDriftPx,0);
    stance.samples[1]!.contact[0]=108;
    const drift=await measure(res.reportPath,stance);
    assert.equal(drift.maxDriftPx,6);
    assert.equal(drift.peakStep,2);
    await assert.rejects(measure(res.reportPath,{...stance,samples:[...stance.samples].reverse()}), /increasing/);
    writeFileSync(captures[0]!,readFileSync(captures[1]!));
    await assert.rejects(measure(res.reportPath,stance), /Capture changed/);
  });
