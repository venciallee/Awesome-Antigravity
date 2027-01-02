import test from 'node:test';
import assert from 'node:assert/strict';
import { stopDecision } from '../../scripts/cg-stop.mjs';
import { designPrompt } from '../ui/ue/design-mode.ts';

test('only resume an unfinished Studio Banana build once, with no transcript echo', () => {
  const lastUserInput = designPrompt('A little blue bell', 'game', true);
  const event = {hookEventName:'Stop', terminationReason:'NO_TOOL_CALL', lastUserInput};
  const request = {type:'USER_INPUT',content:'<USER_REQUEST>\n'+lastUserInput+'\n</USER_REQUEST>'};
  const pending = [request,{tool_calls:[{name:'invoke_subagent',args:{TypeName:'"image-generator"'}}]}];
  const decision = stopDecision(event,()=>pending);
  assert.equal(decision.decision,'continue');
  const scoped=lastUserInput+'\n\n[AGY Design · Active board: Study]\n{}';
  assert.equal(stopDecision({...event,lastUserInput:scoped},()=>[
    {...request,content:'<USER_REQUEST>'+scoped+'</USER_REQUEST>'},pending[1],
  ]).decision,'continue');
  assert.ok(!decision.reason.includes('blue bell'));
  for (const change of [{executionNum:1},{continuationActive:true},{terminationReason:'ERROR'},
    {terminationReason:'USER_CANCELED'},{lastUserInput:'/design banana tea'},{lastUserInput:'/design-cg game run'}])
    assert.deepEqual(stopDecision({...event,...change},()=>{throw Error('unexpected read')}),{});
  for (const call of [{name:'ask_question'},{name:'ask_permission'},{name:'call_mcp_tool',args:{ToolName:'"design_probe"'}}])
    assert.deepEqual(stopDecision(event,()=>[...pending,{tool_calls:[call]}]),{});
  assert.deepEqual(stopDecision(event,()=>[...pending,request]),{});
  const tool=(ToolName:string, args:unknown)=>({name:'call_mcp_tool',args:{ToolName,Arguments:JSON.stringify(args)}});
  const concept=tool('design_upsert_board',{id:'ref',html:'<img data-banana-concept="ref">'});
  const check=tool('design_probe',{boardIds:['ref'],layers:[1]});
  const play=tool('design_probe',{boardIds:['scene'],playbackChecks:[{boardId:'scene',changed:'orb'}]});
  assert.equal(stopDecision(event,()=>[...pending,{tool_calls:[concept,check]}]).decision,'continue');
  assert.deepEqual(stopDecision(event,()=>[...pending,{tool_calls:[concept,check,play]}]),{});
  assert.equal(stopDecision(event,()=>[...pending,{tool_calls:[play,tool('design_upsert_board',{id:'scene'})]}]).decision,'continue');
  assert.deepEqual(stopDecision(event,()=>[...pending,{type:'USER_INPUT',content:'cancel'}]),{});
});
