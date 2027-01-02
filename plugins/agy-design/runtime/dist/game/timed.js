import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createDesignMcpServer, getDefaultPluginRoot, writeStandaloneBoardPreview } from '../mcp/server.js';
                                                             
                                                         
                                                                 
import { boardFileStem, boardStem } from '../storage/board-files.js';
import { upsertBoard } from '../storage/workspace.js';
import { layerHashes, validateController,                 } from '../storage/source-edit.js';
                                              

                                                           
                              
                      
                      
                      
 
                                                            
                                                     
                                                                                           
                                    
                        
                      
             
                              
            
            
                   
                    
                 
                                                                                               
                  
                                                                                          
                                                                                          
                                                                                          
 

                      
                                             
                                                                    
                       
                       
                     
                                                                                   
                    
                    
                           
                                  
                 
 

// The host owns model selection and cancellation. Only this coordinator can commit its returned draft.
export async function runTimedBoard(opts                   )                      {
  const { id, workspaceRoot, budgetMs, reserveMs } = opts;
  if (![budgetMs, reserveMs].every(n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647) ||
      reserveMs >= budgetMs) throw new Error('Expected a positive verification reserve below the total budget');
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new Error('Invalid board id');
  const start = performance.now();
  const remaining = () => Math.floor(budgetMs - (performance.now() - start));
  const controller = new AbortController();
  const server = createDesignMcpServer({ pluginRoot: opts.pluginRoot, defaultWorkspaceRoot: workspaceRoot,
    createOnly: true, pictures: false, probeSignal: controller.signal });
  const out             = { status: 'unverified', stage: 'open', timedOut: false, elapsedMs: 0, saves: [], reports: [] };
  const timeout = (target = controller) => {
    out.timedOut = true;
    const error = new Error('Budget exhausted during ' + out.stage);
    target.abort(error);
    return error;
  };
  async function within   (reserve        , call                                  )             {
    // The model deadline must not abort the verification time reserved for a saved draft.
    const target = reserve ? new AbortController() : controller;
    const ms = remaining() - reserve;
    if (ms <= 0) throw timeout(target);
    let timer                                           ;
    try {
      const expiry = new Promise       ((_, reject) => {
        timer = setTimeout(() => reject(timeout(target)), ms);
      });
      const value = await Promise.race([expiry, call({ remainingMs: ms, signal: target.signal,
        layerHashes: { ...out.layerHashes } })]);
      target.signal.throwIfAborted();
      if (remaining() < reserve) throw timeout(target);
      return value;
    } finally {
      clearTimeout(timer);
    }
  }
  async function invoke   (name        , args                         ) {
    const msg = await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name, arguments: { ...args, workspaceRoot } } });
    const result = msg?.result                                                                              ;
    if (result?.isError || !result?.structuredContent) throw new Error(result?.content?.[0]?.text ?? 'No tool result');
    return result.structuredContent;
  }
  let checkpoint                                                           ;
  function saved(kind                                 , preview        , hashes        ) {
    const atMs = Math.ceil(performance.now() - start);
    out.saves.push({ atMs, kind, hashes });
    out.previewFile = preview;
    out.layerHashes = hashes;
    out.savedAtMs ??= atMs;
    out.status = 'unverified';
  }

  // Complete snapshots are committed before returning to the provider. No stream fragments.
  function persist(scene       , kind                        ) {
    const { html, css, logicJs } = scene;
    if (![html, css, logicJs].every(v => typeof v === 'string') || !html.trim()) {
      throw new Error('Expected a complete checkpoint');
    }
    validateController(logicJs);
    const { board } = upsertBoard(workspaceRoot, {
      id, platform: opts.platform, w: opts.w, h: opts.h, html, css, logicJs,
      createOnly: !checkpoint, checkpoint,
    });
    const preview = writeStandaloneBoardPreview(workspaceRoot, id, { pluginRoot: opts.pluginRoot ?? getDefaultPluginRoot() });
    const hashes = layerHashes(workspaceRoot, board);
    checkpoint = { uid: board.uid , hashes, scene: { html, css, logicJs } };
    saved(kind, preview.previewFile, hashes);
  }

  async function save(draft            ) {
    out.stage = 'save';
    if (remaining() <= 0) throw timeout();
    const patch = 'sourceEdit' in draft;
    if (patch) {
      if (!draft.sourceEdit || draft.sourceEdit.expectedHash !== out.layerHashes?.[draft.sourceEdit.layer]) {
        throw new Error('Expected a patch against the saved source');
      }
      const result = await invoke                                              (
        'design_upsert_board', { id, sourceEdit: draft.sourceEdit });
      saved('edit', result.previewFile, result.layerHashes);
    } else if (checkpoint) {
      const prev = checkpoint.scene;
      if (draft.html !== prev.html || draft.css !== prev.css || draft.logicJs !== prev.logicJs) {
        persist(draft, 'draft');
      } else {
        const latest = await invoke                                                                                 (
          'design_get_manifest', { boardId: id });
        if (latest.manifest.boards[id]?.uid !== checkpoint.uid ||
            JSON.stringify(latest.layerHashes) !== JSON.stringify(checkpoint.hashes)) throw new Error('Checkpoint changed');
      }
    } else {
      if (![draft.html, draft.css, draft.logicJs].every(v => typeof v === 'string') || !draft.html.trim()) {
        throw new Error('Expected HTML, CSS and controller source');
      }
      validateController(draft.logicJs);
      const result = await invoke                                              ('design_upsert_board',
        { id, platform: opts.platform, w: opts.w, h: opts.h, html: draft.html, css: draft.css, logicJs: draft.logicJs });
      saved('draft', result.previewFile, result.layerHashes);
    }
    out.stage = 'probe';
    const report = await within(0, () => invoke                      ('design_probe', {
      boardIds: [id], layers: [1, 3], playbackChecks: opts.checks?.playbackChecks,
      interactionChecks: opts.checks?.interactionChecks,
    }));
    out.reports.push(report);
    out.status = !report.passed ? 'failed' : report.viewports?.length ? 'passed' : 'unverified';
    return report;
  }

  try {
    await within(0, () => invoke('design_open_canvas', { platform: opts.platform }));
    const before = await invoke                                                                         (
      'design_get_manifest', opts.edit ? { boardId: id } : {});
    if (!opts.edit && Object.hasOwn(before.manifest.boards, id)) throw new Error('Use edit mode for an existing board');
    out.layerHashes = before.layerHashes;
    const existingBoard = before.manifest.boards[id]                                               ;
    const previewStem = existingBoard ? boardStem(existingBoard) : boardFileStem(id);
    const previous = `.design/previews/${previewStem}.html`;
    if (opts.edit && existsSync(join(workspaceRoot, previous))) out.previewFile = previous;
    out.stage = 'generate';
    let draft            ;
    let accepting = true;
    try {
      draft = await within(reserveMs, ctx => opts.generate({ ...ctx, checkpoint(scene) {
        if (opts.edit) throw new Error('Checkpoints are for new boards only');
        if (!accepting || ctx.signal.aborted || remaining() <= reserveMs) return;
        persist(scene, 'checkpoint');
      }}));
    } catch (err) {
      if (!checkpoint) throw err;
      draft = checkpoint.scene;
      out.usedCheckpoint = true;
      out.issue = 'Kept the last complete checkpoint. ' + (err instanceof Error ? err.message : String(err));
    } finally {
      accepting = false;
    }
    if (Boolean(opts.edit) !== ('sourceEdit' in draft)) throw new Error('Edit mode requires a source edit; creation requires a board');
    const report = await save(draft);
    const improve = opts.refine ?? (!report.passed ? opts.repair : undefined);
    if (!out.usedCheckpoint && improve && remaining() > reserveMs) {
      out.stage = 'repair';
      const edit = await within(reserveMs, ctx => improve(ctx, report));
      if (edit) await save({ sourceEdit: edit });
    }
    out.stage = 'done';
  } catch (err) {
    out.issue = err instanceof Error ? err.message : String(err);
  } finally {
    if ((out.timedOut || out.issue) && out.status === 'passed') out.status = 'unverified';
    out.elapsedMs = Math.ceil(performance.now() - start);
  }
  return out;
}
