                                                   

// Compare visible marks with their controls and neighbouring copy. Browser
// geometry only. SVG viewports can contain padding, so report them as boxes.
export function actionSpacing(bounds                      ) {
  const root = document.getElementById('ag-preview-root') ?? document.body;
  const control = 'button,a[href],[role="button"]';
  const visible = bounds(innerWidth, innerHeight);
  const box = (el         ) => {
    const r = el.getBoundingClientRect(),
      b = visible(el, r);
    if (!b || b.right - b.left < r.width - 1 || b.bottom - b.top < r.height - 1) return;
    return r;
  };
  const mark = (el         ) => {
    if (!el.matches(control) || el.closest('[hidden],[inert],[aria-hidden=true]')) return;
    const images = el.querySelectorAll('svg,img');
    if (
      images.length !== 1 ||
      Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim()) ||
      Array.from(el.querySelectorAll             ('span,div,b,strong,small')).some((e) => e.innerText?.trim())
    )
      return;
    const button = box(el),
      icon = box(images[0] );
    if (!button || !icon || icon.left < button.left - 1 || icon.right > button.right + 1) return;
    return { button, icon, x: icon.left + icon.width / 2, y: icon.top + icon.height / 2 };
  };
  const num = (n        ) => Math.round(n * 10) / 10;
  const groups = [],
    tails = [];
  const seen = new Set         ();
  for (const el of Array.from(root.querySelectorAll             (control)).slice(0, 256)) {
    const parent = el.parentElement;
    if (!parent) continue;
    const list = Array.from(el.children);
    // A flex-wrapped trailing icon alone on its line after one or more
    // rendered fields. A deliberately stacked label + icon is out of scope.
    if (tails.length < 4 && list.length >= 2 && list.length <= 12 && box(el)) {
      const style = getComputedStyle(el),
        end = list.at(-1) ;
      if (
        style.display.includes('flex') &&
        style.flexDirection === 'row' &&
        style.flexWrap === 'wrap' &&
        end.matches('svg,img,span,i') &&
        !end.textContent?.trim() &&
        (end.matches('svg,img') || end.querySelector('svg,img'))
      ) {
        const b = box(end),
          prior = list.slice(0, -1).map(box);
        if (
          b &&
          prior.every((p) => p && p.bottom <= b.top + 1) &&
          list.slice(0, -1).some((e) => e.textContent?.trim())
        ) {
          tails.push({
            control: (el.dataset.ueId || el.localName).slice(0, 96),
            width: num(el.getBoundingClientRect().width),
            tailWidth: num(b.width),
          });
        }
      }
    }
    if (
      groups.length >= 4 ||
      seen.has(parent) ||
      parent.childElementCount < 3 ||
      parent.childElementCount > 14
    )
      continue;
    seen.add(parent);
    const items = Array.from(parent.children).filter((e) => e.getClientRects().length);
    const controls = items.filter((e) => e.matches(control));
    if (controls.length < 3 || controls.length > 10 || controls.some((e, i) => e !== items[i])) continue;
    const icons = controls.map(mark).filter((m) => m !== undefined);
    if (icons.length !== controls.length || icons.some((m) => Math.abs(m.y - icons[0] .y) > 2)) continue;
    icons.sort((a, b) => a.x - b.x);
    if (icons.some((m, i) => i && m.button.left < icons[i - 1] .button.right - 1)) continue;
    const label = items[controls.length];
    let labelGap;
    if (label && !label.querySelector(control) && label.textContent?.trim() && box(label)) {
      const range = document.createRange();
      range.selectNodeContents(label);
      const b = range.getBoundingClientRect();
      const left = icons[0] .icon,
        right = icons.at(-1) .icon;
      if (
        b.width &&
        b.top < left.bottom &&
        b.bottom > left.top &&
        (b.left >= right.right || b.right <= left.left)
      )
        labelGap = num(Math.max(b.left - right.right, left.left - b.right));
    }
    groups.push({
      group: (parent.dataset.ueId || parent.localName).slice(0, 96),
      span: num(icons.at(-1) .x - icons[0] .x),
      buttons: icons.map((m) => num(m.button.width)),
      icons: icons.map((m) => num(m.icon.width)),
      gaps: icons.slice(1).map((m, i) => num(m.icon.left - icons[i] .icon.right)),
      labelGap,
    });
  }
  return { groups, tails };
}
