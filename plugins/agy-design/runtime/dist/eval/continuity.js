import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
                                                     
                                                         
                                            
                                                     
                                                      
import { isolatePreview } from './action-probes.js';
import { localLinks } from '../storage/links.js';
import { themeDestinations } from '../storage/theme-links.js';

                          
                
                                                                                   
 
                             
               
             
                
                  
                 
                      
 
export function validateJourneys(journeys           , ids             ) {
  const value = (s         ) => typeof s === 'string' && s.trim().length > 0 && s.length <= 256;
  if (!Array.isArray(journeys) || journeys.length > 12)
    throw Error('Supply up to 12 journeys.');
  const absent = new Set        ();
  const checkBoard = (id        , field        ) => {
    if (ids.has(id)) return;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id))
      throw Error(field + ' must name an included HTML board.');
    absent.add(id);
  };
  let steps = 0;
  for (const [i, journey] of journeys.entries()) {
    const path = 'journeys[' + i + ']';
    checkBoard(journey?.start, path + '.start');
    if (!Array.isArray(journey.steps) || !journey.steps.length)
      throw Error(path + ' requires at least one step.');
    if ((steps += journey.steps.length) > 64) throw Error('Use at most 64 steps across all journeys.');
    for (const [j, step] of journey.steps.entries()) {
      const at = path + '.steps[' + j + ']';
      checkBoard(step?.to, at + '.to');
      if (!value(step.click)) throw Error(at + ' requires a nonempty click ID of up to 256 characters.');
      if (!Array.isArray(step.expect) || !step.expect.length || step.expect.length > 8 ||
          step.expect.some((x) => !value(x?.ueId) || !value(x?.text)))
        throw Error(at + ' requires 1–8 visible results with nonempty ueId and text of up to 256 characters.');
    }
  }
  if (absent.size)
    throw Error('Missing journey boards: ' + [...absent].slice(0,8).join(', ') +
      '. Include every start and destination in boardIds. Run an expanded plan separately from the unchanged baseline replay.');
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
        el.getAttribute('aria-checked'),
        el.getAttribute('aria-expanded'),
        !!el.closest(':disabled,[aria-disabled=true],[inert]'),
        context('surface-mode'),
        context('design-region'),
      ];
      return {
        ueId: d.ueId,
        role,
        key: JSON.stringify([role, ...state]),
        colors: [style.color, style.backgroundColor]         ,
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

// A repeated role on connected screens is a useful contract even when the
// author has not selected a direction. The observed values are evidence,
// not a majority vote about which token the product should use.
export function compareFlowColors(
  frames                            ,
  boards                          ,
  edges            ,
) {
  const findings                = [];
  const byId = new Map(boards.map((b) => [b.board.id, b.board]));
  const paired = themeDestinations([...byId.values()], edges);
  const links = new Map                     ();
  for (const e of edges) {
    const start = byId.get(e.sourceBoardId);
    if (!start || start.zone === 'exploration') continue;
    for (const branch of e.branches) {
      const end = byId.get(paired.get(e.id) ?? branch.targetBoardId);
      if (!end || end.zone === 'exploration' || end.platform !== start.platform || end.w !== start.w)
        continue;
      const first = frames.get(start.id),
        second = frames.get(end.id);
      if (!first?.theme || first.theme !== second?.theme) continue;
      for (const [a, b] of [
        [start.id, end.id],
        [end.id, start.id],
      ]         ) {
        if (!links.has(a)) links.set(a, new Set());
        links.get(a) .add(b);
      }
    }
  }
  const visited = new Set        ();
  for (const first of links.keys()) {
    if (visited.has(first)) continue;
    const queue = [first],
      seen = new Map                                                   ();
    while (queue.length) {
      const id = queue.pop() ;
      if (visited.has(id)) continue;
      visited.add(id);
      queue.push(...links.get(id) );
      const frame = frames.get(id) ;
      const local = new Map                                             ();
      for (const item of frame.items) {
        if (!item.role) continue;
        const prior = local.get(item.key);
        if (prior === null) continue;
        if (prior && prior.colors.join() !== item.colors.join()) local.set(item.key, null);
        else local.set(item.key, item);
      }
      for (const [key, item] of local) {
        if (!item) continue;
        const ref = seen.get(key);
        if (!ref) {
          seen.set(key, { id, colors: item.colors });
          continue;
        }
        if (ref.colors.join() === item.colors.join()) continue;
        findings.push({
          id: 'SYSTEM-FLOW-COLOR',
          severity: 'P1',
          boardId: id,
          ueId: item.ueId,
          layer: 1,
          category: 'continuity',
          message:
            item.role +
            ' text / fill ' +
            item.colors.join(' / ') +
            ' differs from ' +
            ref.id +
            ' ' +
            ref.colors.join(' / ') +
            ' in the same ' +
            frame.theme +
            ' flow.',
          fixHint:
            'Compare the shared role with the product palette and contrast on each surface. Use data-variant for intentionally different roles.',
        });
      }
    }
  }
  return findings;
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
  const open = async (id        , fragment = '') => {
    const view = sources.get(id) ;
    if (!view.preview) throw Error('Missing preview for ' + id);
    await client.setViewport(
      view.board.w,
      view.board.h,
      2,
      view.board.platform === 'ios' || view.board.platform === 'android',
    );
    // Isolate controller globals and the previous route before each document.
    await client.navigate('about:blank');
    if (fragment && /^#agy-choice\/[a-z0-9_:\/-]{1,1100}$/.test(fragment)) {
      await client.evaluate('history.replaceState(null,"",' + JSON.stringify(fragment) + ')');
    }
    const html = isolatePreview(view.preview()).replace(
      '</head>',
      '<script>window.__route=null;document.addEventListener("agy:navigate",e=>{e.preventDefault();window.__route={target:e.detail,choices:e.choices};});</script></head>',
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
          ')+"]");if(nodes.length!==1)return null;const el=nodes[0];el.scrollIntoView({block:"nearest"});const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return el.contains(document.elementFromPoint(x,y))&&el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&!el.closest(":disabled,[aria-disabled=true],[hidden],[inert]")?{x,y}:null})()',
      );
      if (!point) {
        result.reason = 'Trigger missing or covered';
        break;
      }
      for (const type of ['mousePressed', 'mouseReleased'])
        await client.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
      const route = await client.evaluate                                             (
        'new Promise(r=>setTimeout(()=>r(window.__route),100))',
      );
      const dest = route?.target;
      if ((dest ?? current) !== step.to) {
        result.reason = 'Unexpected or missing navigation';
        break;
      }
      if (dest) {
        current = dest;
        await open(current, route?.choices);
      }
      const ok = await client.evaluate         (
        '(async()=>{const checks=' +
          JSON.stringify(step.expect) +
          ';for(let i=0;i<20;i++){await new Promise(r=>setTimeout(r,50));if(checks.every(c=>{const ns=document.querySelectorAll("[data-ue-id="+CSS.escape(c.ueId)+"]");if(ns.length!==1)return false;const e=ns[0],r=e.getBoundingClientRect(),front=document.elementFromPoint((Math.max(0,r.left)+Math.min(innerWidth,r.right))/2,(Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2);return front&&(front.contains(e)||e.contains(front))&&!e.closest("[hidden],[inert]")&&e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&r.width&&r.height&&r.bottom>0&&r.top<innerHeight&&r.left<innerWidth&&r.right>0&&e.innerText.trim().split(/\\s+/).join(" ").includes(c.text.trim().split(/\\s+/).join(" "))}))return true}return false})()',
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
