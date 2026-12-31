// Offline pilot. Keep the private briefs, mapping and votes outside the plugin.
// Reuse the shared randomized panel and its rejection of delivery votes.
import { resolve, join, dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { check, digest, json, png, save } from '../visual/core.mjs';
import { issue, receive, votes } from '../revision-study/ballot.mjs';

const tracks = ['detail','optics','acting','feel'];
const arms = ['A','B','C','U'];
const labels = ['before','after','tie','neither'];
const stamp = record => digest(JSON.stringify(record));

export function plan(tasks) {
  check(Array.isArray(tasks) && tasks.length === 24, 'Expected 24 families');
  const seen = new Set(), families = new Set(), stimuli = new Set();
  for (const item of tasks) {
    check(item && typeof item.id==='string' && /^[a-z][a-z0-9-]{1,40}$/.test(item.id) && !seen.has(item.id), 'Duplicate or missing task');
    check(typeof item.family==='string' && item.family.trim() && !families.has(item.family.trim()), 'Duplicate or missing family');
    check(tracks.includes(item.track) && typeof item.brief==='string' && item.brief.trim(), 'Missing track or brief');
    if(item.stimulus){
      check(!stimuli.has(item.stimulus),'Repeated frame pair across families');
      stimuli.add(item.stimulus);
    }
    seen.add(item.id);
    families.add(item.family.trim());
  }
  check(tracks.every(k=>tasks.filter(x=>x.track===k).length===6),'Use six families per track');
  return {tasks, hash: stamp(tasks)};
}

export function entry(item, root) {
  const {id,task,states,frames}=item;
  check(typeof id==='string' && typeof task==='string' && task.trim() &&
    Array.isArray(states) && states.length>0 && states.length<=12 &&
    states.every(s=>typeof s==='string' && s.trim()) &&
    Array.isArray(frames) && frames.length===2 && frames.every(f=>Array.isArray(f) && f.length===states.length),
    'Expected two aligned original frame sequences');
  const assets = frames.map(group=>group.map(name=>png(resolve(root,name))));
  for(const [i,a] of assets[0].entries()){
    const b=assets[1][i];
    check(a.w===b.w && a.h===b.h,'Mismatched frame sizes');
  }
  const hashes = assets.map(group=>group.map(p=>p.hash));
  return {id,task,states,arm:'diagnostic',stamp:stamp([id,task,states,hashes]),stimulus:stamp(hashes.map(stamp).sort()),
    pics:assets.map(group=>group.map(p=>p.url))};
}

// Outcomes are decoded to canonical order before scoring. One row per family,
// per arm and anonymous seat. No repeats or position-sensitive wins.
export function agreement(manifest, people, predictions) {
  const {tasks,hash}=plan(manifest.tasks);
  check(manifest.hash===hash,'Changed plan');
  const panel=new Map(), decisions=new Map(), sessions=new Set();
  for (const v of people) {
    const item=tasks.find(t=>t.id===v.id);
    check(v.kind==='panel' && v.arm==='diagnostic' && item?.stamp && item.stamp===v.stamp &&
      v.person && labels.includes(v.craft),'Unbound human judgment');
    const seats=panel.get(v.id) ?? new Map();
    check(!seats.has(v.person),'Duplicate participant for this task');
    seats.set(v.person,v.craft);panel.set(v.id,seats);
  }
  for (const v of predictions) {
    const item=tasks.find(t=>t.id===v.id), key=v.id+'/'+v.arm;
    check(item?.stamp && item.stamp===v.stamp && arms.includes(v.arm) && !decisions.has(key),'Unbound or duplicate model outcome');
    check([v.forward,v.reverse].every(x=>typeof x==='string' && x.trim()===x && x) &&
      v.forward!==v.reverse && !sessions.has(v.forward) && !sessions.has(v.reverse),
      'Use separate sessions for both orders');
    const sides=['left','right','tie','neither'];
    check(sides.includes(v.first) && sides.includes(v.second),'Missing order');
    const first=labels[sides.indexOf(v.first)];
    const second=['after','before','tie','neither'][sides.indexOf(v.second)];
    decisions.set(key,first===second ? first : 'unstable');
    sessions.add(v.forward);sessions.add(v.reverse);
  }
  const rows=tasks.map(t=>{
    const seats=[...(panel.get(t.id)?.values()??[])];
    const scores=Object.fromEntries(arms.map(a=>{
      const answer=decisions.get(t.id+'/'+a);
      if(!answer || seats.length<3)return [a,null];
      return [a,answer==='unstable'?'unstable':seats.filter(v=>v===answer).length/seats.length];
    }));
    return {id:t.id,track:t.track,judgments:seats.length,scores};
  });
  function results(items){
    return Object.fromEntries(arms.map(arm=>{
      const values=items.map(i=>i.scores[arm]),measured=values.filter(Number.isFinite);
      return [arm,{planned:items.length,measured:measured.length,missing:values.filter(x=>x===null).length,
        unstable:values.filter(x=>x==='unstable').length,
        agreement:measured.length===items.length?measured.reduce((a,b)=>a+b,0)/items.length:null}];
    }));
  }
  return {hash,metric:'craft vote share, pilot only',rows,overall:results(rows),
    byTrack:Object.fromEntries(tracks.map(t=>[t,results(rows.filter(r=>r.track===t))]))};
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [command,file,out,seat]=process.argv.slice(2);
  if(command==='freeze'){
    const tasks=json(file).map(item=>{
      const {stamp,stimulus}=entry(item,dirname(file));
      return {...item,stamp,stimulus};
    });
    mkdirSync(out,{recursive:true,mode:0o700});
    save(join(out,'plan.json'),plan(tasks));
  }else if(command==='issue'){
    const entries=json(file).map(item=>entry(item,dirname(file)));
    const frozen=json(join(out,'plan.json'));
    check(frozen.hash===plan(frozen.tasks).hash && entries.length===frozen.tasks.length &&
      entries.every(e=>frozen.tasks.some(t=>e.id===t.id && e.stamp===t.stamp)), 'Changed stimulus');
    check(/^[a-z0-9-]{4,48}$/.test(seat),'Use an anonymous seat');
    issue(out,seat,'panel',entries,join(out,seat+'.html'));
  }else if(command==='receive') receive(out,json(file));
  else if(command==='report')console.log(JSON.stringify(agreement(json(join(out,'plan.json')),votes(out),json(file)),null,2));
  else throw Error('Use freeze | issue | receive | report, then input file and study directory');
}
