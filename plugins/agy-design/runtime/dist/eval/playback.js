import { searchControls, validateRoute,                 } from './route.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
                                                     
                                                      

                                
                  
                   
                 
                 
                     
                     
                                          
                   
 

                                 
                  
                 
                  
                     
                 
                                                      
 

export function validatePlayback(checks                 , boards             )       {
  const valid = (v         ) => typeof v === 'string' && v.length <= 256 && v.trim().length > 0;
  if (!Array.isArray(checks) || checks.length > 64) throw new Error('Expected at most 64 playbackChecks');
  let duration = 0, routeInputs = 0;
  for (const step of checks) {
    if (!boards.has(step?.boardId)) throw new Error('playbackChecks must target a selected HTML board');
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
    const keys = [step.keyDown, step.keyUp].filter(k => k !== undefined);
    if (duration > 30000 || keys.length + Number(step.click !== undefined) > 1 ||
        keys.some(k => typeof k !== 'string' || !/^(Key[A-Z]|Digit[0-9]|Space|Enter|Arrow(Left|Right|Up|Down))$/.test(k)) ||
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
  const frames = new Map                              ();
  window.requestAnimationFrame = fn => { frames.set(++id, fn); return id; };
  window.cancelAnimationFrame = token => { frames.delete(token); };
  Object.defineProperty(performance, 'now', { value: () => ms });
  Object.assign(window, {
    __agyAdvance(delta        ) {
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

function observe(ueId        ) {
  const nodes = Array.from(document.querySelectorAll             ('#ag-preview-root [data-ue-id]'));
  const exact = nodes.filter(el => el.dataset.ueId === ueId);
  const matches = exact.length ? exact : nodes.filter(el => el.dataset.ueId?.endsWith('::' + ueId));
  const el = matches[0];
  if (matches.length !== 1 || !el || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
  const { x, y, width, height } = el.getBoundingClientRect();
  if (!width || !height || !el.contains(document.elementFromPoint(x + width / 2, y + height / 2))) return null;
  return { x, y, width, height, disabled: el.matches(':disabled,[aria-disabled=true]'), text: (el.innerText ?? el.textContent ?? '').trim() };
}

export async function auditPlayback(
  client              , html        , steps                 , errors          ,
  findings               , results                  , outputDir        ,
)                {
  if (!steps.length) return;
  await client.navigate('about:blank');
  errors.length = 0;
  const tree = await client.send                                          ('Page.getFrameTree');
  // setContent waits for native rAF, which is deliberately paused in this page.
  await client.send('Page.setDocumentContent', {
    frameId: tree.frameTree.frame.id,
    html: html.replace('</head>', () => '<script>(' + installFrameClock.toString() + ')()</script></head>'),
  });
  await client.evaluate('Promise.all([document.fonts.ready, ...Array.from(document.images, img => img.decode())]).then(() => true)');
  const locate = async (id        ) => {
    const box = await client.evaluate                            ('(' + observe.toString() + ')(' + JSON.stringify(id) + ')');
    if (!box) throw new Error('Missing, ambiguous or covered element: ' + id);
    return box;
  };
  const press = async (id        ) => {
    const box = await locate(id);
    if (box.disabled) return false;
    for (const type of ['mousePressed', 'mouseReleased']) {
      await client.send('Input.dispatchMouseEvent', {
        type, x: box.x + box.width / 2, y: box.y + box.height / 2, button: 'left', clickCount: 1,
      });
    }
    return true;
  };
  const frame = async (id        ) => {
    const { x, y, width, height } = await locate(id);
    return client.screenshot({ clip: { x, y, width, height } });
  };
  mkdirSync(join(outputDir, 'playback'), { recursive: true });
  let timeMs = 0;
  for (const step of steps) {
    const screenshot = 'playback/frame-' + (results.length + 1) + '.png';
    let route                         ;
    let detail = '';
    try {
      const before = step.changed ? await frame(step.changed) : null;
      if (step.route) {
        route = await searchControls(step.route, press, async id => (await locate(id)).text);
        if (!route.path) detail = 'No winning route in ' + route.attempts + ' bounded candidates';
      }
      if (step.click) await press(step.click);
      const code = step.keyDown ?? step.keyUp;
      if (code) {
        const key = code === 'Space' ? ' ' : code.replace(/^Key|^Digit/, '').toLowerCase();
        await client.send('Input.dispatchKeyEvent', {
          type: step.keyDown ? 'keyDown' : 'keyUp', code, key: code.startsWith('Arrow') || code === 'Enter' ? code : key,
        });
      }
      timeMs = await client.evaluate        ('window.__agyAdvance(' + (step.advanceMs ?? 0) + ')');
      if (step.expect && (await locate(step.expect.ueId)).text !== step.expect.text.trim()) {
        detail = 'Wrong visible text at ' + step.expect.ueId;
      }
      if (before && step.changed && before.equals(await frame(step.changed))) detail = 'No frame change at ' + step.changed;
    } catch (err) {
      detail = String(err).slice(0, 240);
    }
    if (errors.length) detail = errors.splice(0).join(' ').slice(0, 240);
    writeFileSync(join(outputDir, screenshot), await client.screenshot());
    results.push({ boardId: step.boardId, timeMs, screenshot, passed: !detail, detail, ...(route ? { route } : {}) });
    if (detail) findings.push({
      id: 'PLAYBACK-FAILED', severity: 'P0', boardId: step.boardId, layer: 3, category: 'interaction',
      message: screenshot + ' at ' + timeMs + 'ms: ' + detail,
    });
  }
}
