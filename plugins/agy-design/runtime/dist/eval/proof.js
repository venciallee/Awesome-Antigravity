import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeSourceHashes } from '../export/release.js';
import { inventory } from './review.js';
import { decisionHash } from '../storage/direction.js';
import {
  atomicWriteJson,
  withBoardLock,
  getDesignDir,
  sha256Hex,
  readManifest,
} from '../storage/topology.js';

                                                                   
export function buildIdentity(root        , ids          ) {
  return sha256Hex(
    JSON.stringify([computeSourceHashes(root, { boardIds: ids }).inputFingerprint, decisionHash(root, ids)]),
  );
}
                        
                     
                
                   
                
                   
                     
                    
                                             
                                       
                     
                        
              
                 
 

export function currentProof(root        , runId         ) {
  if (runId && !/^run-\d+(?:-[a-f0-9]+)?$/.test(runId)) throw Error('Invalid run ID');
  const dir = join(getDesignDir(root), '.eval');
  const path = runId ? join(dir, runId, 'report.json') : join(dir, 'latest.json');
  if (!existsSync(path)) return { status: 'missing'          };
  const proof                    = JSON.parse(readFileSync(path, 'utf8')).proof;
  if (!proof) return { status: 'unverified'         , reason: 'Legacy report without build identity' };
  const stale = buildIdentity(root, proof.boardIds) !== proof.build;
  const manifest = readManifest(root);
  const uncovered = Object.values(manifest.boards)
    .filter((b) => b.status !== 'archived' && b.zone !== 'exploration' && !proof.boardIds.includes(b.id))
    .map((b) => b.id);
  if (!/^run-\d+(?:-[a-f0-9]+)?$/.test(proof.runId) || (runId && proof.runId !== runId))
    throw Error('Invalid stored run');
  const file = join(dir, proof.runId, 'reviews.json');
  const receipts            = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  const reviews = receipts.filter((r) => r.build === proof.build && r.planHash === proof.planHash);
  const last = (kind                 ) => reviews.filter((r) => r.kind === kind).at(-1);
  // An author's successful inspection must not clear an independent rejection.
  // Old receipts without provenance remain useful notes, not independent passes.
  const selfReview=reviews.filter(r=>r.kind==='visual'&&r.reviewer!=='independent'&&r.reviewer!=='user').at(-1);
  const visual = reviews.filter(r=>r.kind==='visual' && (r.reviewer==='independent'||r.reviewer==='user'||r.status==='failed')).at(-1),
    device = last('device'),
    simulator = last('simulator');
  const missing = proof.missing.filter(
    (x) =>
      !(x === 'independent visual review' && visual?.status === 'passed') &&
      !(x === 'device replay' && device?.status === 'passed'),
  );
  if(last('visual')?.status==='passed' && proof.reviewHash && inventory(root,proof.runId).digest!==proof.reviewHash)
    missing.push('changed review captures');
  const failed = proof.status === 'failed' || [visual, device, simulator].some((x) => x?.status === 'failed');
  return {
    ...proof,
    missing,
    status: stale ? 'stale' : failed ? 'failed' : missing.length ? 'unverified' : 'passed',
    uncovered,
    attestations: { visual, selfReview, device, simulator },
  };
}

// Attestations never constitute device discovery or user approval.
                          
                                          
                                           
                      
                
                   
                                             
               
                     
 
export function recordReview(root        , args                         ) {
  const runId = String(args.runId ?? '');
  if (!/^run-\d+(?:-[a-f0-9]+)?$/.test(runId)) throw Error('Invalid run ID');
  if (
    !['visual', 'simulator', 'device'].includes(String(args.kind)) ||
    !['passed', 'failed', 'unverified'].includes(String(args.status)) ||
    typeof args.note !== 'string' ||
    !args.note.trim() ||
    args.note.length > 1200
  )
    throw Error('Provide type, status and an observation');
  if(args.reviewer!==undefined && (typeof args.reviewer!=='string'||!['author','independent','user'].includes(args.reviewer)))throw Error('Unknown review source');
  const note = args.note;
  return withBoardLock(root, 'review-' + runId, () => {
    const report = currentProof(root, runId);
    if (
      !('build' in report) ||
      !report.build ||
      report.status === 'stale' ||
      report.build !== args.build ||
      report.planHash !== args.planHash
    )
      throw Error('Missing, stale or mismatched evidence. Re-run the original scope.');
    if(args.kind==='visual' && args.status==='passed' && report.reviewHash){
      const packet=inventory(root,runId);
      if(packet.digest!==report.reviewHash || args.reviewHash!==packet.digest || packet.gaps.some(g=>g!=='No explicit journey'))
        throw Error('Missing or changed review captures. Read the current review batches before recording a pass.');
    }
    const receipt          = {
      kind: args.kind                   ,
      ...(args.kind==='visual'?{reviewer:(args.reviewer??'author')                       , reviewHash:report.reviewHash}:{}),
      build: report.build,
      planHash: report.planHash ,
      status: args.status                     ,
      note,
      observedAt: new Date().toISOString(),
    };
    const path = join(getDesignDir(root), '.eval', runId, 'reviews.json');
    const rows            = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
    atomicWriteJson(path, [...rows, receipt]);
    return currentProof(root, runId);
  });
}
