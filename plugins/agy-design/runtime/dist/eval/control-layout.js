                                                      

// Inspect the normal rendered state. Never request stylesheets or mutate the board.
export function inspectLabelInsets() {
  const root = document.getElementById('ag-preview-root') ?? document.body;
  const controls = [...root.querySelectorAll             ('button,[role="button"]')];
  const rules                 = [];
  let loaded = false;
  function collect(list             ) {
    for (const rule of Array.from(list)) {
      if (rules.length >= 2048) return;
      if (rule instanceof CSSStyleRule) {
        const s = rule.style;
        if (
          s.padding ||
          s.paddingInline ||
          s.paddingLeft ||
          s.paddingRight ||
          s.paddingInlineStart ||
          s.paddingInlineEnd
        )
          rules.push(rule);
      } else if (rule instanceof CSSMediaRule) {
        if (matchMedia(rule.conditionText).matches) collect(rule.cssRules);
      } else if (rule instanceof CSSSupportsRule) {
        if (CSS.supports(rule.conditionText)) collect(rule.cssRules);
      } else if (rule.constructor.name === 'CSSLayerBlockRule') collect((rule                   ).cssRules);
    }
  }
  const result                                                                    = [];
  for (const el of controls.slice(0, 256)) {
    // A multi-part control or icon may intentionally use an edge-to-edge layout.
    if (
      el.childElementCount ||
      !(el.textContent ?? '').trim() ||
      !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      continue;
    const cs = getComputedStyle(el);
    if (
      cs.backgroundColor === 'transparent' ||
      cs.backgroundColor === 'rgba(0, 0, 0, 0)' ||
      parseFloat(cs.borderRadius) <= 0
    )
      continue;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    const text = range.getBoundingClientRect();
    if (!text.width || !text.height) continue;
    const gap = Math.min(text.left - rect.left, rect.right - text.right);
    if (gap > 1 || Math.min(parseFloat(cs.paddingLeft), parseFloat(cs.paddingRight)) > 0) continue;
    if (!loaded) {
      loaded = true;
      for (const sheet of Array.from(document.styleSheets)) {
        if (
          sheet.href ||
          sheet.disabled ||
          (sheet.media.mediaText && !matchMedia(sheet.media.mediaText).matches)
        )
          continue;
        try {
          collect(sheet.cssRules);
        } catch {
          /* Inaccessible CSS cannot supply evidence. */
        }
      }
    }
    const insets           = [],
      resets           = [];
    for (const rule of rules) {
      const sel = rule.selectorText;
      if (/:(hover|focus|active|disabled|visited|target)\b/i.test(sel)) continue;
      try {
        if (!el.matches(sel)) continue;
      } catch {
        continue;
      }
      const style = rule.style;
      const sides = [
        style.paddingLeft,
        style.paddingRight,
        style.paddingInlineStart,
        style.paddingInlineEnd,
      ].filter(Boolean);
      if (sides.length < 2) continue;
      if (sides.every((s) => /^0(?:px|rem|em|%)?$/.test(s))) resets.push(sel.slice(0, 96));
      if (sides.every((s) => parseFloat(s) > 0)) insets.push(sel.slice(0, 96));
    }
    if (insets.length && resets.length)
      result.push({
        id: el.dataset.ueId ?? '',
        gap: Math.round(gap * 10) / 10,
        insets: insets.slice(0, 3),
        resets: resets.slice(0, 3),
      });
    if (result.length >= 12) break;
  }
  return result;
}

export function labelFindings(boardId        , rows                                       )                {
  return rows.map((row) => ({
    id: 'CONTROL-LABEL-INSET',
    boardId,
    ueId: row.id,
    layer: 1,
    severity: 'P2',
    category: 'typography',
    message:
      'Button label reaches its background edge (' +
      row.gap +
      'px). Positive padding from ' +
      row.insets.join(', ') +
      ' competes with a reset from ' +
      row.resets.join(', ') +
      '.',
    fixHint:
      'Inspect computed padding. Lower reset specificity with :where() or scope it to the intended controls. Keep deliberate edge alignment.',
  }));
}
