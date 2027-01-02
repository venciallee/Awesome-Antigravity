import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoStampUeIds } from '../src/compiler/index.ts';
import { checkController, controlChanges } from '../src/eval/static-probes.ts';
import { compareActionScope, carryTargets } from '../src/eval/revision-scope.ts';

const controls = '<button type="button" data-ue-id="choose">Choice</button>';
const handler = 'onAction("preview", () => {});';

test('direct controller feedback separates unmapped buttons from native, routed and delegated actions', () => {
  const notes = (html: string, logic = handler) =>
    checkController('gallery', logic, html).filter(x => x.id === 'FLOW-UNBOUND');
  assert.equal(notes(controls).length, 1);
  assert.equal(notes(controls)[0]?.severity, 'P2');
  assert.equal(notes(controls)[0]?.message.includes('Choice'), false);
  for (const attr of ['hidden','inert','disabled','aria-disabled="true"','data-flow-to="detail"',
    'data-action="preview"','data-flow-choice="panel:open"','popovertarget="details"','commandfor="dialog"'])
    assert.deepEqual(notes(controls.replace('type=', attr+' type=')), []);
  assert.deepEqual(notes(controls.replace('"button"', '"submit"')), []);
  assert.deepEqual(notes(controls, handler+'boardRoot.addEventListener("click", () => {});'), []);
  assert.deepEqual(notes('<!--'+controls+'-->'), []);
});

test('possible control renames are hints only, omit labels and reject ambiguous matches', () => {
  const ids=(html:string)=>autoStampUeIds(html).ueIdIndex;
  const markup='<button aria-label="Local test caption">Act</button>';
  const before=ids(markup);
  const next=markup.replace('<button','<button data-ue-id="renamed"');
  const warnings=controlChanges('gallery',before,ids(next));
  assert.equal(warnings.length,1);
  assert(warnings[0]?.message.includes(before[0]!.ueId));
  assert(warnings[0]?.message.includes('possible rename to renamed'));
  assert(!JSON.stringify(warnings).includes('Local test caption'));
  assert.deepEqual(controlChanges('gallery',before,before),[]);
  const repeated=ids(next+next.replace('renamed','another'));
  assert(!controlChanges('gallery',before,repeated)[0]?.message.includes('possible rename'));
  assert(!controlChanges('gallery',repeated,ids(markup))[0]?.message.includes('possible rename'));
  assert.equal(controlChanges('gallery',before,ids('<span>Act</span>'))[0]?.id,'FLOW-BUTTON-CHANGE');
});

const check = { boardId: 'gallery', click: 'choose', expect: [{ueId:'selection',text:'Long synthetic receipt'}] };
const next = {...check, expect:[{ueId:'selection',text:'Short'}]};
const auto = {boardId:'gallery',click:'expand',passed:false};
const prior = { runId:'run-555', boardIds:['gallery'], boardUids:{gallery:'A'}, checks:[check], automatic:[auto] };
const now = { boards:new Map([['gallery','A']]), checks:[next], steps:[{...auto,click:'choose'}] };

test('a rewritten expectation does not erase an untested control or echo previous copy', () => {
  const r=compareActionScope(prior,now);
  assert.deepEqual(r?.changed,[{boardId:'gallery',click:'choose',step:1}]);
  assert.deepEqual(r?.missing,[{boardId:'gallery',click:'expand',previouslyPassed:false}]);
  assert(!JSON.stringify(r).includes('receipt'));
  assert(!JSON.stringify(r).includes('Short'));
  assert.deepEqual(carryTargets([], [r!,r!]), [auto]);
  const restored = { ...auto, passed:true };
  assert.deepEqual(carryTargets([restored], [r!]), [restored]);
  assert.equal(compareActionScope(prior,{...now,steps:[auto]})?.missing.length,0);
  assert.equal(compareActionScope(prior,{...now,checks:[check],steps:[auto]}),undefined);
  assert.equal(compareActionScope(prior,{...now,checks:[check]})?.missing.length,1);
});

test('distinguishes newly permitted scrolling from a fresh assertion without publishing copy',()=>{
  const reveal={...check,expect:check.expect.map(e=>({...e,reveal:true}))};
  const r=compareActionScope(prior,{...now,checks:[reveal]});
  assert.equal(r?.changed[0]?.nowAllowsScroll,1);
  assert(!JSON.stringify(r).includes('Long synthetic'));
  assert.equal(compareActionScope({...prior,checks:[reveal]},{...now,checks:[check]})?.changed[0]?.nowAllowsScroll,undefined);
  const fresh={...reveal,expect:[{...reveal.expect[0]!,ueId:'another'}]};
  assert.equal(compareActionScope(prior,{...now,checks:[fresh]})?.changed[0]?.nowAllowsScroll,undefined);
});

test('avoid inferring a revision across new board identities, different tasks or different synthetic inputs', () => {
  assert.equal(compareActionScope(prior,{...now,boards:new Map([['gallery','B']])}),undefined);
  assert.equal(compareActionScope(prior,{...now,boards:new Map([['gallery','A'],['spare','C']])}),undefined);
  assert.equal(compareActionScope(prior,{...now,checks:[{...next,click:'cancel'}]}),undefined);
  assert.equal(compareActionScope(prior,{...now,checks:[{...next,edit:{ueId:'name',text:'new'}}]}),undefined);
  assert.equal(compareActionScope(prior,{...now,checks:[next,check]}),undefined);
  assert.equal(compareActionScope(prior,{...now,checks:[]}),undefined);
});

test('compare signed size thresholds for the same target without equating different tasks', () => {
  const sized = (minDelta:number,ueId='list',axis:'width'|'height'='height')=>({...check,resize:{minDelta,ueId,axis}});
  const change=(a:typeof check,b:typeof check)=>compareActionScope({...prior,checks:[a]},{...now,checks:[b]})?.changed[0]?.sizeChange;
  assert.deepEqual(change(sized(70),sized(48)),{axis:'height',before:70,after:48,relaxed:true});
  assert.equal(change(sized(-70),sized(-48))?.relaxed,true);
  assert.equal(change(sized(70),check)?.relaxed,true);
  assert.equal(change(check,sized(70))?.relaxed,false);
  assert.equal(change(sized(48),sized(70))?.relaxed,false);
  assert.equal(change(sized(70),sized(48,'other')),undefined);
  assert.equal(change(sized(70),sized(48,'list','width')),undefined);
  assert.equal(change(sized(-70),sized(48)),undefined);
  assert.equal(change(sized(70),sized(70)),undefined);
});
