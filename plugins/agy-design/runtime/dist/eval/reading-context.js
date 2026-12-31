                                                        
                                                   
                                                           

// Runs inside the preview. Move only toward the requested text. Never chase
// its labels afterwards: that would manufacture a different reading position.
export async function readInContext(
  lookup                     ,
  bounds                      ,
  expected                                    ,
) {
  const root = document.getElementById('ag-preview-root') ;
  const normalize = (s        ) => s.replace(/\s+/g, ' ').trim();
  const locate = (id        , text        , exact         ) => {
    const node = lookup(root, id);
    if (
      !node ||
      node.closest('[hidden],[inert],[aria-hidden=true]') ||
      !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      return;
    if (exact && normalize(node.innerText) !== normalize(text)) return;
    const scan = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let part = scan.nextNode(); part; part = scan.nextNode()) {
      const el = part.parentElement ;
      const start = part.textContent?.indexOf(text) ?? -1;
      if (start < 0 || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const range = document.createRange();
      range.setStart(part, start);
      range.setEnd(part, start + text.length);
      if (range.getClientRects().length) return { el, range };
    }
  };
  const target = locate(expected.ueId, expected.text, !!expected.exact);
  if (!target) return 'Missing value ' + expected.ueId;
  const tick = () =>
    new Promise      ((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  const delta = (start        , end        , min        , max        ) =>
    end > max ? end - max : start < min ? start - min : 0;
  for (let parent = target.el; parent; parent = parent.parentElement ) {
    const css = getComputedStyle(parent);
    const page = parent === document.scrollingElement;
    const horizontal =
      parent.scrollWidth > parent.clientWidth &&
      (page ? !['hidden', 'clip'].includes(css.overflowX) : ['auto', 'scroll'].includes(css.overflowX));
    const vertical =
      parent.scrollHeight > parent.clientHeight &&
      (page ? !['hidden', 'clip'].includes(css.overflowY) : ['auto', 'scroll'].includes(css.overflowY));
    if (!horizontal && !vertical) continue;
    // Sample each value from the same inline origin, so a previous far-edge
    // capture cannot leave the next value underneath a pinned label.
    if (horizontal && parent.scrollLeft) parent.scrollTo({ left: 0, behavior: 'instant' });
    const b = parent.getBoundingClientRect(),
      r = target.range.getBoundingClientRect();
    const left = page ? 0 : b.left + parent.clientLeft,
      top = page ? 0 : b.top + parent.clientTop;
    const x = horizontal ? delta(r.left, r.right, left, left + parent.clientWidth) : 0;
    const y = vertical ? delta(r.top, r.bottom, top, top + parent.clientHeight) : 0;
    if (x || y)
      parent.scrollBy({
        left: x < 0 ? Math.floor(x) : Math.ceil(x),
        top: y < 0 ? Math.floor(y) : Math.ceil(y),
        behavior: 'instant',
      });
  }
  await tick();
  const clip = bounds(innerWidth, innerHeight);
  for (const item of [expected, ...expected.alongside ]) {
    const text = locate(item.ueId, item.text, item !== expected || !!expected.exact);
    if (!text) return 'Missing or changed label ' + item.ueId;
    const { range, el } = text;
    const boxes = Array.from(range.getClientRects()).filter((r) => r.width > 0);
    const ink = getComputedStyle(el);
    if (
      !boxes.length ||
      ink.color === 'transparent' ||
      ink.color === 'rgba(0, 0, 0, 0)' ||
      ink.webkitTextFillColor === 'rgba(0, 0, 0, 0)'
    )
      return 'No visible text for ' + item.ueId;
    for (const b of boxes) {
      const seen = clip(el, b, true);
      if (
        !seen ||
        b.height < 2 ||
        seen.right - seen.left < b.width - 1 ||
        seen.bottom - seen.top < b.height - 1 ||
        ![0.05, 0.5, 0.95].every((t) =>
          el.contains(document.elementFromPoint(b.left + b.width * t, b.top + b.height / 2)),
        )
      )
        return 'Clipped or covered ' + item.ueId + ' while reading ' + expected.ueId;
    }
  }
  return '';
}
