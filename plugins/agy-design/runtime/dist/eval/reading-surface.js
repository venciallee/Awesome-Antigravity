// A child can fit its own box yet lose the end of a line to a clipping ancestor.
// Inspect real line fragments. Don't report text inside a deliberate clamp or
// an independently scrollable specimen as if it were missing from the page.
export function findCutLine(root             ) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const styles = new Map                              ();
  function style(el         ) {
    const s = styles.get(el) ?? getComputedStyle(el);
    styles.set(el, s);
    return s;
  }
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (
      !el ||
      !(el instanceof HTMLElement) ||
      !n.textContent?.trim() ||
      el.closest(
        'svg,style,script,textarea,pre,[aria-hidden=true],[data-eval-ignore="all"],[data-eval-ignore~="clip"]',
      ) ||
      !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      continue;
    let rects                         ;
    for (let a                     = el; a && a !== root; a = a.parentElement) {
      const s = style(a);
      if (
        s.overflowX === 'auto' ||
        s.overflowX === 'scroll' ||
        s.textOverflow === 'ellipsis' ||
        (s.webkitLineClamp && s.webkitLineClamp !== 'none')
      )
        break;
      if (s.overflowX !== 'clip' && s.overflowX !== 'hidden') continue;
      const b = a.getBoundingClientRect();
      if (b.width < 2 || b.height < 2) continue;
      if (!rects) {
        const range = document.createRange();
        range.selectNodeContents(n);
        rects = range.getClientRects();
      }
      for (const r of rects) {
        if (
          r.width < 2 ||
          r.height < 2 ||
          r.bottom <= b.top ||
          r.top >= b.bottom ||
          r.left >= b.right ||
          r.right <= b.left
        )
          continue;
        const cut = Math.max(b.left - r.left, r.right - b.right);
        if (cut <= 2) continue;
        return {
          ueId: el.closest             ('[data-ue-id]')?.dataset.ueId?.slice(0, 100),
          container: a.dataset.ueId?.slice(0, 100) ?? a.localName,
          pixels: Math.round(cut),
          top: Math.round(scrollY + r.top),
        };
      }
    }
  }
  return null;
}
