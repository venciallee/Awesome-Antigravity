import { join } from 'node:path';
import { readDependency, approvedRoot } from '../storage/build-inputs.js';
import { layerSource } from '../storage/source-edit.js';
import { atomicWriteJson, getDesignDir, readManifest, sha256Hex } from '../storage/topology.js';
import { upsertBoard } from '../storage/workspace.js';
                                              
import { buildIdentity,            } from './proof.js';
                                                         
                                                           

                                   
                  
                                     
                                                                      
                                                                           
                                                                 
                                                                           
            
                                                            
                                                                       
                                                  
                                                            
                          
                         
                                      
    
               
                                       
                                                                                                                                                               
                                                       
                                                                             
                                                                                        
                                                                
                                    
                                      
 
const validRun = (id        ) => /^run-\d+(?:-[a-f0-9]+)?$/.test(id);
const validId = (id        ) => /^[a-zA-Z0-9_-]+$/.test(id) && !Object.hasOwn(Object.prototype, id);
export function readRun(root        , runId        )         {
  if (!validRun(runId)) throw Error('Invalid design probe ID');
  const bytes = readDependency(root, '.eval/' + runId + '/report.json');
  if (!bytes) throw Error('Missing probe. Retain the original run or start a new baseline.');
  const report = JSON.parse(bytes.toString());
  if (report.proof?.runId !== runId || !report.proof?.planHash)
    throw Error('Expected a versioned design probe');
  return report;
}

// A second pass on the same build and plan cannot establish that a missing
// action has been repaired. Carry evidence forward only, never run checks or
// inputs from an implicit baseline. An explicit baseline takes precedence.
export function unresolvedCoverage(root        , build        , planHash        , boardIds          ) {
  const bytes = readDependency(root, '.eval/latest.json');
  if (!bytes) return;
  let previous        ;
  try { previous = JSON.parse(bytes.toString()); } catch { return; }
  const proof = previous?.proof;
  if (!proof || !validRun(proof.runId) || proof.build !== build || proof.planHash !== planHash ||
    !Array.isArray(proof.boardIds) || JSON.stringify(proof.boardIds) !== JSON.stringify(boardIds) ||
    !previous.actionCoverage?.lost?.length || !Array.isArray(previous.automaticTargets)) return;
  const ids = new Set(boardIds);
  const targets = previous.automaticTargets.filter(t =>
    t && ids.has(t.boardId) && typeof t.click === 'string' && t.click.length > 0 && typeof t.passed === 'boolean');
  if (!targets.length) return;
  return { runId:proof.runId, automaticTargets:targets, interactions:[] };
}

// A screenshot path alone is insufficient. An older preview can remain on disk after an edit.
export function verifiedShots(root        , r        ) {
  const files                         = {};
  for (const id of r.proof.boardIds) {
    if (!validId(id) || !validRun(r.proof.runId)) continue;
    const expected = r.evidence[id]?.screenshotSha256;
    if (!expected) continue;
    const file = '.eval/' + r.proof.runId + '/shots/' + id + '.png';
    const bytes = readDependency(root, file);
    if (bytes && sha256Hex(bytes) === expected) files[id] = '.design/' + file;
  }
  return files;
}

function checks(r        ) {
  const points = new Map                 ();
  for (const v of r.viewports) points.set([v.boardId, v.mode, v.width + 'x' + v.height + (v.textScale ? '@' + v.textScale : '')].join('/'), v.passed);
  const steps = (
    title        ,
    rows                                                                                         ,
  ) => {
    rows.forEach((s, n) =>
      points.set(
        [title, n, s.boardId ?? s.from, s.click, s.to].filter((x) => x !== undefined).join('/'),
        s.passed,
      ),
    );
  };
  steps('journey', r.routes);
  steps(
    'action',
    r.interactions.filter((x) => x.mode === 'journey'),
  );
  r.interactions.filter(s => s.mode === 'journey').forEach((step, i) => {
    step.revealed?.forEach((item, j) => {
      if (item.context) points.set(['reading', i, step.boardId, j, item.id].join('/'), item.context === 'visible');
    });
  });
  steps('playback', r.playback);
  return points;
}
export function compareRuns(root        , before        , after        , visual                                                         ) {
  const a = before.proof,
    b = after.proof;
  const missing           = [],
    regressions           = [],
    improvements           = [];
  if (a.planHash !== b.planHash) missing.push('changed probe plan');
  if (!a.boardIds.length || JSON.stringify([...a.boardIds].sort()) !== JSON.stringify([...b.boardIds].sort()))
    missing.push('changed board selection');
  const prior = verifiedShots(root, before),
    current = verifiedShots(root, after);
  const changed           = [];
  for (const id of a.boardIds) {
    if (!before.geometry?.[id] || before.geometry[id] !== after.geometry?.[id])
      missing.push('changed or unknown viewport ' + id);
    if (!prior[id] || !current[id]) missing.push('missing or changed screenshot ' + id);
    else if (before.evidence[id]?.screenshotSha256 !== after.evidence[id]?.screenshotSha256) changed.push(id);
  }
  const lost = after.actionCoverage?.lost ?? [];
  for (const target of lost) {
    const key = target.boardId + '/auto/' + target.click;
    if (target.passed) regressions.push(key);
    else missing.push('automatic target no longer exercised ' + key);
  }
  for (const proof of [a, b]) {
    for (const reason of proof.missing)
      if (
        reason !== 'independent visual review' &&
        reason !== 'device replay' &&
        !reason.startsWith('baseline comparison ')
      )
        missing.push(reason);
  }
  const old = checks(before),
    now = checks(after);
  if (!old.size) missing.push('no observed checks');
  for (const key of new Set([...old.keys(), ...now.keys()])) {
    if (!old.has(key) || !now.has(key)) missing.push('unmatched ' + key);
    else if (old.get(key) && !now.get(key)) regressions.push(key);
    else if (!old.get(key) && now.get(key)) improvements.push(key);
  }
  // Preserve multiplicity when several findings share the same rule and target.
  const blockers = (r        ) =>
    r.findings
      .filter(
        (x) =>
          x.id !== 'ACTION-LOST' &&
          (x.severity === 'P0' ||
            (x.id.startsWith('THEME-') && x.severity !== 'P2') ||
            x.id.startsWith('SYSTEM-') ||
            x.id === 'FLOW-FACT-01'),
      )
      .filter(
        (x) =>
          !x.id.startsWith('ACTION-') || !lost.some((t) => t.boardId === x.boardId && t.click === x.ueId),
      )
      .map((f) => [f.boardId, f.id, f.ueId].filter(Boolean).join('/'));
  const newFailures = blockers(after);
  for (const f of blockers(before)) {
    const i = newFailures.indexOf(f);
    if (i >= 0) newFailures.splice(i, 1);
    else improvements.push(f);
  }
  regressions.push(...newFailures);
  if (visual) {
    for (const gap of visual.missing) missing.push('unverified state ' + gap);
    for (const p of visual.pairs) {
      if (!p.changed) continue;
      if (!changed.includes(p.board)) changed.push(p.board);
      if (p.phase === 'region') regressions.push('preserved region changed ' + JSON.stringify([p.board,p.step,p.target]));
    }
  }
  const states = visual && {
    total: visual.pairs.length,
    changed: visual.pairs.filter(p => p.changed).length,
    preserved: visual.pairs.filter(p => p.phase === 'region' && !p.changed).length,
  };
  const status = regressions.length
    ? 'regressed'
    : missing.length
      ? 'incomparable'
      : changed.length
        ? 'needs-visual-review'
        : 'unchanged';
  return {
    status,
    before: a.runId,
    after: b.runId,
    changed,
    ...(states ? { states } : {}),
    missing: [...new Set(missing)],
    regressions,
    improvements,
    prior,
    current,
  };
}

// Opt-in recovery copies contain only board-owned source. Shared definitions remain live.
export function saveDraftSources(root        , boards              , runId        ) {
  const index                         = {};
  if (!validRun(runId)) throw Error('Invalid checkpoint run');
  for (const board of boards) {
    if (
      !validId(board.id) ||
      !board.file.endsWith('.html') ||
      approvedRoot(root, board) !== root ||
      board.status === 'approved' ||
      board.status === 'implemented'
    )
      continue;
    const html = layerSource(root, board, 'html');
    if (!html) continue;
    const data = {
      id: board.id,
      platform: board.platform,
      w: board.w,
      h: board.h,
      label: board.label,
      html: html.text,
      css: layerSource(root, board, 'css')?.text ?? '',
      logicJs: layerSource(root, board, 'logicJs')?.text ?? '',
    };
    const file = join(getDesignDir(root), '.eval', runId, 'sources', board.id + '.json');
    atomicWriteJson(file, data);
    index[board.id] = sha256Hex(readDependency(root, '.eval/' + runId + '/sources/' + board.id + '.json') );
  }
  return index;
}

// Keep source paths out of visual review batches. Authors can look up a saved
// layer by run and board without replacing the current draft.
export function draftReference(root        , run        , id        ) {
  if (!validId(id) || !run.proof.boardIds.includes(id) || !run.checkpoint?.[id]) return;
  const file = '.eval/' + run.proof.runId + '/sources/' + id + '.json';
  const bytes = readDependency(root, file);
  if (!bytes || sha256Hex(bytes) !== run.checkpoint[id]) return;
  return { file: '.design/' + file, sha256: run.checkpoint[id] };
}

export function recoverDraft(root        , runId        , id        , newId        , exploration = false) {
  if (!validId(id) || !validId(newId) || id === newId) throw Error('Use a new safe draft ID');
  const report = readRun(root, runId);
  const data = readDependency(root, '.eval/' + runId + '/sources/' + id + '.json');
  if (!data || !report.proof.boardIds.includes(id) || report.checkpoint?.[id] !== sha256Hex(data))
    throw Error('Missing or changed draft checkpoint');
  const snap = JSON.parse(data.toString());
  if (snap.id !== id || typeof snap.html !== 'string') throw Error('Invalid draft checkpoint');
  if (
    Object.keys(readManifest(root).boards).some((key) => key.replace(/[^a-zA-Z0-9_-]/g, '-') === newId) ||
    ['boards/' + newId + '.html', 'boards/' + newId + '.css', 'logic/' + newId + '.js'].some((p) =>
      readDependency(root, p),
    )
  )
    throw Error('Draft ID already in use');
  const { board } = upsertBoard(root, {
    id: newId,
    createOnly: true,
    exploration,
    html: snap.html,
    css: snap.css,
    logicJs: snap.logicJs,
    w: snap.w,
    h: snap.h,
    platform: snap.platform,
    label: snap.label + ' · recovered',
  });
  return { board, runId, source: id };
}

export function directionEvidence(root        , args                         )                          {
  if (args.candidateRunId === undefined) return;
  const r = readRun(root, String(args.candidateRunId)),
    ids = r.proof.boardIds;
  const shots = verifiedShots(root, r);
  if (
    ids.length < 2 ||
    ids.length > 6 ||
    ids.some((id) => !shots[id]) ||
    r.proof.missing.includes('inputs changed during probe') ||
    r.proof.build !== buildIdentity(root, ids)
  )
    throw Error('Expected 2–6 current rendered candidates from one probe');
  if (
    !Array.isArray(args.references) ||
    !args.references.length ||
    args.references.some((id) => !ids.includes(id))
  )
    throw Error('Reference the selected candidate from this run');
  if (typeof args.reason !== 'string' || !args.reason.trim())
    throw Error('With candidateRunId, supply reason comparing the visual tradeoff and the task outcome.');
  if (args.reason.length > 600)
    throw Error('Shorten reason to at most 600 characters (received ' + args.reason.length + '). Keep the visual tradeoff and the task outcome.');
  const images = Object.fromEntries(ids.map((id) => [id, r.evidence[id] .screenshotSha256 ]));
  if (new Set(Object.values(images)).size !== ids.length)
    throw Error('Identical candidate renders. Change the visual premise or reuse the existing direction.');
  const manifest=readManifest(root);
  const compositions                                                                  ={};
  for(const id of args.references){
    const board=manifest.boards[id],frame=r.compositions?.[id];
    if(!board||!frame||frame.truncated||frame.anchors.length>12||frame.anchors.length<2)continue;
    const anchors=frame.anchors.map(({role,x,y,width,height})=>({role,x,y,width,height}));
    if(anchors.some(a=>typeof a.role!=='string'||!/^[a-z][a-z0-9-]{0,39}$/.test(a.role)||
        ![a.x,a.y,a.width,a.height].every(Number.isFinite)||a.width<=0||a.height<=0))continue;
    compositions[id]={width:board.w,height:board.h,anchors};
  }
  return {
    ...(Object.keys(compositions).length?{compositions}:{}),
    runId: r.proof.runId,
    build: r.proof.build,
    reason: args.reason,
    mode: args.authoringMode === 'independent' ? 'independent' : 'same-session',
    images,
  };
}

export function replayInputs(report        ) {
  const plan = report.replay;
  if (!plan) throw Error('No replay plan in this report. Supply the original checks explicitly.');
  const { interactionChecks, journeys, playbackChecks, activePacks, layers, evidenceProfile } = plan;
  const themePairs = plan.themePairs ?? [];
  const digest = sha256Hex(
    JSON.stringify([
      interactionChecks,
      journeys,
      playbackChecks,
      activePacks,
      layers,
      evidenceProfile,
      ...(themePairs.length ? [themePairs] : []),
    ]),
  );
  if (
    digest !== report.proof.planHash ||
    !Array.isArray(activePacks) ||
    !Array.isArray(layers) ||
    !layers.every((x) => x === 1 || x === 3) ||
    !activePacks.every((id) => typeof id === 'string') ||
    !['draft', 'prototype', 'formal', 'handoff'].includes(evidenceProfile) ||
    !report.proof.boardIds.length
  )
    throw Error('Changed or invalid replay plan');
  return {
    interactionChecks,
    journeys,
    playbackChecks,
    activePacks,
    layers,
    evidenceProfile,
    themePairs,
    boardIds: report.proof.boardIds,
  };
}
