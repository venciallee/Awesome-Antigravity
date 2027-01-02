import { findChromiumBinary, RawCdpClient } from '../export/cdp.ts';
import { renderStem } from '../storage/render-files.ts';
import { readManifest } from '../storage/workspace.ts';
import { STAY_ON_PAGE_SCRIPT } from './action-probes.ts';
import { addPolicy, buildPage, NO_BROWSER_ERROR, writeRenderFile } from './board-render.ts';
import { captureJpeg, MAX_LONG_EDGE_PX, shareOfBudget } from './image-budget.ts';
import { mountImages } from './preview-assets.ts';

export interface LookStep {
  /** Exactly one of click and drag. Both name an element by its data-ue-id. */
  click?: string;
  drag?: { ueId: string; dx: number; dy: number };
  /** Milliseconds between the input and its frame. 400 by default, at most 5000. */
  waitMs?: number;
}
export interface LookRequest {
  /** Seconds after the board appeared. [0, 1, 2, 4] by default. */
  at?: number[];
  /** Done in order on the same page, after the last time in `at`. One frame after each. */
  steps?: LookStep[];
}
export interface LookFrame {
  /** '0 s', '1 s', '2.5 s', 'click save', 'drag dial' */
  label: string;
  /** Share of the board's pixels that differ from the frame before, 0 to 1, rounded to 4 decimals. null for the first frame. */
  changed: number | null;
}
export interface BoardLook {
  /** Relative to the workspace, always with forward slashes. */
  path: string;
  jpeg: Buffer;
  frames: LookFrame[];
  /** True when no frame in `at` differs from the one before it. False when `at` has only one time. */
  still: boolean;
}

const DEFAULT_AT = [0, 1, 2, 4];
const DEFAULT_WAIT_MS = 400, MAX_WAIT_MS = 5_000, MAX_AT_S = 10, MAX_COUNT = 6;
const MAX_ID_CHARS = 256, MAX_DRAG_PX = 4_000, DRAG_MOVES = 10, DRAG_MS = 200;
const EXTRA_TIMEOUT_MS = 20_000, STRIP_GAP = 12, STRIP_LABEL_H = 22, DIFF_THRESHOLD = 8, DIFF_BAND_H = 512;
const REQUEST_KEYS = new Set(['at', 'steps']), STEP_KEYS = new Set(['click', 'drag', 'waitMs']), DRAG_KEYS = new Set(['ueId', 'dx', 'dy']);

type CheckedStep = LookStep & { waitMs: number };
type CheckedRequest = { at: number[]; steps: CheckedStep[] };
type CapturedFrame = { label: string; png: Buffer; before?: Buffer; fromAt: boolean };

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const zero = (n: number) => (n === 0 ? 0 : n);
const pngUrl = (buf: Buffer) => `data:image/png;base64,${buf.toString('base64')}`;

function checkKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, where: string): void {
  for (const key of Object.keys(obj))
    if (!allowed.has(key)) throw new Error(`Unknown key "${key}" in ${where}; allowed: ${[...allowed].join(', ')}`);
}

function checkId(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > MAX_ID_CHARS)
    throw new Error(`${where} must be a non-empty string of at most ${MAX_ID_CHARS} characters`);
  return value;
}

function checkDragAxis(value: unknown, where: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < -MAX_DRAG_PX || value > MAX_DRAG_PX)
    throw new Error(`${where} must be a finite number between -${MAX_DRAG_PX} and ${MAX_DRAG_PX}`);
  return zero(value);
}

function checkStep(raw: unknown, index: number): CheckedStep {
  const where = `steps[${index}]`;
  if (!isRecord(raw)) throw new Error(`${where} must be an object`);
  checkKeys(raw, STEP_KEYS, where);
  const waitMs = raw['waitMs'] === undefined ? DEFAULT_WAIT_MS : raw['waitMs'];
  if (typeof waitMs !== 'number' || !Number.isInteger(waitMs) || waitMs < 0 || waitMs > MAX_WAIT_MS)
    throw new Error(`${where}.waitMs must be an integer from 0 to ${MAX_WAIT_MS}`);
  const hasClick = raw['click'] !== undefined, hasDrag = raw['drag'] !== undefined;
  if (hasClick === hasDrag) throw new Error(`${where} must specify exactly one of click and drag`);
  if (hasClick) return { click: checkId(raw['click'], `${where}.click`), waitMs: zero(waitMs) };
  const drag = raw['drag'];
  if (!isRecord(drag)) throw new Error(`${where}.drag must be an object`);
  checkKeys(drag, DRAG_KEYS, `${where}.drag`);
  const dx = checkDragAxis(drag['dx'], `${where}.drag.dx`), dy = checkDragAxis(drag['dy'], `${where}.drag.dy`);
  if (dx === 0 && dy === 0) throw new Error(`${where}.drag.dx and dy must not both be 0`);
  return { drag: { ueId: checkId(drag['ueId'], `${where}.drag.ueId`), dx, dy }, waitMs: zero(waitMs) };
}

/** Throws an Error with a message that says what to correct. Returns the request with its defaults filled in. */
export function checkLookRequest(request: LookRequest): CheckedRequest {
  if (!isRecord(request)) throw new Error('Look request must be an object');
  checkKeys(request, REQUEST_KEYS, 'request');
  const rawAt = request['at'] === undefined ? DEFAULT_AT : request['at'];
  if (!Array.isArray(rawAt) || rawAt.length < 1 || rawAt.length > MAX_COUNT)
    throw new Error(`at must be an array of 1 to ${MAX_COUNT} numbers`);
  const at: number[] = [];
  for (let i = 0; i < rawAt.length; i++) {
    const t = rawAt[i];
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || t > MAX_AT_S)
      throw new Error(`at[${i}] must be a finite number from 0 to ${MAX_AT_S}`);
    if (i > 0 && t <= at[i - 1]!) throw new Error('at must be strictly increasing');
    at.push(zero(t));
  }
  const rawSteps = request['steps'] === undefined ? [] : request['steps'];
  if (!Array.isArray(rawSteps) || rawSteps.length > MAX_COUNT)
    throw new Error(`steps must be an array of at most ${MAX_COUNT} items`);
  return { at, steps: rawSteps.map(checkStep) };
}

/** How to lay out `count` frames so that they are as large as possible in a square of MAX_LONG_EDGE_PX. */
export function frameGrid(
  count: number, board: { w: number; h: number },
): { columns: number; rows: number; scale: number } {
  const n = Math.max(1, Math.floor(count));
  let best = { columns: 1, rows: n, scale: 0, raw: -1 };
  for (let columns = 1; columns <= n; columns++) {
    const rows = Math.ceil(n / columns);
    const availW = MAX_LONG_EDGE_PX - STRIP_GAP * (columns + 1);
    const availH = MAX_LONG_EDGE_PX - STRIP_GAP * (rows + 1) - STRIP_LABEL_H * rows;
    const raw = Math.min(availW / (columns * board.w), availH / (rows * board.h));
    if (raw > best.raw) best = { columns, rows, scale: Math.min(1, raw), raw };
  }
  return { columns: best.columns, rows: best.rows, scale: best.scale };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return signal.aborted ? Promise.reject(signal.reason) : Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function capturePng(client: RawCdpClient, board: { w: number; h: number }): Promise<Buffer> {
  const scrolled = await client.evaluate<boolean>('window.scrollX !== 0 || window.scrollY !== 0');
  return scrolled
    ? client.screenshot({ format: 'png' })
    : client.screenshot({ format: 'png', clip: { x: 0, y: 0, width: board.w, height: board.h, scale: 1 } });
}

async function locateTarget(client: RawCdpClient, id: string, label: string): Promise<{ x: number; y: number }> {
  const res = await client.evaluate<{ x?: number; y?: number; reason?: string }>(`(() => {
    const matches = document.querySelectorAll('[data-ue-id="' + CSS.escape(${JSON.stringify(id)}) + '"]');
    if (matches.length !== 1) return { reason: matches.length ? 'ambiguous (' + matches.length + ' matches)' : 'missing' };
    const el = matches[0];
    if (el.closest(':disabled,[disabled],[inert],[aria-disabled="true"]')) return { reason: 'disabled' };
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || !el.getClientRects().length) return { reason: 'hidden' };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return { reason: 'hidden' };
    const x = r.left + r.width / 2, y = r.top + r.height / 2, hit = document.elementFromPoint(x, y);
    return hit && el.contains(hit) ? { x, y } : { reason: 'covered' };
  })()`);
  if (!res || res.reason || res.x === undefined || res.y === undefined)
    throw new Error(`step "${label}" (data-ue-id="${id}"): element is ${res?.reason ?? 'missing'}`);
  return { x: res.x, y: res.y };
}

async function performStep(
  client: RawCdpClient, step: CheckedStep, board: { w: number; h: number }, signal: AbortSignal,
): Promise<CapturedFrame> {
  const id = step.click ?? step.drag!.ueId, label = step.click ? `click ${step.click}` : `drag ${step.drag!.ueId}`;
  const { x, y } = await locateTarget(client, id, label);
  signal.throwIfAborted();
  const before = await capturePng(client, board);
  signal.throwIfAborted();
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  let endX = x, endY = y;
  if (step.drag) {
    const { dx, dy } = step.drag, started = performance.now();
    for (let i = 1; i <= DRAG_MOVES; i++) {
      await sleep(started + (DRAG_MS * i) / DRAG_MOVES - performance.now(), signal);
      endX = x + (dx * i) / DRAG_MOVES; endY = y + (dy * i) / DRAG_MOVES;
      await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: endX, y: endY, button: 'left', buttons: 1 });
    }
  }
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: endX, y: endY, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(step.waitMs, signal);
  signal.throwIfAborted();
  return { label, png: await capturePng(client, board), before, fromAt: false };
}

function buildStripPage(columns: number, frameW: number, frameH: number, stripW: number, stripH: number): string {
  return `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:;">` +
    `<style>*{box-sizing:border-box}html,body{margin:0;padding:0;width:${stripW}px;height:${stripH}px;overflow:hidden;background:#242424;color:#ebebeb;font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}` +
    `body{display:grid;grid-template-columns:repeat(${columns},${frameW}px);grid-auto-rows:${frameH + STRIP_LABEL_H}px;gap:${STRIP_GAP}px;padding:${STRIP_GAP}px}` +
    `.cell{display:flex;flex-direction:column;width:${frameW}px;height:${frameH + STRIP_LABEL_H}px}` +
    `.label{height:${STRIP_LABEL_H}px;line-height:${STRIP_LABEL_H - 4}px;font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}` +
    `canvas{display:block;width:${frameW}px;height:${frameH}px}</style></head><body><script>(()=>{` +
    `const cA=document.createElement('canvas'),cB=document.createElement('canvas');` +
    `const xA=cA.getContext('2d',{willReadFrequently:true}),xB=cB.getContext('2d',{willReadFrequently:true});let prev=null;` +
    `const load=async u=>{const i=new Image();i.src=u;await i.decode();return i;};` +
    `const place=(l,img)=>{const c=document.createElement('div');c.className='cell';const t=document.createElement('div');t.className='label';t.textContent=l;` +
    `const cv=document.createElement('canvas');cv.width=${frameW};cv.height=${frameH};const cx=cv.getContext('2d');cx.imageSmoothingEnabled=true;cx.imageSmoothingQuality='high';cx.drawImage(img,0,0,${frameW},${frameH});c.append(t,cv);document.body.append(c);};` +
    // Banded reads keep pixel buffers small even on tall boards such as 1440 x 5000.
    `const diff=(a,b)=>{const w=a.naturalWidth,h=a.naturalHeight;if(!w||!h)return 0;const bh=Math.min(h,${DIFF_BAND_H});` +
    `if(cA.width!==w||cA.height!==bh){cA.width=cB.width=w;cA.height=cB.height=bh;}let n=0;` +
    `for(let y=0;y<h;y+=bh){const r=Math.min(bh,h-y);xA.clearRect(0,0,w,r);xA.drawImage(a,0,y,w,r,0,0,w,r);xB.clearRect(0,0,w,r);xB.drawImage(b,0,y,w,r,0,0,w,r);` +
    `const dA=xA.getImageData(0,0,w,r).data,dB=xB.getImageData(0,0,w,r).data;` +
    `for(let i=0;i<dA.length;i+=4){if(Math.abs(dA[i]-dB[i])>${DIFF_THRESHOLD}||Math.abs(dA[i+1]-dB[i+1])>${DIFF_THRESHOLD}||Math.abs(dA[i+2]-dB[i+2])>${DIFF_THRESHOLD})n++;}}` +
    `return Math.round((n/(w*h))*10000)/10000;};` +
    `window.__look={async addAt(l,u,same){const img=await load(u);place(l,img);const c=!prev?null:(same?0:diff(prev,img));if(prev)prev.src='';prev=img;return c;},` +
    `async addStep(l,bu,au,same){if(prev){prev.src='';prev=null;}const a=await load(au);place(l,a);if(same){a.src='';return 0;}const b=await load(bu);const c=diff(b,a);b.src='';a.src='';return c;},` +
    `finish(){if(prev){prev.src='';prev=null;}cA.width=cA.height=cB.width=cB.height=0;}};})();</script></body></html>`;
}

async function composeStrip(
  client: RawCdpClient, board: { w: number; h: number }, captured: CapturedFrame[], signal: AbortSignal,
): Promise<Omit<BoardLook, 'path'>> {
  const grid = frameGrid(captured.length, board);
  const frameW = Math.max(1, Math.floor(board.w * grid.scale)), frameH = Math.max(1, Math.floor(board.h * grid.scale));
  const stripW = grid.columns * frameW + STRIP_GAP * (grid.columns + 1);
  const stripH = grid.rows * (frameH + STRIP_LABEL_H) + STRIP_GAP * (grid.rows + 1);
  await client.navigate('about:blank');
  await client.setViewport(stripW, stripH, 2, false);
  await client.setContent(buildStripPage(grid.columns, frameW, frameH, stripW, stripH));
  const frames: LookFrame[] = [];
  let prevAt: Buffer | null = null, atCount = 0;
  for (const item of captured) {
    signal.throwIfAborted();
    const after = pngUrl(item.png), same = (item.fromAt ? prevAt : item.before)?.equals(item.png) ?? false;
    const call = item.fromAt
      ? `addAt(${JSON.stringify(item.label)},${JSON.stringify(after)},${same})`
      : `addStep(${JSON.stringify(item.label)},${JSON.stringify(same ? null : pngUrl(item.before!))},${JSON.stringify(after)},${same})`;
    frames.push({ label: item.label, changed: await client.evaluate<number | null>(`window.__look.${call}`) });
    if (item.fromAt) { prevAt = item.png; atCount++; }
  }
  await client.evaluate('window.__look.finish()');
  await client.waitReady();
  const jpeg = await captureJpeg(client, { w: stripW, h: stripH }, shareOfBudget(1), 2);
  return { jpeg, frames, still: atCount > 1 && frames.slice(1, atCount).every(f => f.changed === 0) };
}

async function captureAndCompose(
  client: RawCdpClient, built: ReturnType<typeof buildPage>, checked: CheckedRequest, signal: AbortSignal,
): Promise<Omit<BoardLook, 'path'>> {
  signal.throwIfAborted();
  await client.launch();
  const { board, page, images } = built;
  await client.setViewport(board.w, board.h, 1, ['ios', 'android', 'miniprogram'].includes(board.platform));
  const mounted = await mountImages(client, images, { offline: true });
  const captured: CapturedFrame[] = [];
  await client.setContent(addPolicy(page, (images.size ? mounted.base : '') + STAY_ON_PAGE_SCRIPT));
  const started = performance.now();
  for (const sec of checked.at) {
    await sleep(started + sec * 1000 - performance.now(), signal);
    signal.throwIfAborted();
    captured.push({ label: `${sec} s`, png: await capturePng(client, board), fromAt: true });
  }
  for (const step of checked.steps) captured.push(await performStep(client, step, board, signal));
  await mounted.dispose();
  return composeStrip(client, board, captured, signal);
}

export async function lookAtBoard(
  workspaceRoot: string, boardId: string, request: LookRequest, opts: { pluginRoot: string },
): Promise<BoardLook> {
  const checked = checkLookRequest(request);
  const board = readManifest(workspaceRoot).boards[boardId];
  if (!board) throw new Error(`board "${boardId}" not found`);
  if (board.renderMode === 'webgl-3d' || board.file.endsWith('.scene.json'))
    throw new Error(`board "${boardId}" is not an HTML board; only HTML boards can be looked at`);
  const chromePath = findChromiumBinary();
  if (!chromePath) throw new Error(NO_BROWSER_ERROR);
  const built = buildPage(workspaceRoot, boardId, opts.pluginRoot);
  const timeoutMs = Math.round(checked.at.at(-1)! * 1000) +
    checked.steps.reduce((sum, step) => sum + step.waitMs, 0) + EXTRA_TIMEOUT_MS;
  const abort = new AbortController();
  // Give CDP commands extra headroom so the overall timer always owns the timeout message.
  const client = new RawCdpClient({ chromePath, width: board.w, height: board.h, timeoutMs: timeoutMs + 5_000, offline: true });
  let closing: Promise<void> | undefined, timedOut: Error | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    // RawCdpClient.send() auto-launches when sessionId is null; never let teardown respawn a browser.
    client.launch = () => Promise.reject(timedOut ?? new Error('browser closed'));
    return (closing ??= client.close());
  };
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = new Error(`timed out after ${timeoutMs} ms`);
      abort.abort(timedOut);
      void close().finally(() => reject(timedOut!));
    }, timeoutMs);
  });
  const work = captureAndCompose(client, built, checked, abort.signal).catch(async err => { await close(); throw timedOut ?? err; });
  let look: Omit<BoardLook, 'path'>;
  try {
    look = await Promise.race([work, expiry]);
    abort.signal.throwIfAborted();
  } finally {
    clearTimeout(timer);
    await close();
  }
  return { ...look, path: writeRenderFile(workspaceRoot, `${renderStem(boardId)}.look.jpg`, look.jpeg) };
}
