                                                                                

// Serialized into Chromium. Sweep the actual interval endpoints so a narrow
// gap is independent of viewport size, origin and the number of overlapping boxes.
export function unionArea(boxes          )         {
  const events                                                          = [];
  const ys = new Set        ();
  for (const { left, top, right, bottom } of boxes) {
    if (!(right > left && bottom > top) || ![left, top, right, bottom].every(Number.isFinite)) continue;
    ys.add(top);
    ys.add(bottom);
    events.push({ x: left, y0: top, y1: bottom, change: 1 }, { x: right, y0: top, y1: bottom, change: -1 });
  }
  if (!events.length) return 0;
  const y = [...ys].sort((a, b) => a - b);
  const pos = new Map(y.map((v, i) => [v, i]));
  const lengths = new Float64Array(4 * y.length);
  const covers = new Int32Array(4 * y.length);
  function update(index        , left        , right        , from        , to        , delta        ) {
    if (from >= right || to <= left) return;
    if (from <= left && right <= to) covers[index] = covers[index]  + delta;
    else {
      const middle = (left + right) >>> 1;
      update(index * 2, left, middle, from, to, delta);
      update(index * 2 + 1, middle, right, from, to, delta);
    }
    lengths[index] =
      covers[index]  > 0
        ? y[right]  - y[left] 
        : right - left === 1
          ? 0
          : lengths[index * 2]  + lengths[index * 2 + 1] ;
  }
  let area = 0,
    prev = 0;
  for (const e of events.sort((a, b) => a.x - b.x)) {
    area += lengths[1]  * (e.x - prev);
    update(1, 0, y.length - 1, pos.get(e.y0) , pos.get(e.y1) , e.change);
    prev = e.x;
  }
  return area;
}

// Clip in viewport coordinates. A fixed or absolutely positioned child can
// escape ancestor overflow. Stop at those boundaries rather than hiding it.
export function visibleBounds(width        , height        ) {
  const frame = { left: 0, right: width, top: 0, bottom: height };
  const cache = new WeakMap                 ();
  function boundary(el         )         {
    const hit = cache.get(el);
    if (hit) return hit;
    const css = getComputedStyle(el),
      parent = el.parentElement;
    // A display:contents ancestor contributes no clipping or positioning
    // box. Keep traversing to any real scrollport above it.
    if (css.display === 'contents') {
      const inherited = parent ? boundary(parent) : frame;
      cache.set(el, inherited);
      return inherited;
    }
    const prior = parent && !['fixed', 'absolute'].includes(css.position) ? boundary(parent) : frame;
    const box = { ...prior };
    if (css.overflowX !== 'visible' || css.overflowY !== 'visible') {
      const r = el.getBoundingClientRect();
      if (css.overflowX !== 'visible') {
        box.left = Math.max(box.left, r.left);
        box.right = Math.min(box.right, r.right);
      }
      if (css.overflowY !== 'visible') {
        box.top = Math.max(box.top, r.top);
        box.bottom = Math.min(box.bottom, r.bottom);
      }
    }
    cache.set(el, box);
    return box;
  }
  return (el         , rect        , text = false)                => {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
    const clip = text
      ? boundary(el)
      : el.parentElement && !['fixed', 'absolute'].includes(getComputedStyle(el).position)
        ? boundary(el.parentElement)
        : frame;
    const left = Math.max(rect.left, clip.left),
      right = Math.min(rect.right, clip.right),
      top = Math.max(rect.top, clip.top),
      bottom = Math.min(rect.bottom, clip.bottom);
    return left < right && top < bottom ? { left, right, top, bottom } : null;
  };
}
