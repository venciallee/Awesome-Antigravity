import { checkLiveRoles, type ControlEmphasis } from './role-states.ts';
import { rowChanges, sampleRows } from './row-changes.ts';
import { frameFindings } from './frame-facts.ts';
import { measureCrop, validateScene, type SceneCheck } from './game-cg.ts';
import { searchControls, validateRoute, type RouteCheck } from './route.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RawCdpClient } from '../export/cdp.ts';
import type { EvalFinding } from './static-probes.ts';

export interface PlaybackCheck {
  scene?: SceneCheck;
  boardId: string;
  keyDown?: string;
  keyUp?: string;
  click?: string;
  advanceMs?: number;
  route?: RouteCheck;
  expect?: { ueId: string; text: string };
  changed?: string;
  region?: {x:number; y:number; width:number; height:number};
}

export interface PlaybackResult {
  scene?: Awaited<ReturnType<typeof measureCrop>>;
  boardId: string;
  timeMs: number;
  observedRoles?: string[];
  controls?: ControlEmphasis[];
  passed: boolean;
  screenshot: string;
  regionImages?:{before:string;after:string};
  detail: string;
  route?: { path: string[] | null; attempts: number };
}

// Accept a literal unmodified shortcut as well as a physical key code.
// Keep the saved input intact so older plans still hash and replay exactly.
export function playbackCode(value: unknown): string {
  if (typeof value === 'string') {
    if (/^[a-z]$/.test(value)) return 'Key' + value.toUpperCase();
    if (/^[0-9]$/.test(value)) return 'Digit' + value;
    if (/^(Key[A-Z]|Digit[0-9]|Space|Enter|Arrow(Left|Right|Up|Down))$/.test(value)) return value;
  }
  throw Error(
    'Use one lowercase letter or digit, KeyA–KeyZ, Digit0–Digit9, Space, Enter or an arrow key such as ArrowUp.',
  );
}

export function validatePlayback(checks: PlaybackCheck[], boards: Set<string>): void {
  const valid = (v: unknown) => typeof v === 'string' && v.length <= 256 && v.trim().length > 0;
  if (!Array.isArray(checks) || checks.length > 64) throw new Error('Expected at most 64 playbackChecks');
  let duration = 0, routeInputs = 0;
  for (const step of checks) {
    if (!boards.has(step?.boardId)) throw new Error('playbackChecks must target a selected HTML board');
    validateScene(step, boards);
    if (step.route !== undefined) {
      if (Object.keys(step).some(key => !['boardId', 'route'].includes(key))) throw new Error('Use a separate step for route');
      routeInputs += validateRoute(step.route);
      if (routeInputs > 1024) throw new Error('Too many route inputs (maximum 1024)');
      continue;
    }
    if (step.advanceMs !== undefined && (!Number.isInteger(step.advanceMs) || step.advanceMs < 0)) {
      throw new Error('advanceMs must be a non-negative integer');
    }
    duration += step.advanceMs ?? 0;
    if(step.region!==undefined){
      const r=step.region;
      if(!step.changed||!r||typeof r!=='object'||![r.x,r.y,r.width,r.height].every(Number.isFinite)||
          r.x<0||r.y<0||r.width<=0||r.height<=0||r.x+r.width>1+1e-9||r.y+r.height>1+1e-9)
        throw Error('A playback region requires changed and a rectangle inside the unit square');
    }
    const keys = [step.keyDown, step.keyUp].filter(k => k !== undefined);
    for (const key of keys) playbackCode(key);
    if (duration > 30000 || keys.length + Number(step.click !== undefined) > 1 ||
        (step.click !== undefined && !valid(step.click)) || (step.changed !== undefined && !valid(step.changed)) ||
        (step.expect !== undefined && (!valid(step.expect?.ueId) || !valid(step.expect?.text))) ||
        (!keys.length && !step.click && !step.changed && !step.expect)) {
      throw new Error('Invalid playbackChecks step: one input at most, changed is one ID, expect is one {ueId,text} object. No wait-only steps. Total <= 30000 ms.');
    }
  }
  for (const id of new Set(checks.map(c => c.boardId))) {
    if (!checks.some(c => c.boardId === id && (c.expect || c.changed || c.route))) {
      throw new Error('Each playback journey needs a visible expectation');
    }
  }
}

// Applied only inside the isolated probe document. Leave Date, timers and
// the actual preview untouched. Advance the rAF queue one frame at a time.
function installFrameClock() {
  let ms = 0, id = 0;
  const frames = new Map<number, FrameRequestCallback>();
  window.requestAnimationFrame = fn => { frames.set(++id, fn); return id; };
  window.cancelAnimationFrame = token => { frames.delete(token); };
  Object.defineProperty(performance, 'now', { value: () => ms });
  Object.assign(window, {
    __agyAdvance(delta: number) {
      const end = ms + delta;
      while (ms < end) {
        ms = Math.min(end, ms + 16);
        for (const [token, fn] of [...frames]) {
          if (frames.delete(token)) fn(ms);
        }
      }
      return ms;
    },
  });
}

function observe(ueId: string) {
  const nodes = Array.from(document.querySelectorAll<HTMLElement>('#ag-preview-root [data-ue-id]'));
  const exact = nodes.filter(el => el.dataset.ueId === ueId);
  const matches = exact.length ? exact : nodes.filter(el => el.dataset.ueId?.endsWith('::' + ueId));
  const el = matches[0];
  if (matches.length !== 1 || !el || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
  const { x, y, width, height } = el.getBoundingClientRect();
  if (!width || !height || !el.contains(document.elementFromPoint(x + width / 2, y + height / 2))) return null;
  return { x, y, width, height, disabled: el.matches(':disabled,[aria-disabled=true]'), text: (el.innerText ?? el.textContent ?? '').trim() };
}

export async function auditPlayback(
  client: RawCdpClient, html: string, steps: PlaybackCheck[], errors: string[],
  findings: EvalFinding[], results: PlaybackResult[], outputDir: string, liveRoles: readonly string[] = [],
): Promise<void> {
  if (!steps.length) return;
  await client.navigate('about:blank');
  errors.length = 0;
  const tree = await client.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
  // setContent waits for native rAF, which is deliberately paused in this page.
  await client.send('Page.setDocumentContent', {
    frameId: tree.frameTree.frame.id,
    html: html.replace('</head>', () => '<script>(' + installFrameClock.toString() + ')()</script></head>'),
  });
  await client.evaluate('Promise.all([document.fonts.ready, ...Array.from(document.images, img => img.decode())]).then(() => true)');
  const locate = async (id: string) => {
    const box = await client.evaluate<ReturnType<typeof observe>>('(' + observe.toString() + ')(' + JSON.stringify(id) + ')');
    if (!box) throw new Error('Missing, ambiguous or covered element: ' + id);
    return box;
  };
  const press = async (id: string) => {
    const box = await locate(id);
    if (box.disabled) return false;
    for (const type of ['mousePressed', 'mouseReleased']) {
      await client.send('Input.dispatchMouseEvent', {
        type, x: box.x + box.width / 2, y: box.y + box.height / 2, button: 'left', clickCount: 1,
      });
    }
    return true;
  };
  const frame = async (id: string, region?:PlaybackCheck['region']) => {
    const { x, y, width, height } = await locate(id);
    if(!region)return client.screenshot({clip:{x,y,width,height}});
    const clip={x:x+width*region.x,y:y+height*region.y,width:width*region.width,height:height*region.height};
    const visible=await client.evaluate<boolean>(`(()=>{
      const b=${JSON.stringify(clip)};
      return b.width>=2 && b.height>=2 && b.x>=0 && b.y>=0 && b.x+b.width<=innerWidth+0.5 && b.y+b.height<=innerHeight+0.5;
    })()`);
    if(!visible)throw Error('Playback crop is too small or outside the current viewport');
    return client.screenshot({clip});
  };
  mkdirSync(join(outputDir, 'playback'), { recursive: true });
  const trackRows = /data-design-role|<article\b|<li\b|listitem/i.test(html);
  let priorRows = trackRows ? await sampleRows(client) : [];
  let timeMs = 0;
  for (const step of steps) {
    const screenshot = 'playback/frame-' + (results.length + 1) + '.png';
    let route: PlaybackResult['route'];
    let scene: PlaybackResult['scene'];
    let regionImages:PlaybackResult['regionImages'];
    let detail = '';
    try {
      const before = step.changed ? await frame(step.changed,step.region) : null;
      if (step.route) {
        route = await searchControls(step.route, press, async id => (await locate(id)).text);
        if (!route.path) detail = 'No winning route in ' + route.attempts + ' bounded candidates';
      }
      if (step.click) await press(step.click);
      const input = step.keyDown ?? step.keyUp;
      if (input !== undefined) {
        const code = playbackCode(input);
        const key = code === 'Space' ? ' ' : code.replace(/^Key|^Digit/, '').toLowerCase();
        // CDP dispatches a key event without inserting its printable
        // character unless text is supplied. Let the browser honor cancelled
        // keydowns. Do not insert into arbitrary focused controls.
        const typing = step.keyDown && key.length === 1 && await client.evaluate<{ empty:boolean } | null>(`(()=>{
          const field=document.activeElement;
          return (field instanceof HTMLTextAreaElement ||
            (field instanceof HTMLInputElement && ['text','search'].includes(field.type))) &&
            !field.readOnly && !field.disabled && !field.closest('[inert],[aria-disabled=true]') ? { empty: field.value.length === 0 } : null;
        })()`);
        await client.send('Input.dispatchKeyEvent', {
          ...(typing ? { text: key } : {}),
          type: step.keyDown ? 'keyDown' : 'keyUp', code, key: code.startsWith('Arrow') || code === 'Enter' ? code : key,
        });
        if (typing && typing.empty && await client.evaluate<boolean>(`(()=>{
          const field=document.activeElement;
          return (field instanceof HTMLTextAreaElement ||
            (field instanceof HTMLInputElement && ['text','search'].includes(field.type))) &&
            field.value===${JSON.stringify(key+key)};
        })()`)) {
          findings.push({boardId:step.boardId,id:'PLAYBACK-DOUBLE-INPUT',layer:3,severity:'P1',
            category:'interaction',message:'One printable key produced two copies in an empty field in '+screenshot+'.',
            fixHint:'Verify typing in the preview. Let the browser insert text. Avoid inserting it a second time in keydown.'});
        }
      }
      timeMs = await client.evaluate<number>('window.__agyAdvance(' + (step.advanceMs ?? 0) + ')');
      if (step.expect && (await locate(step.expect.ueId)).text !== step.expect.text.trim()) {
        detail = 'Wrong visible text at ' + step.expect.ueId;
      }
      if(before && step.changed){
        const after=await frame(step.changed,step.region);
        if(step.region){
          regionImages={before:screenshot.replace('.png','-before.png'),after:screenshot.replace('.png','-after.png')};
          writeFileSync(join(outputDir,regionImages.before),before);
          writeFileSync(join(outputDir,regionImages.after),after);
          if (step.scene) {
            scene = await measureCrop(client, after, step.scene);
            if ('bright' in scene && (scene.bright < (step.scene.minBright ?? 0) ||
                scene.bright > (step.scene.maxBright ?? Infinity)))
              detail = 'Bright pixels outside the specified range: ' + scene.bright;
          }
        }
        if(before.equals(after))detail='No frame change at '+step.changed+(step.region?' in the requested region':'');
      }
    } catch (err) {
      detail = String(err).slice(0, 240);
    }
    if (errors.length) detail = errors.splice(0).join(' ').slice(0, 240);
    const { exposed: observedRoles, controls } = await checkLiveRoles(client, step.boardId, liveRoles, screenshot, findings);
    const mismatch = await frameFindings(client, step.boardId, screenshot);
    findings.push(...mismatch);
    if (trackRows) {
      const rows = detail ? [] : await sampleRows(client);
      if (rows.length && priorRows.length)
        findings.push(...rowChanges(priorRows, rows, step.boardId, screenshot));
      priorRows = rows;
    }
    writeFileSync(join(outputDir, screenshot), await client.screenshot());
    results.push({ boardId: step.boardId, timeMs, screenshot, passed: !detail, detail, ...(scene ? {scene} : {}), ...(!detail && observedRoles.length ? {observedRoles}:{}), ...(!detail && controls.length ? {controls}:{}), ...(regionImages ? {regionImages}:{}), ...(route ? { route } : {}) });
    if (detail) findings.push({
      id: 'PLAYBACK-FAILED', severity: 'P0', boardId: step.boardId, layer: 3, category: 'interaction',
      message: screenshot + ' at ' + timeMs + 'ms: ' + detail,
    });
  }
}
