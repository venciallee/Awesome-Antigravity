import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gameCgPrompt, gameCgReport } from '../../evals/game-cg.mjs';

const { cases } = JSON.parse(readFileSync(new URL('../../evals/game-cg-suite.json', import.meta.url), 'utf8'));
const ids = 'G01 G02 G03 G04 G05 G06 G07 C01 C02 C03 C04 C05 C06 C07 C08 C09 X01 X02 X03'.split(' ');

test('game and CG prompts exclude evaluator notes and the lighting change request', () => {
  assert.deepEqual(cases.map(item => item.id), ids);
  for (const item of cases) {
    const brief = gameCgPrompt(item.id);
    const mode = item.id.startsWith('G') ? 'game' : item.id.startsWith('C') ? 'cg' : 'transition';
    assert.equal(gameCgPrompt(item.id, false, true), brief.replace('/design ', '/design-cg ' + mode + ' '));
    assert.ok(brief.startsWith('/design ') && brief.includes(item.prompt) && brief.includes(item.style));
    for (const key of ['exercise', 'expected', 'negativeControl', 'blindQuestion', 'evidence']) {
      assert.ok(item.review[key]?.trim() && !brief.includes(item.review[key]));
    }
    assert.equal(new URL(item.source).protocol, 'https:');
  }
  assert.ok(cases.find(item => item.id === 'C05').followUp.includes('冷光'));
  assert.ok(!gameCgPrompt('C05').includes('冷光'));
  assert.equal(gameCgPrompt('C05', true), cases.find(item => item.id === 'C05').followUp);
  assert.throws(() => gameCgPrompt('G01', true), /No follow-up/);
  assert.throws(() => gameCgPrompt('G99'), /Unknown/);
});

test('partial review reports keep the original denominator by modality', () => {
  const pass = { id: 'G01', verdict: 'pass', evidence: 'One hit and a clean restart' };
  const fail = { id: 'X01', verdict: 'fail', evidence: 'Control locked after landing' };
  const report = gameCgReport([pass, fail]);
  assert.deepEqual(report.totals, { pass: 1, fail: 1, unverified: 17 });
  assert.equal(report.byModality.cg.unverified, 9);
  assert.equal(report.byModality.game.unverified, 6);
  assert.equal(report.byModality['game-animation'].fail, 1);
  assert.throws(() => gameCgReport([pass, pass]), /duplicate/);
  assert.throws(() => gameCgReport([{ ...pass, evidence: ' ' }]), /evidence/);
  assert.throws(() => gameCgReport([{ ...pass, verdict: 'generated' }]), /verdict/);
  assert.throws(() => gameCgReport([{ ...pass, id: 'C10' }]), /Unknown/);
});
