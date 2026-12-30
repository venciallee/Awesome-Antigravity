// Executed at the authored viewport, before any click or text-size experiment.
// Return bounded visual observations. Never publish labels, CSS text, or asset URLs.
export function renderedStyles() {
  const bounds = document.documentElement;
  const root = document.body;
  const surfaces = new Map<
    string,
    { fill: string; radius: string; width: number; height: number; count: number; role?: string }
  >();
  const text = new Map<
    string,
    { color: string; size: string; weight: string; lineHeight: string; count: number; role?: string }
  >();
  const clean = (s?: string) => (s && /^[\w.:-]{1,64}$/.test(s) ? s : undefined);
  const visible = (e: Element) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const list = root.querySelectorAll<HTMLElement>('*');
  for (let i = -1; i < Math.min(list.length, 1800); i++) {
    const el = i === -1 ? root : list[i]!;
    if (!(el instanceof HTMLElement) || !visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (
      !r.width ||
      !r.height ||
      r.bottom <= 0 ||
      r.right <= 0 ||
      r.left >= bounds.clientWidth ||
      r.top >= innerHeight
    )
      continue;
    const style = getComputedStyle(el);
    const role = clean(el.dataset.designRole) ?? (el.matches('button,[role=button]') ? 'button' : undefined);
    if (
      style.backgroundImage === 'none' &&
      style.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
      r.width >= 24 &&
      r.height >= 18
    ) {
      const fill = style.backgroundColor,
        radius = style.borderRadius;
      const key = JSON.stringify([fill, radius, role]);
      const previous = surfaces.get(key);
      if (previous) previous.count++;
      else
        surfaces.set(key, {
          fill,
          radius,
          width: Math.round(r.width),
          height: Math.round(r.height),
          count: 1,
          role,
        });
    }
    if (!Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim())) continue;
    const color = style.color,
      size = style.fontSize,
      weight = style.fontWeight,
      lineHeight = style.lineHeight;
    const key = JSON.stringify([color, size, weight, lineHeight, role]);
    const previous = text.get(key);
    if (previous) previous.count++;
    else text.set(key, { color, size, weight, lineHeight, count: 1, role });
  }
  const pick = <T extends { role?: string; count: number }>(list: T[]) =>
    list.sort((a, b) => Number(!!b.role) - Number(!!a.role) || b.count - a.count).slice(0, 10);
  return {
    surfaces: pick([...surfaces.values()]),
    type: pick([...text.values()]),
    truncated: list.length > 1800 || surfaces.size > 10 || text.size > 10,
  };
}
export type ObservedStyles = ReturnType<typeof renderedStyles> & {
  rolePaint?: {role:string;id?:string|undefined;text:boolean;fill:boolean}[];
};
