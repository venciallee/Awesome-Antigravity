import test from 'node:test';
import assert from 'node:assert/strict';
import { plan, agreement } from '../../evals/game-cg/trial.mjs';

const tracks=['detail','optics','acting','feel'];
const tasks=Array.from({length:24},(_,i)=>({
  id:'item-'+i, family:'family-'+i, track:tracks[i%4], brief:'Example '+i,stamp:'stamp-'+i,
}));
const manifest=plan(tasks);
const panel=tasks.flatMap(({id,stamp})=>['p01','p02','p03'].map(person=>({
  kind:'panel',arm:'diagnostic',person,id,stamp,craft:'after',
})));
const judgments=tasks.map(({id,stamp})=>({
  id,stamp,arm:'A',forward:id+'-1',reverse:id+'-2',first:'right',second:'left',
}));

test('independent family denominator, missing votes and order reversals',()=>{
  const empty=agreement(manifest,[],[]);
  assert.equal(empty.overall.A.planned,24);
  assert.equal(empty.overall.A.agreement,null);
  const complete=agreement(manifest,panel,judgments);
  assert.equal(complete.overall.A.agreement,1);
  assert.equal(complete.overall.C.missing,24);
  const partial=agreement(manifest,panel.slice(1),judgments);
  assert.equal(partial.overall.A.missing,1);
  assert.equal(partial.overall.A.agreement,null);
  const unstable=agreement(manifest,panel,judgments.map((q,i)=>i? q:{...q,second:'right'}));
  assert.equal(unstable.overall.A.unstable,1);
  assert.equal(unstable.overall.A.agreement,null);
});

test('pilot rejects duplicate tasks and reused votes or sessions',()=>{
  assert.throws(()=>plan(tasks.slice(1)),/24/);
  assert.throws(()=>plan([...tasks.slice(1),tasks[1]]),/Duplicate/);
  assert.throws(()=>agreement(manifest,[...panel,panel[0]],judgments),/Duplicate/);
  assert.throws(()=>agreement(manifest,panel,[...judgments,judgments[0]]),/duplicate/);
  assert.throws(()=>agreement(manifest,panel,[{...judgments[0],reverse:judgments[0]!.forward}]),/separate/);
  assert.throws(()=>agreement({...manifest,hash:'changed'},panel,judgments),/Changed/);
});
