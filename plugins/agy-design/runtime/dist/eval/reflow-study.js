import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
                                                                              
                                                     
                                                      

const digest = (data                 ) => createHash('sha256').update(data).digest('hex');

// Browser observations only. The host constructs the CSS from a fixed set
// of declarations. The preview never supplies selectors or CSS text.
function inspectFlow(listId         , expansionId         ) {
  const root = document.getElementById('ag-preview-root') ;
  const id = (el             ) => el.dataset.ueId;
  const exact = (key                    ) => {
    if (!key) return;
    const all = Array.from(root.querySelectorAll             ('[data-ue-id]')).filter((el) => id(el) === key);
    return all.length === 1 ? all[0] : undefined;
  };
  const visible = (el             ) =>
    el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }) && !!el.getClientRects().length;
  const list = exact(listId),
    expansion = exact(expansionId);
  let rows, bar;
  if (list && visible(list)) {
    const items = Array.from(list.children).filter(
      (el)                    => el instanceof HTMLElement && visible(el),
    );
    const cs = getComputedStyle(list);
    if (
      items.length >= 2 &&
      items.length <= 128 &&
      cs.display.includes('flex') &&
      cs.flexDirection === 'column' &&
      ['auto', 'scroll'].includes(cs.overflowY) &&
      items.some(
        (el) => el.scrollHeight > el.clientHeight + 1 && parseFloat(getComputedStyle(el).flexShrink) > 0,
      )
    ) {
      // A growing text block squeezed next to a trailing value can occupy
      // its own line. Leave other children, icons and controls untouched.
      let labelIndex = 0;
      if (
        items.every(
          (el) =>
            getComputedStyle(el).display.includes('flex') && getComputedStyle(el).flexDirection === 'row',
        )
      ) {
        const indices = items.map((el) =>
          Array.from(el.children).findIndex(
            (child) => parseFloat(getComputedStyle(child).flexGrow) > 0 && child.textContent?.trim(),
          ),
        );
        if (
          indices[0] !== undefined &&
          indices[0] >= 0 &&
          indices[0] < 8 &&
          indices.every((k) => k === indices[0])
        )
          labelIndex = indices[0] + 1;
      }
      rows = { id: id(list), labelIndex };
    }
  }
  if (expansion && visible(expansion)) {
    // Only a separate top bar with two outer controls and a plain two-line
    // title group. Do not flatten semantic wrappers or touch overlays.
    for (const header of root.querySelectorAll             ('header')) {
      const [start, middle, end] = Array.from(header.children);
      if (
        header.children.length !== 3 ||
        !visible(header) ||
        exact(id(header)) !== header ||
        !(middle instanceof HTMLElement) ||
        !['DIV', 'SPAN'].includes(middle.tagName) ||
        Array.from(middle.attributes).some((a) => a.name.startsWith('aria-')) ||
        !start?.matches('button,a[href]') ||
        !end?.matches('button,a[href]') ||
        middle.children.length !== 2 ||
        middle.matches('[role],[tabindex],[aria-label],[aria-labelledby],[data-action]') ||
        middle.querySelector('button,a,input,textarea,select,[tabindex]') ||
        Array.from(middle.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim())
      )
        continue;
      const [title, meta] = Array.from(middle.children);
      const style = getComputedStyle(header);
      if (
        !title ||
        !meta ||
        !title.matches('h1,h2,h3,[role=heading]') ||
        !style.display.includes('flex') ||
        style.flexDirection !== 'row' ||
        style.containerType !== 'normal' ||
        style.containerName !== 'none' ||
        !header.parentElement?.contains(expansion) ||
        header.contains(expansion)
      )
        continue;
      const box = header.getBoundingClientRect();
      if (
        box.bottom <= 0 ||
        box.top < -1 ||
        box.bottom > expansion.getBoundingClientRect().bottom ||
        box.width < innerWidth * 0.75
      )
        continue;
      const range = document.createRange();
      range.selectNodeContents(meta);
      const fragments = Array.from(range.getClientRects()).filter((r) => r.width > 0);
      const lines = new Set(fragments.map((r) => Math.round(r.top)));
      if (lines.size < 2) continue;
      const needed = fragments.reduce((n, r) => n + r.width, 0);
      const content = header.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const em = parseFloat(style.fontSize);
      if (!em || needed >= content || needed <= middle.clientWidth) continue;
      bar = { id: id(header), limit: Math.ceil(((content - middle.clientWidth + needed) / em) * 10) / 10 };
      break;
    }
  }
  // Only consider symmetric padding on the outer reading pane and bar. Its
  // normal-size measurement is taken at exactly the same viewport.
  const insets = Array.from(root.querySelectorAll             ('[data-ue-id]'))
    .slice(0, 256)
    .flatMap((el) => {
      if (!visible(el) || el.clientWidth < innerWidth * 0.85 || el.matches('button,a,input,[role=button]'))
        return [];
      const s = getComputedStyle(el);
      const px = parseFloat(s.paddingInlineStart);
      if (
        (!el.matches('header') && !['auto', 'scroll'].includes(s.overflowY)) ||
        s.paddingInlineStart !== s.paddingInlineEnd ||
        !px ||
        exact(id(el)) !== el
      )
        return [];
      return [{ id: id(el) , px, gap: parseFloat(s.columnGap) || 0, contains: !!list && el.contains(list) }];
    });
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const text = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || !n.textContent?.trim() || el.closest('style,script,noscript') || !visible(el)) continue;
    if (text.length >= 2000) throw Error('Too many labels for a bounded reflow trial');
    text.push([n.textContent, getComputedStyle(el).fontSize]);
  }
  const controls = Array.from(
    root.querySelectorAll             ('button,a[href],[data-action],input,select,textarea'),
  )
    .filter(visible)
    .map((el) => [
      id(el),
      el.dataset.action,
      el.matches(':disabled,[aria-disabled=true]'),
      el.getAttribute('aria-expanded'),
    ]);
  return {
    rows,
    bar,
    insets,
    text,
    controls,
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
  };
}

export function proposalCss(
  facts                                                      ,
  inset                             ,
  barSpacing                               ,
) {
  const selector = (id         ) => {
    if (!id || !/^[a-zA-Z0-9_.:-]{1,96}$/.test(id)) throw Error('Expected a stable element ID');
    return '[data-ue-id="' + id + '"]';
  };
  const rules           = [];
  if (facts.rows) {
    const row = selector(facts.rows.id) + ' > *',
      i = facts.rows.labelIndex;
    if (!Number.isInteger(i) || i < 0 || i > 8) throw Error('Invalid label position');
    rules.push(row + ' { flex-shrink: 0; flex-wrap: wrap; }');
    if (i)
      rules.push(
        row + ' > :nth-child(' + i + ') { flex-basis: auto; min-width: 0; overflow-wrap: anywhere; }',
      );
  }
  if (inset && facts.rows) {
    if (!Number.isFinite(inset.px) || inset.px <= 0 || inset.px > 64) throw Error('Invalid reading inset');
    rules.push(selector(inset.id) + ' { padding-inline: ' + inset.px + 'px; }');
  }
  if (facts.bar) {
    const el = selector(facts.bar.id),
      limit = facts.bar.limit;
    if (!Number.isFinite(limit) || limit <= 0 || limit > 100) throw Error('Invalid title measurement');
    if (barSpacing) {
      const { px, gap } = barSpacing;
      if (![px, gap ?? 0].every((v) => Number.isFinite(v) && v >= 0 && v <= 64))
        throw Error('Invalid bar spacing');
      rules.push(el + ' { padding-inline: ' + px + 'px;' + (gap ? ' column-gap: ' + gap + 'px;' : '') + ' }');
    }
    rules.push(
      el +
        ' { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; container: ag-title-fit / inline-size; }',
      '@container ag-title-fit (max-width: ' + limit + 'em) {',
      '  ' + el + ' > :nth-child(2) { display: contents; }',
      '  ' + el + ' > :nth-child(2) > :first-child { grid-area: 1 / 2; }',
      '  ' +
        el +
        ' > :nth-child(2) > :last-child { grid-area: 2 / 1 / 3 / -1; justify-self: center; text-align: center; }',
      '  ' + el + ' > :last-child { grid-area: 1 / 3; }',
      '}',
    );
  }
  return rules.join('\n');
}

export async function flowSnapshot(client              , step        , list         , expansion         ) {
  const facts = await client.evaluate                                (
    '(' +
      inspectFlow.toString() +
      ')(' +
      JSON.stringify(list ?? '') +
      ',' +
      JSON.stringify(expansion ?? '') +
      ')',
  );
  return {
    step,
    rows: facts.rows,
    insets: facts.insets,
    bar: facts.bar,
    overflow: facts.overflow,
    identity: digest(JSON.stringify([facts.text, facts.controls])),
  };
}

                                                                    

// One independent pass of the same ordered steps. Never include trial events,
// findings or screenshots in the board's proof or mutate the saved sources.
export async function reflowStudy(
  client              ,
  board        ,
  preview        ,
  checks                    ,
  observed                ,
  events                     ,
  outputDir        ,
  errors          ,
  normal                 ,
  liveRoles                    = [],
) {
  if (
    observed.length !== checks.length ||
    events.length !== checks.length ||
    observed.some((s, i) => s.step !== i || s.overflow)
  )
    return;
  const target = observed.find((s) => s.rows) ?? observed.find((s) => s.bar);
  if (!target) return;
  const standard = normal?.find((s) => s.step === target.step);
  const inset = standard?.insets.find((s) =>
    target.insets.some((t) => t.contains && t.id === s.id && Math.abs(t.px - 2 * s.px) < 0.1),
  );
  const header = target.insets.find((el) => el.id === target.bar?.id);
  const original = standard?.insets.find((el) => el.id === header?.id);
  const spacing =
    original && header && Math.abs(header.px - 2 * original.px) < 0.1
      ? { px: original.px, gap: Math.abs(header.gap - 2 * original.gap) < 0.1 ? original.gap : undefined }
      : undefined;
  const css = proposalCss(target, inset, spacing);
  if (!css || !preview.includes('</head>')) return;
  const prefix = 'studies/flow-' + board.replace(/[^\w-]/g, '-');
  const folder = join(outputDir, prefix);
  const trial                      = [],
    findings                = [],
    samples                 = [];
  mkdirSync(folder, { recursive: true });
  const html = preview.replace('</head>', '<style>' + css + '</style></head>');
  const { auditActions } = await import('./action-probes.js');
  await auditActions(
    client,
    board,
    html,
    checks,
    new Set(),
    errors,
    findings,
    trial,
    folder,
    undefined,
    2,
    undefined,
    liveRoles,
    samples,
    true,
  );
  if (
    trial.length !== checks.length ||
    samples.length !== checks.length ||
    samples.some((s, i) => s.step !== i || s.overflow || s.identity !== observed[i] .identity)
  )
    return;
  if (
    trial.some((t, i) => !t.passed || t.click !== checks[i] .click || !t.screenshot) ||
    findings.some((f) => f.severity !== 'P2')
  )
    return;
  const file = events[target.step] .screenshot;
  if (!file) return;
  const other = prefix + '/' + trial[target.step] .screenshot;
  const images = [file, other].map((file) => ({ file, sha256: digest(readFileSync(join(outputDir, file))) }));
  if (images[0] .sha256 === images[1] .sha256) return;
  const cssFile = prefix + '/trial.css';
  writeFileSync(join(outputDir, cssFile), css + '\n');
  return {
    step: target.step + 1,
    click: checks[target.step] .click,
    rows: target.rows?.id,
    bar: target.bar?.id,
    checked: checks.length,
    images,
    cssFile,
    cssHash: digest(css + '\n'),
  };
}
