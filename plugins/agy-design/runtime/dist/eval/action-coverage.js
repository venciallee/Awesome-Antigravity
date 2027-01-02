                                                                              
                                              
                                                      

// Each opted-in board replays the entire journey at both phone scales.
// A setup failure must not remove later steps from the planned denominator.
export function plannedClicks(checks                             ) {
  const narrow = new Set(checks.filter(c => c.narrowReplay).map(c => c.boardId));
  return checks.reduce((n,c) => n + (narrow.has(c.boardId) ? 3 : 1), 0);
}

                                                        
                                                                      
                                             
                   
                              
                                       
 
                                 
                   
                   
                
                 
 

const identity = (v        ) => JSON.stringify([v.boardId, v.click]);
// Keep a target even across multiple rounds of omission. Empty IDs are probe-level errors.
export function automaticCoverage(prior                     , results                        ) {
  const known = new Map                ();
  const observations = (list                        ) => list.filter((x) => x.mode === 'auto' && x.click);
  for (const { boardId, click, passed } of prior?.automaticTargets ??
    observations(prior?.interactions ?? [])) {
    if (click) known.set(identity({ boardId, click, passed }), { boardId, click, passed });
  }
  const current = new Map                ();
  for (const { boardId, click, passed } of observations(results)) {
    const key = identity({ boardId, click, passed });
    current.set(key, { boardId, click, passed: (current.get(key)?.passed ?? true) && passed });
  }
  const lost = [...known].filter(([key]) => !current.has(key)).map(([, v]) => v);
  const expected = known.size,
    retained = expected - lost.length;
  const summary                 = { expected, retained, lost, added: current.size - retained };
  const targets = [...lost, ...current.values()];
  return { summary, targets };
}

export function missingActionFindings(lost                   )                {
  return lost.map(({ boardId, click, passed }) => ({
    id: passed ? 'ACTION-LOST' : 'ACTION-COVERAGE',
    boardId,
    ueId: click,
    layer: 3,
    severity: passed ? 'P0' : 'P1',
    category: 'interaction',
    message: passed
      ? 'A previously working automatic action was not exercised.'
      : 'A previously failing automatic action is no longer exercised. Its repair has not been demonstrated.',
    fixHint:
      'Keep the same visible enabled control and ID. If removed intentionally, review the changed scope as a new baseline.',
  }));
}

// Never infer a relationship from a suffix or a translated label. Only explicit pairs
// and pairs authored through the theme-copy tool participate.
export function selectedPairs(explicit             , boards              ) {
  if (!Array.isArray(explicit)) throw Error('Expected theme pairs');
  const pairs = [...explicit];
  const ids = new Map(boards.map((b) => [b.id, b]));
  for (const variant of boards) {
    const ref = variant.themePair;
    if (!ref) continue;
    const src = ids.get(ref.sourceId);
    if (!src) continue; // Limited scope is still allowed, but the other theme remains uncovered.
    if (ref.sourceUid && src.uid !== ref.sourceUid)
      throw Error('Theme source was replaced. Review the new scope.');
    const candidate =
      ref.mode === 'light' ? { light: variant.id, dark: src.id } : { light: src.id, dark: variant.id };
    if (!pairs.some((p) => p?.light === candidate.light && p?.dark === candidate.dark)) pairs.push(candidate);
  }
  return pairs;
}

// A theme pair represents the SAME product state, platform, size and language.
// Replay one ordered task on both rather than inferring dark/light from board names.
export function pairedChecks(pairs             , input                    , boards              ) {
  if (!Array.isArray(pairs) || pairs.length > 16) throw Error('Expected up to 16 theme pairs');
  const selected = new Map(boards.map((b) => [b.id, b])),
    used = new Set        ();
  const checks = [...input];
  const signature = (steps                    ) =>
    JSON.stringify(
      steps.map((s) => [
        s.click, s.narrowReplay ?? false, s.requireOnEntry ?? null, s.singleUseIntent ?? null, s.roundTrip?.panel ?? null, s.roundTrip?.close ?? null,
        s.preserveVisual ?? null, s.resize?.ueId ?? null, s.resize?.axis ?? null, s.resize?.minDelta ?? null,
        s.filter?.ueId ?? null, s.filter?.text ?? null, s.filter?.list ?? null,
        s.edit?.ueId ?? null, s.edit?.text ?? null, s.edit?.position ?? 'replace',
        s.expect.map((e) => [e.ueId, e.text, e.change ?? null, e.exact ?? false, e.reveal ?? false,
          e.alongside?.map(l => [l.ueId, l.text]) ?? null]),
      ]),
    );
  for (const pair of pairs) {
    const light = selected.get(pair?.light),
      dark = selected.get(pair?.dark);
    if (!light || !dark) throw Error('Both theme boards must be selected HTML views');
    if (light.id === dark.id || used.has(light.id) || used.has(dark.id))
      throw Error('A board can occur only once in theme pairs');
    if (light.platform !== dark.platform || light.w !== dark.w || light.h !== dark.h)
      throw Error('A theme pair requires the same platform and viewport');
    used.add(light.id);
    used.add(dark.id);
    const left = input.filter((c) => c.boardId === light.id),
      right = input.filter((c) => c.boardId === dark.id);
    if (left.length && right.length && signature(left) !== signature(right))
      throw Error('Both themes require the same ordered action IDs and expectations');
    if (!left.length || !right.length) {
      for (const c of left.length ? left : right)
        checks.push({ ...c, boardId: left.length ? dark.id : light.id });
    }
  }
  if (checks.length > 32) {
    const batches = planCheckBatches(pairs, input);
    throw Error(
      input.length + ' interactionChecks expand to ' + checks.length + ' across themes (maximum 32). ' +
      'Keep all steps. Run separate probes with these original 1-based step groups: ' +
      JSON.stringify(batches.map((b) => b.steps)) +
      '. Select the corresponding boards and both themes in each group. Keep linked journeys together.',
    );
  }
  return checks;
}

// A fresh probe resets the page. Keep the entire click history for each
// board together and never split a pair or silently discard a step.
export function planCheckBatches(pairs             , input                    ) {
  const grouped = new Map                  ();
  for (const { light, dark } of pairs) {
    grouped.set(light, [light, dark]);
    grouped.set(dark, [light, dark]);
  }
                                                                   
  const groups = new Map               ();
  input.forEach((step, i) => {
    const boards = grouped.get(step.boardId) ?? [step.boardId];
    const key = boards[0] ;
    const group = groups.get(key) ?? { boards, steps: [], cost: 0 };
    group.steps.push(i + 1);
    if (step.boardId === key) group.cost += 1;
    groups.set(key, group);
  });
  const batches          = [];
  for (const group of groups.values()) {
    // Paired histories were checked for equality by pairedChecks.
    const cost = (group.cost || group.steps.length) * group.boards.length;
    if (cost > 32)
      throw Error('One paired journey exceeds 32 interactionChecks after theme expansion. Verify each theme separately from the same initial state and report the missing paired comparison.');
    let batch = batches.at(-1);
    if (!batch || batch.cost + cost > 32) {
      batch = {boards: [], steps: [], cost: 0};
      batches.push(batch);
    }
    batch.boards.push(...group.boards);
    batch.steps.push(...group.steps);
    batch.cost += cost;
  }
  for (const batch of batches) batch.steps.sort((a,b) => a-b);
  return batches;
}

// Runs in the browser on the initial state, including static boards with no controller.
// Store structural attributes, never visible copy or field values.
export function readControlSurface() {
  const root = document.getElementById('ag-preview-root') || document.body;
  const interactive =
    'button,a[href],input:not([type=hidden]),select,textarea,summary,[role=button],[role=radio],[role=tab],[role=switch],[role=checkbox],[role=link]';
  const controls = Array.from(
    root.querySelectorAll             (
      interactive + ',[data-action],[data-flow-to],[data-design-role],[data-intent]',
    ),
  ).filter((el) => {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || !el.getClientRects().length)
      return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  return {
    mode: root.querySelector(':scope > [data-surface-mode]')?.getAttribute('data-surface-mode') ?? null,
    truncated: controls.length > 512,
    items: controls.slice(0, 512).map((el) => {
      const d = el.dataset,
        style = getComputedStyle(el),
        r = el.getBoundingClientRect();
      const key = d.intent || d.designRole || d.action || d.ueId || el.tagName.toLowerCase();
      const tag = el.getAttribute('role') || el.tagName.toLowerCase();
      const role = tag === 'a' ? 'link' : tag;
      const semantic = el.matches(interactive);
      const disabled = !!el.closest(':disabled,[inert],[aria-disabled=true]');
      return {
        key: key.slice(0, 160),
        id: d.ueId?.slice(0, 160),
        semantic,
        role,
        disabled,
        action: d.action?.slice(0, 160),
        route: !!d.flowTo,
        width: Math.round(r.width),
        height: Math.round(r.height),
        font: style.fontSize,
        radius: style.borderRadius,
      };
    }),
  };
}
                                                                   

export function compareThemes(pairs             , surfaces                             ) {
  const findings                = [],
    missing           = [];
  for (const { light, dark } of pairs) {
    const l = surfaces.get(light),
      d = surfaces.get(dark);
    if (!l || !d || l.truncated || d.truncated) {
      missing.push('theme controls ' + light + ' / ' + dark);
      continue;
    }
    if ((l.mode && l.mode !== 'light') || (d.mode && d.mode !== 'dark')) {
      findings.push({
        boardId: light,
        id: 'THEME-MODE-01',
        severity: 'P1',
        layer: 3,
        category: 'continuity',
        message: 'Declared surface mode conflicts with the requested pair ' + light + ' / ' + dark + '.',
        fixHint: 'Use the actual theme on the outer surface of each view.',
      });
    }
    const keys = new Set(
      [...l.items, ...d.items].filter((i) => i.semantic || i.action || i.route).map((i) => i.key),
    );
    for (const key of keys) {
      const a = l.items.filter((i) => i.key === key),
        b = d.items.filter((i) => i.key === key);
      const semantics = (items          ) =>
        items.map((i) => JSON.stringify([i.semantic, i.role, i.disabled, i.action ?? '', i.route])).sort();
      const size = (items          ) =>
        items.map((i) => JSON.stringify([i.width, i.height, i.font, i.radius])).sort();
      const behavior = JSON.stringify(semantics(a)) !== JSON.stringify(semantics(b));
      if (!behavior && JSON.stringify(size(a)) === JSON.stringify(size(b))) continue;
      findings.push({
        boardId: light,
        ueId: a[0]?.id || key,
        id: behavior ? 'THEME-ACTION-01' : 'THEME-SIZE-01',
        severity: behavior ? 'P1' : 'P2',
        layer: 3,
        category: 'continuity',
        message: behavior
          ? 'Action semantics differ for ' + key + ' between ' + light + ' and ' + dark + '.'
          : 'Control size or typography differs for ' + key + ' between ' + light + ' and ' + dark + '.',
        fixHint: behavior
          ? 'Compare the same state. Share real controls, handlers and IDs. Repeat a visible outcome on both.'
          : 'Verify the touch area and wrapping of matching controls. Theme colors may differ.',
      });
    }
  }
  return { findings, missing };
}
