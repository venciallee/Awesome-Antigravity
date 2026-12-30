import { localElement } from '../shared/lookup.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
                                                     
                                                      

                                   
                  
                
                                                                                      
                           
                 
                 
                 
                                                 
                    
     
 

                                    
                  
                
                           
                  
                      
                 
 

export function validateChecks(checks                    , boards             )       {
  const valid = (s         ) => typeof s === 'string' && s.trim().length > 0;
  if (!Array.isArray(checks) || checks.length > 32) throw new Error('Expected at most 32 interactionChecks');
  for (const step of checks) {
    if (!boards.has(step?.boardId)) throw new Error('interactionChecks must target a selected HTML board');
    if (
      !valid(step.click) ||
      (step.singleUseIntent !== undefined &&
        (typeof step.singleUseIntent !== 'string' ||
          !/^[a-zA-Z0-9_-][a-zA-Z0-9._:-]{0,95}$/.test(step.singleUseIntent))) ||
      !Array.isArray(step.expect) ||
      !step.expect.length ||
      step.expect.length > 8 ||
      step.expect.some(
        (e) =>
          !valid(e?.ueId) ||
          !valid(e?.text) ||
          (e.change !== undefined && !['appears', 'updates', 'unchanged'].includes(e.change)) ||
          (e.exact !== undefined && typeof e.exact !== 'boolean'),
      )
    ) {
      throw new Error('Each click needs 1–8 expected visible text values with ueId and text');
    }
  }
}

// CSS can override the native hidden attribute on a parent after a dialog opens.
// Check physical hit testing, including overlay coverage. Do not infer intent from words.
export function exposedHiddenAction() {
  const root = document.getElementById('ag-preview-root') ?? document.body;
  if (!root.querySelector('[hidden]')) return null;
  for (const el of root.querySelectorAll             (
    'button,a[href],input,select,textarea,[role=button],[data-action]',
  )) {
    if (
      !el.closest('[hidden]:not([hidden="until-found" i])') ||
      el.closest('[inert],:disabled,[aria-disabled=true]') ||
      !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      continue;
    const r = el.getBoundingClientRect();
    const left = Math.max(0, r.left),
      right = Math.min(innerWidth, r.right);
    const top = Math.max(0, r.top),
      bottom = Math.min(innerHeight, r.bottom);
    if (
      right <= left ||
      bottom <= top ||
      !el.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
    )
      continue;
    return (el.dataset.ueId || el.localName).slice(0, 120);
  }
  return null;
}

// Runs inside a disposable preview. Resolve by stable ID again after renders replace nodes.
function inspectActions(lookup                     ) {
  const root = document.getElementById('ag-preview-root') ;
  const visible = (el         ) =>
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getClientRects().length > 0;
  const enabled = (el         ) => !el.closest(':disabled,[inert],[aria-disabled=true]');
  const find = (id        ) => lookup(root, id);
  const toggle = (el         ) =>
    ['aria-checked', 'aria-selected', 'aria-pressed', 'aria-expanded'].find((attr) =>
      /^(true|false)$/.test(el.getAttribute(attr) ?? ''),
    );
  const exclusive = (el         ) => el.matches('[role=radio],[role=tab],[role=option]');
  const buttons = Array.from(
    root.querySelectorAll             ('[data-action],button,[role=button],[role=radio],[role=tab]'),
  ).filter(
    (el) =>
      visible(el) &&
      enabled(el) &&
      !el.matches('input,textarea,select,a[href]') &&
      !el.parentElement?.closest('[data-action],button,[role=button]') &&
      !(exclusive(el) && el.getAttribute(toggle(el) ?? 'aria-selected') === 'true'),
  );
  const state = () =>
    JSON.stringify([
      root.innerText,
      Array.from(
        root.querySelectorAll(
          '[aria-checked],[aria-selected],[aria-pressed],[aria-expanded],[data-state],[disabled],dialog,details',
        ),
        (el) => [
          el.getAttribute('data-ue-id'),
          el.getAttribute(toggle(el) ?? 'data-state'),
          el.hasAttribute('disabled'),
          el.hasAttribute('open'),
        ],
      ),
    ]);
  const normalize = (s        ) => s.replace(/\s+/g, ' ').trim();
  const matchingIntent = (intent        ) =>
    Array.from(root.querySelectorAll             ('[data-intent]')).filter(
      (el) => el.dataset.intent === intent && visible(el) && enabled(el),
    );
  return {
    matchingIntent,
    ids: buttons.map((el) => el.dataset.ueId ?? ''),
    locate(id        , expected                            ) {
      const el = find(id);
      if (!el || !visible(el) || !enabled(el)) return null;
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2,
        y = r.top + r.height / 2;
      if (!el.contains(document.elementFromPoint(x, y))) return null;
      const attr = toggle(el);
      const before = state();
      const wanted =
        attr && !(exclusive(el) && el.getAttribute(attr) === 'true')
          ? String(el.getAttribute(attr) !== 'true')
          : null;
      const group = el.closest('[role=radiogroup],[role=tablist]');
      const siblings =
        group && exclusive(el)
          ? Array.from(group.querySelectorAll('[role=radio],[role=tab]'))
              .filter((node) => node !== el)
              .map((node) => node.getAttribute('data-ue-id'))
          : [];
      // Capture only requested target states after bringing the trigger into view.
      const initial = expected.map((c) => {
        if (!c.change) return null;
        const node = find(c.ueId);
        if (!node || !visible(node)) return null;
        const b = node.getBoundingClientRect();
        if (
          b.width <= 0 ||
          b.height <= 0 ||
          b.right <= 0 ||
          b.bottom <= 0 ||
          b.top >= innerHeight ||
          b.left >= innerWidth
        )
          return null;
        return normalize(node.innerText ?? node.textContent ?? '');
      });
      return { x, y, attr, wanted, before, siblings, initial };
    },
    state,
    find,
    visible,
    normalize,
  };
}

// Reuse the same network and navigation restrictions for clicks and frame replays.
export function isolatePreview(html        )         {
  return html.replace(
    '<head>',
    `<head>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'">
    <script>
      window.open = () => null;
      document.addEventListener('click', e => { if (e.target.closest('a[href]')) e.preventDefault(); }, true);
      document.addEventListener('submit', e => e.preventDefault(), true);
    </script>`,
  );
}

// Automatic clicks reset the preview. Declared steps share state.
export async function auditActions(
  client              ,
  boardId        ,
  html        ,
  checks                    ,
  flowIds             ,
  errors          ,
  findings               ,
  results                     ,
  outputDir        ,
  priorAutomatic                      = new Set(),
)                {
  const inspect = '(' + inspectActions.toString() + ')(' + localElement.toString() + ')';
  const isolated = isolatePreview(html);
  const reset = async () => {
    await client.navigate('about:blank');
    errors.length = 0;
    await client.setContent(isolated);
  };
  const record = (click        , mode                           , code        , detail        ) => {
    results.push({ boardId, click, mode, passed: !code, detail });
    if (code)
      findings.push({
        boardId,
        ueId: click,
        id: code,
        severity: 'P0',
        layer: 3,
        category: 'interaction',
        message: detail,
        fixHint:
          'Check the live preview. onAction passes (event, target). Read target.dataset and update the visible result.',
      });
  };
  await reset();
  if (errors.length) {
    record('', 'auto', 'ACTION-ERROR', errors.splice(0).join(' ').slice(0, 320));
    return;
  }
  const { ids, declared } = await client.evaluate                                       (`(()=>{
    const {ids,find}=${inspect};
    return {ids,declared:${JSON.stringify(checks.map((s) => s.click))}.map(id=>find(id)?.dataset.ueId??id)};
  })()`);
  // Previously, a short component target also ran under its full automatic
  // ID. Repeat that independent observation for legacy comparisons.
  const automatic = ids.filter(
    (id) => !flowIds.has(id) && (!declared.includes(id) || priorAutomatic.has(id)),
  );
  if (automatic.length > 32)
    record(
      '',
      'auto',
      'ACTION-UNVERIFIED',
      'More than 32 automatic actions. Split this board for complete verification.',
    );
  const independent = automatic.slice(0, 32).map((click) => ({ click, expect: [] }));
  const steps = [...independent, ...checks];
  for (let i = 0; i < steps.length; i++) {
    const { click, expect } = steps[i] ;
    const intent = checks[i - independent.length]?.singleUseIntent;
    const mode = expect.length ? 'journey' : 'auto';
    if (i && (mode === 'auto' || i === independent.length)) await reset();
    const target = await client.evaluate  
                
                
                    
                            
                     
                         
                                 
             (inspect + '.locate(' + JSON.stringify(click) + ',' + JSON.stringify(expect) + ')');
    if (!target) {
      record(
        click,
        mode,
        'ACTION-BLOCKED',
        'Click target is missing, ambiguous, disabled, hidden or covered.',
      );
      continue;
    }
    if (
      intent &&
      !(await client.evaluate         (`(() => {
      const {matchingIntent,find}=${inspect};
      const matches=matchingIntent(${JSON.stringify(intent)});
      return matches.length===1 && matches[0]===find(${JSON.stringify(click)});
    })()`))
    ) {
      record(
        click,
        mode,
        'ACTION-INTENT',
        'Expected exactly one available trigger for ' + intent + ' on this screen.',
      );
      continue;
    }
    const { x, y } = target;
    for (const type of ['mousePressed', 'mouseReleased']) {
      await client.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    }
    const outcome = await client.evaluate                                  (`(async () => {
      const {find,visible,state,normalize,matchingIntent} = ${inspect};
      const singleUse = ${JSON.stringify(intent ?? null)};
      const {attr,wanted,before,siblings,initial} = ${JSON.stringify(target)};
      const checks = ${JSON.stringify(expect)};
      const started = performance.now();
      const deadline = started + 1400;
      let result;
      do {
        await new Promise(resolve => setTimeout(resolve, 45));
        const el = find(${JSON.stringify(click)});
        if (wanted && (el?.getAttribute(attr)!==wanted ||
            siblings.some(id=>id && find(id)?.getAttribute(attr)==='true'))) {
          result = {code:'ACTION-STATE',detail:'Expected '+attr+'='+wanted+' and exclusive selection where applicable.'};
          continue;
        }
        const missing = checks.find((c,i) => {
          const node = find(c.ueId);
          if(!node || !visible(node))return true;
          const rect=node.getBoundingClientRect();
          if(rect.bottom<=0||rect.right<=0||rect.top>=innerHeight||rect.left>=innerWidth)return true;
          const cx=(Math.max(0,rect.left)+Math.min(innerWidth,rect.right))/2;
          const cy=(Math.max(0,rect.top)+Math.min(innerHeight,rect.bottom))/2;
          const front=document.elementFromPoint(cx,cy);
          if(!front||(!node.contains(front)&&!front.contains(node)))return true;
          const actual=normalize(node.innerText ?? node.textContent ?? ''), wantedText=normalize(c.text);
          if(c.exact ? actual!==wantedText : !actual.includes(wantedText))return true;
          if(c.change==='appears')return initial[i]!==null;
          if(c.change==='updates')return initial[i]===null||initial[i]===actual;
          if(c.change==='unchanged')return initial[i]===null||initial[i]!==actual;
          return false;
        });
        if (missing) {
          result = {code:'ACTION-EXPECT',detail:'Expected visible text on '+missing.ueId+' was not found.'+(missing.change?' Check the '+missing.change+' transition on this target.':'')};
          continue;
        }
        if (singleUse && matchingIntent(singleUse).length) {
          result = {code:'ACTION-INTENT',detail:'A completed decision remains available: '+singleUse};
          continue;
        }
        if (!wanted && state()===before) {
          result = {code:'ACTION-NO-CHANGE',detail:'No visible text or control state changed after click.'};
          continue;
        }
        if (performance.now() - started < (singleUse ? 700 : 120)) continue;
        if(checks.length && performance.now()-started < 900 && checks.some(c=>{
          const node=find(c.ueId);
          for(let cur=node;cur&&cur!==document.body;cur=cur.parentElement){
            if(cur.getAnimations().some(a=>a.playState==='running' && a.effect?.getComputedTiming().endTime < 900))return true;
          }
          return false;
        }))continue;
        const exposed=(${exposedHiddenAction.toString()})();
        if(exposed){
          result={code:'ACTION-HIDDEN',detail:'A control marked hidden is still clickable: '+exposed+'. Check CSS on the element and its ancestors.'};
          continue;
        }
        return {code:'',detail:checks.length ? 'Visible results verified: '+checks.map(c=>c.ueId).join(', ') : (wanted ? attr+'='+wanted : 'UI changed')};
      } while (performance.now() < deadline);
      return result ?? {code:'ACTION-UNVERIFIED',detail:'Click timed out before observation.'};
    })()`);
    if (errors.length) record(click, mode, 'ACTION-ERROR', errors.splice(0).join(' ').slice(0, 320));
    else record(click, mode, outcome.code, outcome.detail);
    if (mode === 'journey' || outcome.code === 'ACTION-HIDDEN') {
      const path = 'steps/step-' + results.length + '.png';
      mkdirSync(join(outputDir, 'steps'), { recursive: true });
      writeFileSync(join(outputDir, path), await client.screenshot({ format: 'png' }));
      results[results.length - 1] .screenshot = path;
    }
  }
}
