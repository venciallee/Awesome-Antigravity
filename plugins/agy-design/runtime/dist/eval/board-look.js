import { findChromiumBinary, RawCdpClient } from '../export/cdp.js';
import { renderStem } from '../storage/render-files.js';
import { readManifest } from '../storage/workspace.js';
import { STAY_ON_PAGE_SCRIPT } from './action-probes.js';
import { addPolicy, buildPage, NO_BROWSER_ERROR, writeRenderFile } from './board-render.js';
import { composeStrip, frameGrid } from './look-strip.js';
                                                                               
import { mountImages } from './preview-assets.js';

export { frameGrid };
                          

                           
                                                                               
                 
                                                  
                                                                                    
                  
 

                              
                                                                   
                
                                                                                           
                     
 

                            
                                                                
               
               
                      
                                                                
                
                                                                                                      
                 
 

const DEFAULT_AT = [0, 1, 2, 4];
const DEFAULT_WAIT_MS = 400;
const MAX_WAIT_MS = 5_000;
const MAX_AT_S = 10;
const MAX_COUNT = 6;
const MAX_ID_CHARS = 256;
const MAX_DRAG_PX = 4_000;
const DRAG_MOVES = 10;
const DRAG_MS = 200;
const HOVER_SETTLE_MS = 250;
const EXTRA_TIMEOUT_MS = 20_000;
const REQUEST_KEYS = new Set(['at', 'steps']);
const STEP_KEYS = new Set(['click', 'drag', 'waitMs']);
const DRAG_KEYS = new Set(['ueId', 'dx', 'dy']);

                                                 
                                                             

const isRecord = (value         )                                   =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const zero = (n        )         => (n === 0 ? 0 : n);

function checkKeys(obj                         , allowed                     , where        )       {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Error(`Unknown key "${key}" in ${where}; allowed: ${[...allowed].join(', ')}`);
    }
  }
}

function checkId(value         , where        )         {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > MAX_ID_CHARS) {
    throw new Error(`${where} must be a non-empty string of at most ${MAX_ID_CHARS} characters`);
  }
  return value;
}

function checkDragAxis(value         , where        )         {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < -MAX_DRAG_PX || value > MAX_DRAG_PX) {
    throw new Error(`${where} must be a finite number between -${MAX_DRAG_PX} and ${MAX_DRAG_PX}`);
  }
  return zero(value);
}

function checkStep(raw         , index        )              {
  const where = `steps[${index}]`;
  if (!isRecord(raw)) throw new Error(`${where} must be an object`);
  checkKeys(raw, STEP_KEYS, where);
  const waitMs = raw['waitMs'] === undefined ? DEFAULT_WAIT_MS : raw['waitMs'];
  if (typeof waitMs !== 'number' || !Number.isInteger(waitMs) || waitMs < 0 || waitMs > MAX_WAIT_MS) {
    throw new Error(`${where}.waitMs must be an integer from 0 to ${MAX_WAIT_MS}`);
  }
  const hasClick = raw['click'] !== undefined;
  const hasDrag = raw['drag'] !== undefined;
  if (hasClick === hasDrag) throw new Error(`${where} must specify exactly one of click and drag`);
  if (hasClick) return { click: checkId(raw['click'], `${where}.click`), waitMs: zero(waitMs) };
  const drag = raw['drag'];
  if (!isRecord(drag)) throw new Error(`${where}.drag must be an object`);
  checkKeys(drag, DRAG_KEYS, `${where}.drag`);
  const dx = checkDragAxis(drag['dx'], `${where}.drag.dx`);
  const dy = checkDragAxis(drag['dy'], `${where}.drag.dy`);
  if (dx === 0 && dy === 0) throw new Error(`${where}.drag.dx and dy must not both be 0`);
  return { drag: { ueId: checkId(drag['ueId'], `${where}.drag.ueId`), dx, dy }, waitMs: zero(waitMs) };
}

/** Throws an Error with a message that says what to correct. Returns the request with its defaults filled in. */
export function checkLookRequest(request             )                 {
  if (!isRecord(request)) throw new Error('Look request must be an object');
  checkKeys(request, REQUEST_KEYS, 'request');
  const rawAt = request['at'] === undefined ? DEFAULT_AT : request['at'];
  if (!Array.isArray(rawAt) || rawAt.length < 1 || rawAt.length > MAX_COUNT) {
    throw new Error(`at must be an array of 1 to ${MAX_COUNT} numbers`);
  }
  const at           = [];
  for (let i = 0; i < rawAt.length; i++) {
    const t = rawAt[i];
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || t > MAX_AT_S) {
      throw new Error(`at[${i}] must be a finite number from 0 to ${MAX_AT_S}`);
    }
    if (i > 0 && t <= at[i - 1] ) throw new Error('at must be strictly increasing');
    at.push(zero(t));
  }
  const rawSteps = request['steps'] === undefined ? [] : request['steps'];
  if (!Array.isArray(rawSteps) || rawSteps.length > MAX_COUNT) {
    throw new Error(`steps must be an array of at most ${MAX_COUNT} items`);
  }
  return { at, steps: rawSteps.map(checkStep) };
}

function sleep(ms        , signal             )                {
  if (ms <= 0) return signal.aborted ? Promise.reject(signal.reason) : Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function capturePng(client              , board                          )                  {
  const scrolled = await client.evaluate         ('window.scrollX !== 0 || window.scrollY !== 0');
  if (scrolled) return client.screenshot({ format: 'png' });
  return client.screenshot({ format: 'png', clip: { x: 0, y: 0, width: board.w, height: board.h, scale: 1 } });
}

function findTarget(id        )                                              {
  const matches = document.querySelectorAll             ('[data-ue-id="' + CSS.escape(id) + '"]');
  if (matches.length !== 1) {
    return { reason: matches.length ? 'ambiguous (' + matches.length + ' matches)' : 'missing' };
  }
  const element = matches[0] ;
  if (element.closest(':disabled,[disabled],[inert],[aria-disabled="true"]')) return { reason: 'disabled' };
  if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || !element.getClientRects().length) {
    return { reason: 'hidden' };
  }
  element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return { reason: 'hidden' };
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const hit = document.elementFromPoint(x, y);
  return hit && element.contains(hit) ? { x, y } : { reason: 'covered' };
}

async function locateTarget(client              , id        , label        )                                    {
  const res = await client.evaluate                               (`(${findTarget.toString()})(${JSON.stringify(id)})`);
  if (!res || res.reason || res.x === undefined || res.y === undefined) {
    throw new Error(`step "${label}" (data-ue-id="${id}"): element is ${res?.reason ?? 'missing'}`);
  }
  return { x: res.x, y: res.y };
}

async function performStep(
  client              ,
  step             ,
  board                          ,
  signal             ,
)                         {
  const id = step.click ?? step.drag .ueId;
  const label = step.click ? `click ${step.click}` : `drag ${step.drag .ueId}`;
  const { x, y } = await locateTarget(client, id, label);
  signal.throwIfAborted();
  // Settle any :hover transition before taking the reference frame so arrival is not counted as the click effect.
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
  await sleep(HOVER_SETTLE_MS, signal);
  signal.throwIfAborted();
  const before = await capturePng(client, board);
  signal.throwIfAborted();
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  let endX = x;
  let endY = y;
  if (step.drag) {
    const { dx, dy } = step.drag;
    const started = performance.now();
    for (let i = 1; i <= DRAG_MOVES; i++) {
      await sleep(started + (DRAG_MS * i) / DRAG_MOVES - performance.now(), signal);
      endX = x + (dx * i) / DRAG_MOVES;
      endY = y + (dy * i) / DRAG_MOVES;
      await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: endX, y: endY, button: 'left', buttons: 1 });
    }
  }
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: endX, y: endY, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(step.waitMs, signal);
  signal.throwIfAborted();
  return { label, png: await capturePng(client, board), before, fromAt: false };
}

async function captureAndCompose(
  client              ,
  built                              ,
  checked                ,
  signal             ,
)                         {
  signal.throwIfAborted();
  await client.launch();
  const { board, page, images } = built;
  await client.setViewport(board.w, board.h, 1, ['ios', 'android', 'miniprogram'].includes(board.platform));
  const mounted = await mountImages(client, images, { offline: true });
  const captured                  = [];
  await client.setContent(addPolicy(page, (images.size ? mounted.base : '') + STAY_ON_PAGE_SCRIPT));
  const started = performance.now();
  for (const sec of checked.at) {
    await sleep(started + sec * 1000 - performance.now(), signal);
    signal.throwIfAborted();
    captured.push({ label: `${sec} s`, png: await capturePng(client, board), fromAt: true });
  }
  for (const step of checked.steps) {
    captured.push(await performStep(client, step, board, signal));
  }
  await mounted.dispose();
  return composeStrip(client, board, captured, signal);
}

export async function lookAtBoard(
  workspaceRoot        ,
  boardId        ,
  request             ,
  opts                        ,
)                     {
  const checked = checkLookRequest(request);
  const board = readManifest(workspaceRoot).boards[boardId];
  if (!board) throw new Error(`board "${boardId}" not found`);
  if (board.renderMode === 'webgl-3d' || board.file.endsWith('.scene.json')) {
    throw new Error(`board "${boardId}" is not an HTML board; only HTML boards can be looked at`);
  }
  const chromePath = findChromiumBinary();
  if (!chromePath) throw new Error(NO_BROWSER_ERROR);
  const built = buildPage(workspaceRoot, boardId, opts.pluginRoot);
  const stepsMs = checked.steps.reduce((sum, step) => sum + HOVER_SETTLE_MS + step.waitMs, 0);
  const timeoutMs = Math.round(checked.at.at(-1)  * 1000) + stepsMs + EXTRA_TIMEOUT_MS;
  const abort = new AbortController();
  // Give CDP commands extra headroom so the overall timer always owns the timeout message.
  const client = new RawCdpClient({ chromePath, width: board.w, height: board.h, timeoutMs: timeoutMs + 5_000, offline: true });
  let closing                           ;
  let timedOut                   ;
  let timer                                           ;
  const close = () => (closing ??= client.close());
  const expiry = new Promise       ((_, reject) => {
    timer = setTimeout(() => {
      timedOut = new Error(`timed out after ${timeoutMs} ms`);
      abort.abort(timedOut);
      void close().finally(() => reject(timedOut ));
    }, timeoutMs);
  });
  const work = captureAndCompose(client, built, checked, abort.signal).catch(async (err) => {
    await close();
    throw timedOut ?? err;
  });
  let look               ;
  try {
    look = await Promise.race([work, expiry]);
    abort.signal.throwIfAborted();
  } finally {
    clearTimeout(timer);
    await close();
  }
  return { ...look, path: writeRenderFile(workspaceRoot, `${renderStem(boardId)}.look.jpg`, look.jpeg) };
}
