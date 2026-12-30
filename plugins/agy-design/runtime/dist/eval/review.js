import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

               
                
           
                  
                       
                  
                     
                          
                        
    
                                          
                  
                  
                  
                                             
                                    
                                       
                                                                 
                                                                 
                           
                    
                 
                  
                    
                              
                    
                        
      
                        
                    
                  
                   
                    
                        
                                     
                                     
                       
                                                 
      
                                                                                                        
                                                                                                                                              
                                                
 
                                                                                                             
const hash = (bytes                 ) => createHash('sha256').update(bytes).digest('hex');
const name = /^run-\d+(?:-[0-9a-f]+)?$/;
const batchSize = 6;

// Resolve from the workspace once. Reject links through directories as well as files.
function local(dir        , file        ) {
  const target = join(dir, file);
  if (realpathSync(target) !== target) throw Error('Evidence outside its run');
  return target;
}
function runDir(root        , id        ) {
  if (!name.test(id)) throw Error('Expected a run ID');
  return local(realpathSync(resolve(root)), '.design/.eval/' + id);
}
function load(root        , id        )      {
  const report      = JSON.parse(readFileSync(local(runDir(root, id), 'report.json'), 'utf8'));
  if (report.runId !== id || (report.proof && report.proof.runId !== id)) throw Error('Mismatched run ID');
  return report;
}
function sequence(r     ) {
  return (r.interactions ?? []).map((s) => {
    if (!s.boardId || typeof s.click !== 'string' || !['auto', 'journey'].includes(s.mode))
      throw Error('Invalid action identity');
    return JSON.stringify([s.boardId, s.mode, s.click]);
  });
}

export function inspectRun(root        , report     , prior      ) {
  const runId = report.runId,
    dir = runDir(root, runId),
    prefix = '.design/.eval/' + runId + '/';
  const gaps           = [],
    failed           = [],
    images          = [];
  const seen = new Set        (),
    byBoard = new Map                ();
  function capture(
    board        ,
    file                    ,
    kind        ,
    action         ,
    expected                ,
  ) {
    if (
      !file ||
      !/^(shots|steps|viewports|journeys|playback|crops)\/[^/\\]+\.png$/.test(file) ||
      !file.startsWith(kind + '/')
    ) {
      gaps.push(board + ': missing ' + kind);
      return;
    }
    try {
      const path = local(dir, file),
        stat = statSync(path);
      if (!stat.isFile() || stat.size > 128 * 1024 * 1024 || seen.has(path)) throw Error('Invalid capture');
      const bytes = readFileSync(path);
      if (bytes.length < 33 || bytes.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452')
        throw Error('Invalid header');
      const width = bytes.readUInt32BE(16),
        height = bytes.readUInt32BE(20),
        sha256 = hash(bytes);
      if (!width || !height || (expected !== undefined && expected !== sha256)) throw Error('Changed image');
      seen.add(path);
      images.push({ board, file, width, height, sha256, action });
    } catch {
      gaps.push(board + ': unavailable, invalid or reused ' + file);
    }
  }
  for (const [board, file] of Object.entries(report.screenshots ?? {})) {
    byBoard.set(board, 0);
    capture(
      board,
      typeof file === 'string' && file.startsWith(prefix) ? file.slice(prefix.length) : '',
      'shots',
      undefined,
      report.evidence?.[board]?.screenshotSha256,
    );
  }
  for(const [board,layout] of Object.entries(report.compositions??{})){
    if(layout.cropImage)capture(board,layout.cropImage,'crops');
  }
  for (const board of new Set([...Object.keys(report.metrics ?? {}), ...(report.proof?.boardIds ?? [])]))
    if (!byBoard.has(board)) gaps.push('Missing board capture ' + board);
  if (!byBoard.size || report.engine?.chromiumAvailable !== true) gaps.push('No live board captures');
  const actions = sequence(report);
  for (const [i, s] of (report.interactions ?? []).entries()) {
    if (!s.passed) failed.push(actions[i] );
    if (!byBoard.has(s.boardId)) gaps.push('Uncaptured board ' + s.boardId);
    else byBoard.set(s.boardId, byBoard.get(s.boardId)  + 1);
    if (s.mode === 'journey' || s.screenshot) capture(s.boardId, s.screenshot, 'steps', s.click);
    if (s.effect === 'round-trip' || s.returnScreenshot) capture(s.boardId, s.returnScreenshot, 'steps', s.click + '/return');
  }
  for (const s of report.routes ?? []) {
    if (!s.passed) failed.push(s.from + '/' + s.click);
    capture(s.to, s.screenshot, 'journeys', s.from + '/' + s.click);
  }
  for (const s of report.playback ?? []) {
    if (!s.passed) failed.push(s.boardId + '/' + s.timeMs);
    capture(s.boardId, s.screenshot, 'playback', s.timeMs + 'ms');
    if(s.regionImages){
      capture(s.boardId,s.regionImages.before,'playback','before '+s.timeMs+'ms');
      capture(s.boardId,s.regionImages.after,'playback','at '+s.timeMs+'ms');
    }
  }
  for (const v of report.viewports ?? []) {
    if (!v.passed) failed.push(v.boardId + '/' + v.width + 'x' + v.height);
    if (v.screenshot || !v.passed || v.width === 320) capture(v.boardId, v.screenshot, 'viewports');
    if (v.cutLine) capture(v.boardId, v.cutLine.screenshot, 'viewports');
    if (v.pageEnd) capture(v.boardId, v.pageEnd.screenshot, 'viewports');
    if (v.control) capture(v.boardId, v.control.screenshot, 'viewports', v.control.id);
  }
  const steps =
    (report.interactions ?? []).filter((s) => s.mode === 'journey').length +
    (report.routes?.length ?? 0) +
    (report.playback?.length ?? 0);
  if (!steps) gaps.push('No explicit journey');
  if (report.proof && steps !== report.proof.declaredSteps) gaps.push('Missing or substituted steps');
  if (report.actionCoverage?.lost.length) gaps.push('Automatic targets removed');
  if (prior) {
    if (prior.runId === runId) throw Error('Expected a different baseline');
    if (prior.proof?.planHash !== report.proof?.planHash) gaps.push('Changed task plan');
    for (const board of Object.keys(prior.screenshots ?? {}))
      if (!byBoard.has(board)) gaps.push('Removed board ' + board);
    const remaining = [...actions];
    let last = -1;
    for (const key of sequence(prior)) {
      const ordered = JSON.parse(key)[1] === 'journey';
      const pos = remaining.indexOf(key, ordered ? last + 1 : 0);
      if (pos === -1) gaps.push('Missing or reordered ' + key);
      else {
        remaining[pos] = '';
        if (ordered) last = pos;
      }
    }
  }
  if (
    !report.passed ||
    report.p0Count !== 0 ||
    report.p1Count !== 0 ||
    report.findings?.some((f) => ['P0', 'P1'].includes(f.severity))
  )
    failed.push('probe');
  const digest = hash(JSON.stringify([runId, report.proof?.build, report.proof?.planHash, images]));
  if (report.proof?.reviewHash && report.proof.reviewHash !== digest) gaps.push('Changed review captures');
  return {
    runId,
    previousId: prior?.runId,
    status: failed.length ? 'BLOCKED' : gaps.length ? 'INCOMPLETE' : 'REVIEW_REQUIRED',
    clicksByBoard: Object.fromEntries(byBoard),
    images,
    failed,
    gaps,
    digest,
    batches: Math.ceil(images.length / batchSize),
  };
}

export function inventory(root        , id        , previousId         ) {
  const prior = previousId ? load(root, previousId) : undefined;
  const result = inspectRun(root, load(root, id), prior);
  if (prior && inspectRun(root, prior).gaps.length) {
    result.gaps.push('Baseline evidence incomplete');
    if (result.status === 'REVIEW_REQUIRED') result.status = 'INCOMPLETE';
  }
  return result;
}

// Return image paths without the author's verdict, prose, source or numerical scores.
export function reviewBatch(root        , id        , batch = 1) {
  const report = load(root, id),
    r = inspectRun(root, report);
  if (!report.proof?.reviewHash || r.digest !== report.proof.reviewHash)
    throw Error('Missing or changed review captures. Re-run the probe.');
  if (!Number.isInteger(batch) || batch < 1 || batch > r.batches) throw Error('Invalid review batch');
  return {
    runId: id,
    build: report.proof.build,
    planHash: report.proof.planHash,
    reviewHash: r.digest,
    batch,
    batches: r.batches,
    images: r.images
      .slice((batch - 1) * batchSize, batch * batchSize)
      .map((i) => ({ ...i, file: '.design/.eval/' + id + '/' + i.file })),
  };
}
