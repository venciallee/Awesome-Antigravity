// Measured in the authored viewport. A taller row is a review cue, never
// a failing check. Count painted lines without returning the text or URLs.
export function measureRows(bounds: typeof import('./geometry.ts').visibleBounds) {
  const visible = bounds(innerWidth, innerHeight);
  const root = document.getElementById('ag-preview-root') ?? document.body;
  const clean = (s?: string) => s && /^[\w.:-]{1,72}$/.test(s) ? s : undefined;
  const round = (n: number) => Math.round(n * 10) / 10;
  const candidates = root.querySelectorAll<HTMLElement>('[data-design-role],article,li,[role=listitem]');
  const groups = new Map<Element, Map<string, HTMLElement[]>>();
  for (const row of Array.from(candidates).slice(0, 384)) {
    const parent = row.parentElement;
    if (!parent || row.closest('[hidden],[inert],[aria-hidden=true],[data-ue-chrome=true]')) continue;
    const role = row.dataset.designRole === undefined ? row.localName : clean(row.dataset.designRole);
    if (!role || !row.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
    const box = row.getBoundingClientRect();
    if (box.width < 120 || box.height < 16 || box.top < -1 || box.bottom > innerHeight + 1) continue;
    const clipped = visible(row, box);
    if (!clipped || clipped.right-clipped.left < box.width-1 || clipped.bottom-clipped.top < box.height-1) continue;
    const peers = groups.get(parent) ?? new Map<string, HTMLElement[]>();
    groups.set(parent, peers);
    const list = peers.get(role) ?? [];
    list.push(row);
    peers.set(role, list);
  }

  function sample(row: HTMLElement) {
    const box = row.getBoundingClientRect();
    const selector = 'button,a[href],[role=button],[role=switch],input';
    const controls = Array.from(row.querySelectorAll<HTMLElement>(selector)).slice(0,12);
    const rtl = getComputedStyle(row).direction === 'rtl';
    function atEnd(el: Element, owner: Element) {
      const r = el.getBoundingClientRect();
      const gap = rtl ? r.left-box.left : box.right-r.right;
      const clip = visible(el,r);
      return r.width >= 10 && r.width < box.width*.5 && r.height >= 10 &&
        gap >= -1 && gap < box.width*.2 && clip &&
        clip.right-clip.left >= r.width-1 && clip.bottom-clip.top >= r.height-1 &&
        owner.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    }
    const trailing = controls.filter(el =>
      !el.closest('[aria-hidden=true],[hidden],[inert]') && atEnd(el,el));
    if (trailing.length > 1) return;
    let action: Element | undefined = trailing[0];
    // A whole-row button often ends in a switch track or decorative arrow.
    // Count its visual width separately from the much larger hit area.
    if (!action) {
      const owner = row.matches(selector) ? row : controls.length===1 ? controls[0] : undefined;
      if (!owner || owner.getBoundingClientRect().width < box.width*.75) return;
      const end = owner.lastElementChild;
      if (end?.getAttribute('aria-hidden') === 'true' && atEnd(end,owner)) action=end;
      else if (!owner.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2))) return;
    }
    const button=action?.getBoundingClientRect();
    // The target, a nested painted capsule and the label can all have
    // different dimensions. Report a solid fill box only when observable.
    function fillHeight(owner:Element) {
      for (const surface of [owner, owner.childElementCount===1 ? owner.firstElementChild : null]) {
        if (!surface || !surface.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
        const css=getComputedStyle(surface);
        if (css.backgroundImage!=='none' || css.transform!=='none' || css.display==='inline') return;
        if (['transparent','rgba(0, 0, 0, 0)'].includes(css.backgroundColor)) continue;
        const rect=surface.getBoundingClientRect();
        const clip=visible(surface,rect);
        if (!clip || clip.bottom-clip.top < rect.height-1) return;
        let height=rect.height;
        if (!['content-box','padding-box','border-box'].includes(css.backgroundClip)) return;
        if (css.backgroundClip!=='border-box')
          height-=parseFloat(css.borderTopWidth)+parseFloat(css.borderBottomWidth);
        if (css.backgroundClip==='content-box')
          height-=parseFloat(css.paddingTop)+parseFloat(css.paddingBottom);
        if(height>0) return round(height);
      }
    }
    const walker=document.createTreeWalker(row,NodeFilter.SHOW_TEXT);
    const fragments:{top:number;bottom:number}[]=[];
    let textLeft=Infinity, textRight=-Infinity, shortTail=false;
    for (let n=walker.nextNode(),i=0; n; n=walker.nextNode()) {
      if (++i>64) return;
      const el=n.parentElement;
      if (!el || !n.textContent?.trim() || action?.contains(el) ||
          el.closest('svg,style,script,[aria-hidden=true],[hidden],[inert]')) continue;
      const range=document.createRange();
      range.selectNodeContents(n);
      const rects=range.getClientRects();
      for (const r of rects) {
        if (r.width < 2 || r.height < 3) continue;
        const hit=visible(el,r,true);
        if (!hit || hit.right-hit.left<2 || hit.bottom-hit.top<3) continue;
        const top = document.elementFromPoint((hit.left+hit.right)/2,(hit.top+hit.bottom)/2);
        if (!top || !(el.contains(top) || (row.contains(top) && top.contains(el)))) continue;
        if (button && (rtl ? hit.left < button.right-1 : hit.right > button.left+1)) return;
        if (!shortTail && rects.length>1 && r===rects[rects.length-1]) {
          const prev=rects[rects.length-2]!;
          const em=parseFloat(getComputedStyle(el).fontSize);
          shortTail = prev.bottom<=r.top+1 && prev.width>em*5 && r.width<=em*1.25;
        }
        textLeft=Math.min(textLeft,hit.left);
        textRight=Math.max(textRight,hit.right);
        fragments.push({top:hit.top,bottom:hit.bottom});
        if (fragments.length>64) return;
      }
    }
    if (!fragments.length) return;
    const lines:{top:number;bottom:number}[]=[];
    for (const r of fragments.sort((a,b)=>a.top-b.top)) {
      const last=lines.at(-1);
      if (last && Math.min(r.bottom,last.bottom)-r.top >= .5*Math.min(r.bottom-r.top,last.bottom-last.top)) {
        last.bottom=Math.max(last.bottom,r.bottom);
      } else lines.push(r);
    }
    const space=button ? rtl ? textRight-button.right : button.left-textLeft : undefined;
    return {id:clean(row.dataset.ueId),height:round(box.height),lines:lines.length,
      treatment:trailing.length ? 'control' : button ? 'indicator' : 'row',
      actionWidth:button ? round(button.width) : 0,
      ...(trailing.length && button && action ? {actionHeight:round(button.height),fillHeight:fillHeight(action)} : {}),
      textToAction:space===undefined ? undefined : round(space),
      ...(shortTail ? {shortTail:true} : {})};
  }

  const results=[];
  for (const [parent,peers] of groups) {
    for (const [role, elements] of peers) {
      if (elements.length < 2) continue;
      const rows=elements.slice(0,8).map(e=>({el:e,box:e.getBoundingClientRect()})).sort((a,b)=>a.box.top-b.box.top);
      const first=rows[0]!.box;
      if (rows.some(({box},i)=>Math.abs(first.left-box.left)>2 || Math.abs(first.width-box.width)>2 ||
          (i>0 && rows[i-1]!.box.bottom>box.top+1))) continue;
      const measures=rows.flatMap(({el})=>sample(el) ?? []);
      if (measures.length<2) continue;
      results.push({role,group:clean((parent as HTMLElement).dataset?.ueId),rows:measures});
      if (results.length===4) return results;
    }
  }
  return results;
}
