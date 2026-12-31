// Executed at the authored viewport, before any click or text-size experiment.
// Return bounded visual observations. Never publish labels, CSS text, or asset URLs.
export function renderedStyles() {
  const bounds = document.documentElement;
  const root = document.body;
  const surfaces = new Map 
           
                                                                                                 
   ();
  const spacing = new Map                ();
  const paragraphs = new Map                                                             ();
  const text = new Map 
           
     
                    
                   
                      
                     
                         
                    
                    
     
   ();
  const clean = (s         ) => (s && /^[\w.:-]{1,64}$/.test(s) ? s : undefined);
  const visible = (e         ) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const list = root.querySelectorAll             ('*');
  for (let i = -1; i < Math.min(list.length, 1800); i++) {
    const el = i === -1 ? root : list[i] ;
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
    for (const prop of [
      'paddingTop',
      'paddingBottom',
      'paddingLeft',
      'paddingRight',
      'rowGap',
      'columnGap',
    ]         ) {
      const value = style[prop];
      if (/^[1-9]\d{0,3}(?:\.\d+)?px$/.test(value)) spacing.set(value, (spacing.get(value) ?? 0) + 1);
    }
    if (!Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim())) continue;
    const color = style.color,
      size = style.fontSize,
      weight = style.fontWeight,
      lineHeight = style.lineHeight;
    if (el.localName === 'p' && !el.closest('button,[role=button],nav,pre,code,[inert],[aria-hidden=true]') &&
        size.endsWith('px') && lineHeight.endsWith('px')) {
      const key = size+'/'+lineHeight;
      const pair = paragraphs.get(key);
      if (pair) pair.count++;
      else paragraphs.set(key,{size,lineHeight,count:1});
    }
    const face = style.fontFamily
      .split(',')[0]
      ?.trim()
      .replace(/^["']|["']$/g, '');
    const family = face && /^[\p{L}\d][\p{L}\d _-]{0,79}$/u.test(face) ? face : undefined;
    const key = JSON.stringify([color, size, weight, lineHeight, role, family]);
    const previous = text.get(key);
    if (previous) previous.count++;
    else text.set(key, { color, size, weight, lineHeight, count: 1, role, family });
  }
  const pick =                                             (list     ) =>
    list.sort((a, b) => Number(!!b.role) - Number(!!a.role) || b.count - a.count).slice(0, 10);
  return {
    surfaces: pick([...surfaces.values()]),
    ...(paragraphs.size ? {paragraphs: [...paragraphs.values()].slice(0,6)} : {}),
    type: pick([...text.values()]),
    spacing: [...spacing]
      .filter(([, n]) => n > 1)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([v]) => v),
    truncated: spacing.size > 10 || list.length > 1800 || surfaces.size > 10 || text.size > 10,
  };
}
                                                                  
                                                                                        
  
