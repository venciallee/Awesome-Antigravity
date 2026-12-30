import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
                                                     
                                                         
                                            
                                                     
                                                      
import { isolatePreview } from './action-probes.js';
import { localLinks } from '../storage/links.js';

                          
                
                                                                                   
 
                             
               
             
                
                  
                 
                      
 
export function validateJourneys(journeys           , ids             ) {
  const value = (s         ) => typeof s === 'string' && s.trim().length > 0 && s.length <= 256;
  if (
    !Array.isArray(journeys) ||
    journeys.length > 12 ||
    journeys.some(
      (j) =>
        !ids.has(j?.start) ||
        !Array.isArray(j.steps) ||
        !j.steps.length ||
        j.steps.some(
          (s) =>
            !ids.has(s?.to) ||
            !value(s.click) ||
            !Array.isArray(s.expect) ||
            !s.expect.length ||
            s.expect.length > 8 ||
            s.expect.some((x) => !value(x?.ueId) || !value(x?.text)),
        ),
    ) ||
    journeys.reduce((n, j) => n + j.steps.length, 0) > 64
  )
    throw new Error('Journeys require included HTML boards, click IDs and visible results (64 steps total)');
}

export function validateNavigation(items                 , edges            , ids             ) {
  const issues                = [];
  for (const item of items) {
    const boardId = item.board.id;
    for (const l of localLinks(item.html)) {
      const routes = edges.filter((e) => e.sourceBoardId === boardId && e.sourceUeId === l.source);
      if (
        !l.source ||
        !ids.has(l.to) ||
        routes.length !== 1 ||
        !routes[0]?.branches.some((b) => b.targetBoardId === l.to)
      ) {
        issues.push({
          id: 'FLOW-LINK-01',
          severity: 'P1',
          layer: 0,
          boardId,
          ueId: l.source,
          message: 'Navigation target is missing, ambiguous or unregistered: ' + l.to,
          fixHint: 'Use one stable trigger ID and register the destination.',
        });
      }
    }
  }
  return issues;
}

// Runs inside the preview. Only declared roles and comparable facts participate.
export function readRelationships() {
  const visible = (el             ) =>
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getClientRects().length > 0;
  const nodes = Array.from(document.querySelectorAll             ('[data-design-role],[data-fact]')).filter(
    visible,
  );
  const root = document.querySelector('body [data-surface-mode]') || document.body;
  return {
    theme: root.getAttribute('data-surface-mode'),
    truncated: nodes.length > 512,
    items: nodes.slice(0, 512).map((el) => {
      const d = el.dataset,
        style = getComputedStyle(el);
      const context = (key        ) => el.closest('[data-' + key + ']')?.getAttribute('data-' + key) || '';
      const role = d.designRole || '';
      const state = [
        d.variant,
        context('state'),
        el.getAttribute('aria-pressed'),
        el.getAttribute('aria-selected'),
        el.matches(':disabled'),
        context('surface-mode'),
        context('design-region'),
      ];
      return {
        ueId: d.ueId,
        role,
        key: JSON.stringify([role, ...state]),
        appearance: [
          style.color,
          style.backgroundColor,
          style.borderRadius,
          style.fontFamily,
          style.fontSize,
          style.fontWeight,
        ].join('/'),
        fact:
          d.fact && context('entity')
            ? JSON.stringify([
                context('entity'),
                d.fact,
                context('revision'),
                context('filter'),
                context('unit'),
                context('locale'),
              ])
            : '',
        value: el.innerText.trim().replace(/\s+/g, ' ').slice(0, 256),
      };
    }),
  };
}
                                                                 

export function compareRelationships(
  groups             ,
  frames                            ,
  boards                 ,
) {
  const findings                = [];
  const missing           = [];
  for (const group of groups) {
    const boardIds = group.boardIds.length ? group.boardIds : boards.map((b) => b.board.id);
    if (!boardIds.some((id) => boards.some((b) => b.board.id === id))) continue;
    const seen = new Map                                       ();
    const roles = new Set        ();
    for (const id of boardIds) {
      const frame = frames.get(id);
      if (!frame) {
        missing.push(group.id + ':' + id);
        continue;
      }
      if (frame.truncated) missing.push(group.id + ':truncated:' + id);
      const check = (code        , message        , ueId         ) =>
        findings.push({
          id: code,
          severity: group.status === 'chosen' ? 'P1' : 'P2',
          layer: 1,
          category: 'continuity',
          boardId: id,
          ueId,
          message,
        });
      if (group.theme && !frame.theme) missing.push(group.id + ':theme:' + id);
      if (group.theme && frame.theme && group.theme !== frame.theme)
        check('SYSTEM-THEME-01', 'Expected ' + group.theme + ' in ' + group.id + ', saw ' + frame.theme);
      const board = boards.find((b) => b.board.id === id) .board;
      for (const item of frame.items) {
        const compare = (key        , value        , code        , label        ) => {
          if (!key) return;
          const prior = seen.get(key);
          if (prior && prior.value !== value)
            check(code, label + ' differs from ' + prior.id + ' in ' + group.id, item.ueId);
          else seen.set(key, { value, id });
        };
        if (group.roles.includes(item.role)) {
          roles.add(item.role);
          compare(
            JSON.stringify([board.platform, board.w, frame.theme, item.key]),
            item.appearance,
            'SYSTEM-ROLE-01',
            item.role,
          );
        }
        compare(item.fact, item.value, 'FLOW-FACT-01', 'Declared fact ' + item.fact);
      }
    }
    for (const r of group.roles) if (!roles.has(r)) missing.push(group.id + ':role:' + r);
  }
  return { findings, missing };
}

// Use the same navigation event as the exported preview. Browser requests remain blocked.
export async function runJourneys(
  client              ,
  items                          ,
  journeys           ,
  outputDir        ,
) {
  const steps               = [];
  const sources = new Map(items.map((b) => [b.board.id, b]));
  const open = async (id        ) => {
    const view = sources.get(id) ;
    if (!view.preview) throw Error('Missing preview for ' + id);
    await client.setViewport(
      view.board.w,
      view.board.h,
      2,
      view.board.platform === 'ios' || view.board.platform === 'android',
    );
    const html = isolatePreview(view.preview()).replace(
      '</head>',
      '<script>window.__route=null;document.addEventListener("agy:navigate",e=>{e.preventDefault();window.__route=e.detail;});</script></head>',
    );
    await client.setContent(html);
  };
  for (const j of journeys) {
    let current = j.start;
    await open(current);
    for (const step of j.steps) {
      const result             = { from: current, to: step.to, click: step.click, passed: false, reason: '' };
      steps.push(result);
      const point = await client.evaluate                                 (
        '(()=>{const nodes=document.querySelectorAll("[data-ue-id="+CSS.escape(' +
          JSON.stringify(step.click) +
          ')+"]");if(nodes.length!==1)return null;const el=nodes[0];el.scrollIntoView({block:"nearest"});const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return el.contains(document.elementFromPoint(x,y))&&!el.matches(":disabled")?{x,y}:null})()',
      );
      if (!point) {
        result.reason = 'Trigger missing or covered';
        break;
      }
      for (const type of ['mousePressed', 'mouseReleased'])
        await client.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
      const dest = await client.evaluate               (
        'new Promise(r=>setTimeout(()=>r(window.__route),100))',
      );
      if ((dest ?? current) !== step.to) {
        result.reason = 'Unexpected or missing navigation';
        break;
      }
      if (dest) {
        current = dest;
        await open(current);
      }
      const ok = await client.evaluate         (
        '(async()=>{const checks=' +
          JSON.stringify(step.expect) +
          ';for(let i=0;i<20;i++){await new Promise(r=>setTimeout(r,50));if(checks.every(c=>{const ns=document.querySelectorAll("[data-ue-id="+CSS.escape(c.ueId)+"]");if(ns.length!==1)return false;const e=ns[0],r=e.getBoundingClientRect();return e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&r.width&&r.height&&r.bottom>0&&r.top<innerHeight&&r.left<innerWidth&&r.right>0&&e.innerText.trim().split(/\\s+/).join(" ").includes(c.text.trim().split(/\\s+/).join(" "))}))return true}return false})()',
      );
      result.screenshot = 'journeys/' + steps.length + '.png';
      mkdirSync(join(outputDir, 'journeys'), { recursive: true });
      writeFileSync(join(outputDir, result.screenshot), await client.screenshot());
      result.passed = ok;
      if (!ok) {
        result.reason = 'Expected content not visible in destination';
        break;
      }
    }
  }
  return steps;
}
