                                                                       // Supplied explicitly in the browser context.

// At the authored viewport only. Collect geometry without copy, form values or HTML.
export function observePage(visible                      , area                  ) {
  const w = innerWidth,
    h = innerHeight,
    clip = visible(w, h);
  const outline                                                                                       = [];
  const tracks                                                                                          = [];
  // Keep offscreen members in the inventory. A hidden or later item
  // cannot be inferred from an identical title on another card.
  const roles                                                              = [];
  const valid = (name         ) => !!name && /^[a-zA-Z0-9._:-]{1,64}$/.test(name);
  const lines           = [],
    axes = new Map                (),
    type = new Map                ();
  const add = (map                     , k        ) => map.set(k, (map.get(k) ?? 0) + 1);
  const top = (map                     ) => [...map].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const nodes = document.body.querySelectorAll             ('*');
  let incomplete = nodes.length > 2000;
  const id = (el             ) => (/^[\w.:-]{1,64}$/.test(el.dataset.ueId ?? '') ? el.dataset.ueId  : null);
  let complete = 0,
    parts = 0,
    controls = 0,
    missingImages = 0,
    media = 0;
  for (const e of Array.from(nodes).slice(0, 2000)) {
    if (!(e instanceof HTMLElement) || e.matches('style,template,script,noscript')) continue;
    const rect = e.getBoundingClientRect();
    const b = clip(e, rect);
    if (
      e.hasAttribute('data-design-role') &&
      rect.width &&
      rect.height &&
      e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    ) {
      const role = e.dataset.designRole,
        state = e.dataset.state;
      if (roles.length >= 128 || !valid(role) || (state !== undefined && !valid(state))) incomplete = true;
      else
        roles.push({
          role: role ,
          state: state ?? null,
          complete:
            !!b &&
            b.right - b.left >= rect.width - 1 &&
            b.bottom - b.top >= rect.height - 1 &&
            e.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)),
        });
    }
    if (!b) continue;
    const css = getComputedStyle(e);
    if (e instanceof HTMLImageElement && (!e.complete || !e.naturalWidth)) missingImages++;
    else if (e.matches('img,canvas,video,iframe,object') || css.backgroundImage !== 'none') media++;
    const x = (b.left + b.right) / 2,
      y = (b.top + b.bottom) / 2;
    if (e.matches('button,a[href],input,select,textarea,[role=button],[role=link],[data-action],summary')) {
      controls++;
      if (outline.length < 32)
        outline.push({
          id: id(e),
          tag: e.localName,
          box: [b.left, b.top, b.right - b.left, b.bottom - b.top].map(Math.round),
          disabled: e.matches(':disabled,[aria-disabled=true]') || !!e.closest('[inert]'),
          hit: e.contains(document.elementFromPoint(x, y)),
        });
    }
    if (
      e.scrollWidth > e.clientWidth + 1 &&
      e.clientWidth &&
      css.overflowX !== 'visible' &&
      tracks.length < 12
    )
      tracks.push({
        id: id(e),
        visible: e.clientWidth,
        content: e.scrollWidth,
        travel: e.scrollWidth - e.clientWidth,
        mode: css.overflowX,
      });
    for (const node of Array.from(e.childNodes).slice(0, 64)) {
      if (node.nodeType !== 3 || !node.textContent?.trim() || lines.length >= 1500) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of Array.from(range.getClientRects()).slice(0, 128)) {
        const rect = clip(e, r, true);
        if (
          !rect ||
          lines.length >= 1500 ||
          !e.contains(document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2))
        )
          continue;
        lines.push(rect);
        const full = rect.right - rect.left >= r.width - 1 && rect.bottom - rect.top >= r.height - 1;
        if (full) complete++;
        else parts++;
        add(axes, String(Math.round(rect.left)));
        add(type, [css.fontSize, css.lineHeight, css.fontWeight].join('/'));
      }
    }
  }
  const bands = Array.from(
    { length: 6 },
    (_, i) =>
      Math.round(
        (6000 *
          area(
            lines.map((r) => ({
              ...r,
              top: Math.max(r.top, (h * i) / 6),
              bottom: Math.min(r.bottom, (h * (i + 1)) / 6),
            })),
          )) /
          (w * h),
      ) / 10,
  );
  const rows = new Map                ();
  for (const r of lines) {
    const mid = Math.round((r.top + r.bottom) / 4) * 2;
    rows.set(mid, Math.min(rows.get(mid) ?? w, r.left));
  }
  const ordered = [...rows].sort(([a], [b]) => a - b);
  const steps = new Map                ();
  let jumps = 0;
  ordered.slice(1).forEach(([y, x], i) => {
    const [last, left] = ordered[i] ;
    add(steps, String(y - last));
    if (Math.abs(x - left) > w / 4) jumps++;
  });
  return {
    marks: {
      viewport: [w, h],
      document: document.readyState,
      fonts: document.fonts.status,
      visibleText: lines.length,
      media,
      missingImages,
      controls,
      truncated: nodes.length > 2000 || lines.length >= 1500 || controls > 32,
    },
    outline,
    surface: { roles, incomplete },
    reading: {
      completeFragments: complete,
      partialFragments: parts,
      axes: top(axes),
      type: top(type),
      rowSteps: top(steps),
      wideAxisChanges: jumps,
      bands,
      tracks,
    },
  };
}
                                                                                                           // Exclude console payloads.
