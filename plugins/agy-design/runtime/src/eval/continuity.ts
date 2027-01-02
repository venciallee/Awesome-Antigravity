import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RawCdpClient } from '../export/cdp.ts';
import type { Direction } from '../storage/direction.ts';
import type { FlowEdge } from '../types.ts';
import type { CdpBoardInput } from './cdp-probes.ts';
import type { EvalFinding } from './static-probes.ts';
import { isolatePreview, readablePhrase } from './action-probes.ts';
import type { isRoleColor } from '../shared/role-color.ts';
import { roleDifferences, roleHint, type describeRole, type ControlEmphasis } from './role-states.ts';
import type { factIdentity } from './frame-facts.ts';
import { localLinks } from '../storage/links.ts';
import { themeDestinations } from '../storage/theme-links.ts';

export interface Journey {
  start: string;
  steps: { click: string; to: string; expect: Array<{ ueId: string; text: string; exact?: boolean }> }[];
}
export interface StepResult {
  from: string;
  to: string;
  click: string;
  passed: boolean;
  reason: string;
  screenshot?: string;
  afterLocalAction?: string;
}
export function validateJourneys(journeys: Journey[], ids: Set<string>) {
  const value = (s: unknown) => typeof s === 'string' && s.trim().length > 0 && s.length <= 256;
  if (!Array.isArray(journeys) || journeys.length > 12) throw Error('Supply up to 12 journeys.');
  const absent = new Set<string>();
  const checkBoard = (id: string, field: string) => {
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
      if (
        !Array.isArray(step.expect) ||
        !step.expect.length ||
        step.expect.length > 8 ||
        step.expect.some((x) => !value(x?.ueId) || !value(x?.text) || (x.exact !== undefined && typeof x.exact !== 'boolean'))
      )
        throw Error(
          at + ' requires 1–8 visible results with nonempty ueId and text of up to 256 characters.',
        );
    }
  }
  if (absent.size)
    throw Error(
      'Missing journey boards: ' +
        [...absent].slice(0, 8).join(', ') +
        '. Include every start and destination in boardIds. Run an expanded plan separately from the unchanged baseline replay.',
    );
}

export function validateNavigation(items: CdpBoardInput[], edges: FlowEdge[], ids: Set<string>) {
  const issues: EvalFinding[] = [];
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
export function readRelationships(projectColors: string[], identity: typeof factIdentity, isColor: typeof isRoleColor, describe: typeof describeRole) {
  const visible = (el: HTMLElement) =>
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && el.getClientRects().length > 0;
  const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-design-role],[data-fact]')).filter(
    visible,
  );
  const root = document.querySelector('#ag-preview-root [data-surface-mode]') ||
    document.querySelector('body [data-surface-mode]') || document.body;
  const sample = nodes.slice(0, 512);
  const readPaint = () =>
    sample.map((el) => {
      const s = getComputedStyle(el);
      return [s.color, s.backgroundColor] as const;
    });
  const before = readPaint();
  let responses: (boolean[] | undefined)[] = [];
  // Only perturb already present project colors. The disposable document
  // keeps its original rules and never paints the synthetic palette.
  if (projectColors.length && sample.some((e) => !!e.dataset.designRole)) {
    const surface = document.querySelector('.ag-board-root') ?? document.documentElement;
    const originalSheets = document.adoptedStyleSheets.slice();
    const style = getComputedStyle(surface);
    const colors = projectColors.filter(
      (name) =>
        /^--ag-inherited-[a-z0-9-]{1,64}$/.test(name) &&
        isColor(style.getPropertyValue(name).trim()),
    );
    if (colors.length) {
      const sheet = new CSSStyleSheet();
      const rules = colors.map((name, i) => name + ':rgb(197,' + (i + 1) + ',143)!important').join(';');
      const freeze = '*,*::before,*::after{transition:none!important}';
      sheet.replaceSync(':root,.ag-board-root{' + rules + '}' + freeze);
      let changed: ReturnType<typeof readPaint> | undefined;
      try {
        document.adoptedStyleSheets = [...originalSheets, sheet];
        const applied = colors.every(
          (name, i) => style.getPropertyValue(name).trim() === 'rgb(197,' + (i + 1) + ',143)',
        );
        if (applied) changed = readPaint();
      } finally {
        // Restore the real palette while transitions are still disabled.
        // Flush descendants too, including labels outside the role sample.
        try {
          sheet.replaceSync(freeze);
          void document.documentElement.offsetHeight;
        } finally {
          document.adoptedStyleSheets = originalSheets;
        }
      }
      const restored = readPaint();
      if (changed)
        responses = before.map((pair, i) =>
          pair.every((v, j) => v === restored[i]?.[j])
            ? pair.map((v, j) => changed![i]?.[j] !== v)
            : undefined,
        );
    }
  }
  // Compare named colors on the declared surface only. Different controls
  // may legitimately have different palettes. Do not sample their overrides.
  const palette: [string, string][] = [];
  if (root.hasAttribute('data-surface-mode') && !root.closest('[data-variant]')) {
    const style = getComputedStyle(root);
    const ctx = document.createElement('canvas').getContext('2d');
    for (let i = 0; ctx && i < Math.min(style.length, 4096) && palette.length < 128; i++) {
      const name = style.item(i);
      if (!/^--(?!ag-)[a-zA-Z][\w-]{0,30}-[\w-]{1,48}$/.test(name)) continue;
      const raw = style.getPropertyValue(name).trim();
      if (!/^(?:#[a-f\d]{3,8}|rgba?\([\d.,% /]+\))$/i.test(raw) || !CSS.supports('color', raw)) continue;
      ctx.fillStyle = raw;
      palette.push([name, ctx.fillStyle]);
    }
  }
  return {
    palette,
    theme: root.getAttribute('data-surface-mode'),
    truncated: nodes.length > 512,
    items: sample.map((el, index) => {
      return {
        ...describe(el),
        colors: before[index]!,
        response: responses[index],
        fact: identity(el),
        value: el.innerText.trim().replace(/\s+/g, ' ').slice(0, 256),
      };
    }),
  };
}
export type Relationships = ReturnType<typeof readRelationships>;

// A choice scoped only to study boards cannot validate a separate deliverable.
// Surface that gap on matching drafts without assigning a direction implicitly.
export function uncoveredDirections(
  groups: readonly Direction[],
  all: readonly {id:string; zone?:string}[],
  tested: readonly {id:string; zone?:string}[],
  frames: ReadonlyMap<string, Relationships>,
) {
  const studies = new Set(all.filter(b=>b.zone==='exploration').map(b=>b.id));
  const unassigned = groups.filter(g=>g.comparison && g.roles.length >= 2 &&
    g.boardIds.length && g.boardIds.every(id=>studies.has(id)));
  const findings: EvalFinding[] = [];
  for(const board of tested) {
    if(board.zone==='exploration')continue;
    const frame=frames.get(board.id);
    if(!frame)continue;
    const present=new Set(frame.items.map(item=>item.role));
    const candidates=unassigned.filter(g=>g.roles.filter(role=>present.has(role)).length>=2);
    if (!candidates.length) continue;
    findings.push({
      id:'DIRECTION-SCOPE',severity:'P2',boardId:board.id,layer:1,category:'continuity',
      message:'Matching roles found, but these design decisions only cover exploration boards: '+
        candidates.slice(0,4).map(g=>g.id).join(', ')+'. This draft was not checked against them.',
      fixHint:'Check which direction applies. For a provisional choice, use design_set_direction with its original id, cue, current expectedRevision and the complete list of matching draft boardIds. Leave references unchanged. Never expand a user choice without approval.',
    });
  }
  return findings;
}

export function compareRelationships(
  groups: Direction[],
  frames: Map<string, Relationships>,
  boards: CdpBoardInput[],
  live: ReadonlyArray<{ boardId:string; passed:boolean; screenshot?:string; observedRoles?:string[]; controls?:ControlEmphasis[]; narrowScale?:number }> = [],
) {
  const findings: EvalFinding[] = [];
  const missing: string[] = [];
  for (const group of groups) {
    const boardIds = group.boardIds.length ? group.boardIds : boards.map((b) => b.board.id);
    if (!boardIds.some((id) => boards.some((b) => b.board.id === id))) continue;
    const seen = new Map<string, { value: string; id: string }>();
    const styles = new Map<string, { board: string; item: ReturnType<typeof describeRole> }>();
    const roles = new Set<string>();
    const globalChecks = new Map<string, boolean>();
    const palettes = new Map<string, Map<string, string[]>>();
    for (const id of boardIds) {
      const frame = frames.get(id);
      if (!frame) {
        missing.push(group.id + ':' + id);
        continue;
      }
      if (frame.truncated) missing.push(group.id + ':truncated:' + id);
      const check = (code: string, message: string, ueId?: string) =>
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
      const board = boards.find((b) => b.board.id === id)!.board;
      if (group.boardIds.length && frame.theme) {
        for (const [name, value] of frame.palette ?? []) {
          const key = JSON.stringify([board.platform, board.w, frame.theme, name]);
          const variants = palettes.get(key) ?? new Map<string, string[]>();
          const ids = variants.get(value) ?? [];
          ids.push(id);
          variants.set(value, ids);
          palettes.set(key, variants);
        }
      }
      // Test only treatment explicitly identified from a comparable product
      // control. A missing or obscured sample cannot establish conformance.
      for (const rule of group.emphasis ?? []) {
        if (rule.platform && board.platform !== rule.platform) continue;
        const samples = [
          ...frame.items.flatMap(x => x.emphasis ? [{item:x.emphasis, image:'opening'}] : []),
          ...live.flatMap(s => s.passed && s.screenshot && !s.narrowScale && s.boardId === id
            ? (s.controls ?? []).map(item => ({item, image:s.screenshot!})) : []),
        ].filter(({item}) => item.role === rule.role && item.variant === (rule.variant ?? ''));
        const label = group.id + ':' + id + ':emphasis:' + rule.role + (rule.variant ? ':'+rule.variant : '');
        if (!group.boardIds.length) {
          const key = group.id + ':emphasis:' + board.platform + ':' + rule.role + ':' + (rule.variant || 'default');
          globalChecks.set(key, !!samples.length || !!globalChecks.get(key));
        }
        if (!samples.length) {
          if (group.boardIds.length) missing.push(label);
          continue;
        }
        const reported = new Set<string>();
        for (const {item, image} of samples) {
          const diffs: string[] = [];
          if (rule.fill && item.fill === 'unknown') {
            if (!missing.includes(label + ':fill')) missing.push(label + ':fill');
          } else if (rule.fill && rule.fill !== item.fill) {
            diffs.push('fill ' + item.fill + ' vs ' + rule.fill);
          }
          if (rule.tone && item.fill === 'neutral' && rule.tone !== item.tone)
            diffs.push('tone ' + item.tone + ' vs ' + rule.tone);
          if ((rule.width === 'compact' && item.widthPct > 45 && !item.fitsLabel) || (rule.width === 'wide' && item.widthPct < 70))
            diffs.push('width ' + item.widthPct + '% vs ' + rule.width);
          const key = JSON.stringify([item.ueId,diffs]);
          if (!diffs.length || reported.has(key)) continue;
          reported.add(key);
          if (group.status !== 'chosen' && !missing.includes(label + ':review'))
            missing.push(label + ':review');
          findings.push({
            id:'SYSTEM-EMPHASIS', boardId:id, ueId:item.ueId,
            severity:group.status === 'chosen' ? 'P1' : 'P2', layer:3, category:'continuity',
            message:rule.role + ' in ' + image + ' differs from ' + group.id + ' (' + diffs.join(', ') + ').',
            fixHint:'Check the matching product control and state. Restore the surface and size to content. Preserve copy, hit area and text scaling. Replay this state.',
          });
        }
      }
      // Preserve the opening comparison. A role that only appears after
      // interaction also needs an actual, successful native-size capture.
      for (const step of live) {
        if (step.boardId !== id || !step.passed || !step.screenshot || step.narrowScale) continue;
        for (const role of step.observedRoles ?? []) if (group.roles.includes(role)) roles.add(role);
      }
      for (const item of frame.items) {
        const compare = (key: string, value: string, code: string, label: string) => {
          if (!key) return;
          const prior = seen.get(key);
          if (prior && prior.value !== value)
            check(code, label + ' differs from ' + prior.id + ' in ' + group.id, item.ueId);
          else seen.set(key, { value, id });
        };
        if (group.roles.includes(item.role)) {
          roles.add(item.role);
          const key = JSON.stringify([board.platform, board.w, frame.theme, item.key]);
          const ref = styles.get(key);
          if (!ref) styles.set(key, {board: id, item});
          else {
            const changed = roleDifferences(ref.item.appearance, item.appearance);
            if (changed.length) {
              findings.push({id:'SYSTEM-ROLE-01',boardId:id,ueId:item.ueId,
                severity:group.status==='chosen'?'P1':'P2',layer:1,category:'continuity',
                message:item.role+' differs in '+changed.join(', ')+' between '+ref.board+'/'+(ref.item.ueId||'first instance')+
                  ' and '+id+'/'+(item.ueId||'another instance')+' in '+group.id+'.',fixHint:roleHint});
            }
          }
        }
        compare(item.fact, item.value, 'FLOW-FACT-01', 'Declared fact ' + item.fact);
      }
    }
    for (const [key, measured] of globalChecks) if (!measured) missing.push(key);
    for (const [key, variants] of palettes) {
      if (variants.size < 2) continue;
      const [platform, , theme, name] = JSON.parse(key);
      const samples = [...variants].slice(0, 4).map(([value, ids]) => ids[0] + ' ' + value);
      findings.push({
        id: 'SYSTEM-PALETTE-01',
        severity: 'P2',
        layer: 1,
        category: 'continuity',
        boardId: [...variants.values()][0]![0]!,
        message: name + ' has multiple surface values on ' + platform + ' ' + theme + ': ' + samples.join(', '),
        fixHint: 'Check actual usage and the adopted reference. A shared name can have an intentional variant. Do not pick a winner by frequency.',
      });
    }
    for (const r of group.roles) if (!roles.has(r)) missing.push(group.id + ':role:' + r);
  }
  return { findings, missing };
}

// A repeated role on connected screens is a useful contract even when the
// author has not selected a direction. The observed values are evidence,
// not a majority vote about which token the product should use.
export function compareFlowColors(
  frames: Map<string, Relationships>,
  boards: readonly CdpBoardInput[],
  edges: FlowEdge[],
) {
  const findings: EvalFinding[] = [];
  const byId = new Map(boards.map((b) => [b.board.id, b.board]));
  const paired = themeDestinations([...byId.values()], edges);
  const links = new Map<string, Set<string>>();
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
      ] as const) {
        if (!links.has(a)) links.set(a, new Set());
        links.get(a)!.add(b);
      }
    }
  }
  const visited = new Set<string>();
  for (const first of links.keys()) {
    if (visited.has(first)) continue;
    const queue = [first],
      seen = new Map<string, { id: string; colors: readonly string[]; response?: boolean[] | undefined }>();
    while (queue.length) {
      const id = queue.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      queue.push(...links.get(id)!);
      const frame = frames.get(id)!;
      const local = new Map<string, (typeof frame.items)[number] | null>();
      for (const item of frame.items) {
        if (!item.role) continue;
        const prior = local.get(item.key);
        if (prior === null) continue;
        if (
          prior &&
          (prior.colors.join() !== item.colors.join() || prior.response?.join() !== item.response?.join())
        )
          local.set(item.key, null);
        else local.set(item.key, item);
      }
      for (const [key, item] of local) {
        if (!item) continue;
        const ref = seen.get(key);
        if (!ref) {
          seen.set(key, { id, colors: item.colors, response: item.response });
          continue;
        }
        if (ref.colors.join() === item.colors.join()) {
          if (ref.response && item.response && ref.response.join() !== item.response.join()) {
            const channels = ['text', 'fill'].filter((_, i) => ref.response![i] !== item.response![i]);
            findings.push({
              id: 'SYSTEM-FLOW-BINDING',
              severity: 'P1',
              boardId: id,
              ueId: item.ueId,
              layer: 1,
              category: 'continuity',
              message:
                item.role +
                ' matches ' +
                ref.id +
                ' now, but ' +
                channels.join(' and ') +
                ' respond differently to the same project palette change.',
              fixHint:
                'Compare the role bindings across both states. Replace copied literals with the intended project roles. Verify intentional variants separately.',
            });
          }
          continue;
        }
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
  client: RawCdpClient,
  items: readonly CdpBoardInput[],
  journeys: Journey[],
  outputDir: string,
) {
  const steps: StepResult[] = [];
  const sources = new Map(items.map((b) => [b.board.id, b]));
  const open = async (id: string, fragment = '') => {
    const view = sources.get(id)!;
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
    let previousLocal: string | undefined;
    await open(current);
    for (const step of j.steps) {
      const result: StepResult = { from: current, to: step.to, click: step.click, passed: false, reason: '' };
      steps.push(result);
      const point = await client.evaluate<{ x: number; y: number } | null>(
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
      const route = await client.evaluate<{ target: string; choices?: string } | null>(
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
      const ok = await client.evaluate<boolean>(
        '(async()=>{const checks=' + JSON.stringify(step.expect) +
          ', readable=' + readablePhrase.toString() + ';' +
          `const normalize = s => s.replace(/\\s+/g, ' ').trim();
          for (let i = 0; i < 20; i++) {
            await new Promise(r => setTimeout(r, 50));
            if (checks.every(c => {
              const ns = document.querySelectorAll('[data-ue-id=' + CSS.escape(c.ueId) + ']');
              if (ns.length !== 1) return false;
              const e = ns[0];
              if (e.closest('[hidden],[inert]') || !e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return false;
              const actual = normalize(e.innerText || ''), expected = normalize(c.text);
              return (c.exact ? actual === expected : actual.includes(expected)) && readable(e, expected);
            })) return true;
          }
          return false;
        })()`,
      );
      result.screenshot = 'journeys/' + steps.length + '.png';
      mkdirSync(join(outputDir, 'journeys'), { recursive: true });
      writeFileSync(join(outputDir, result.screenshot), await client.screenshot());
      result.passed = ok;
      if (ok && previousLocal && dest && dest !== result.from) result.afterLocalAction = previousLocal;
      previousLocal = ok && !dest ? step.click : undefined;
      if (!ok) {
        result.reason = 'Expected content not visible in destination';
        break;
      }
    }
  }
  return steps;
}
