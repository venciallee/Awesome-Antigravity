import type { RawCdpClient } from '../export/cdp.ts';
import { visibleBounds } from './geometry.ts';
import type { EvalFinding } from './static-probes.ts';

// Shared with the cross-board comparison. Values with distinct scopes need
// not agree. A revision can change between frames without causing a warning.
export function factIdentity(el: HTMLElement) {
  const scope = (key: string) => el.closest('[data-' + key + ']')?.getAttribute('data-' + key) || '';
  const entity = scope('entity');
  if (!el.dataset.fact || !entity) return '';
  return JSON.stringify([
    entity,
    el.dataset.fact,
    scope('revision'),
    scope('filter'),
    scope('unit'),
    scope('locale'),
  ]);
}

// Runs in the preview. A disabled count on an inert background can still be
// legible. Compare rendered copies only within this frame, never persist values.
function compareCopies(identity: typeof factIdentity, bounds: typeof visibleBounds) {
  const seen = new Map<string, { value: string; id: string }>();
  const root = document.getElementById('ag-preview-root');
  if (!root) return;
  const nodes = root.querySelectorAll<HTMLElement>('[data-fact]');
  if (nodes.length < 2) return;
  const clip = bounds(innerWidth, innerHeight);
  for (const el of Array.from(nodes).slice(0, 512)) {
    const key = identity(el);
    if (!key || !clip(el, el.getBoundingClientRect(), true)) continue;
    const value = el.innerText?.trim().replace(/\s+/g, ' ');
    if (!value || value.length > 256) continue;
    const id = el.closest<HTMLElement>('[data-ue-id]')?.dataset.ueId?.slice(0, 128) || '';
    const prior = seen.get(key);
    if (prior && prior.value !== value) return { first: prior.id, second: id };
    seen.set(key, { value, id });
  }
}

// Check text separately from clickable controls. A CSS display declaration
// can expose a sibling panel even when its hidden flag and click state agree.
function paintedHiddenText(bounds: typeof visibleBounds) {
  const root = document.getElementById('ag-preview-root') ?? document.body;
  const hidden = root.querySelectorAll<HTMLElement>('[hidden]:not([hidden="until-found" i])');
  if (!hidden.length) return;
  const clip = bounds(innerWidth, innerHeight);
  let visits = 0;
  for (const panel of Array.from(hidden).slice(0,128)) {
    if (!panel.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    for (let n=walker.nextNode(); n; n=walker.nextNode()) {
      if (++visits>512) return;
      const el=n.parentElement;
      if (!el || !n.textContent?.trim() || el.closest('script,style,template,svg')) continue;
      const range=document.createRange();
      range.selectNodeContents(n);
      for (const r of Array.from(range.getClientRects()).slice(0,16)) {
        const rect=clip(el,r,true);
        if (!rect || rect.right-rect.left<3 || rect.bottom-rect.top<3) continue;
        if (el.contains(document.elementFromPoint((rect.left+rect.right)/2,(rect.top+rect.bottom)/2)))
          return (panel.dataset.ueId || el.dataset.ueId || panel.localName).slice(0,96);
      }
    }
  }
}

export async function frameFindings(
  client: RawCdpClient,
  boardId: string,
  image: string,
): Promise<EvalFinding[]> {
  const {conflict, exposed} = await client.evaluate<{conflict?: ReturnType<typeof compareCopies>; exposed?: string}>(
    '({conflict:(' + compareCopies.toString() + ')(' + factIdentity.toString() + ',' + visibleBounds.toString() +
    '),exposed:(' + paintedHiddenText.toString() + ')(' + visibleBounds.toString() + ')})',
  );
  const findings: EvalFinding[] = [];
  if (exposed) findings.push({
    boardId, ueId:exposed, id:'STATE-HIDDEN-TEXT', severity:'P1', category:'interaction', layer:3,
    message:'A hidden region still displays text in ' + image + '.',
    fixHint:'Inspect the visible siblings. Scope the layout display rule to the active region or give the hidden panel display:none. Replay the other states.',
  });
  if (!conflict) return findings;
  const locations = [conflict.first, conflict.second].map((id) => id || 'unmarked element');
  findings.push({
    boardId,
    ueId: conflict.second || conflict.first || undefined,
    id: 'STATE-FACT-DRIFT',
    severity: 'P2',
    category: 'interaction',
    layer: 3,
    message: 'Two copies of one declared fact differ in ' + image + ' at ' + JSON.stringify(locations) + '.',
    fixHint:
      'Check the frame for a stale count or label, including the background. Update copies together. Distinguish different revisions, filters, units or locales.',
  });
  return findings;
}
