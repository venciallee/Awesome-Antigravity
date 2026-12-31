import { measureMobileText } from './mobile-text.js';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Serialized into an isolated preview. Limit trials to simple, fully visible
// two-line headings and short list labels. Keep text and selectors in the page.
export function trialWrap(apply                         ) {
  if (!CSS.supports('text-wrap', 'balance')) return;
  const root = document.getElementById('ag-preview-root') ?? document.body;
  const controls = 'button,a[href],input,select,textarea,[role=button],[role=switch],[data-action]';
  const inView = (r         ) => r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 &&
    r.right <= innerWidth + .5 && r.bottom <= innerHeight + .5;
  const lineWidths = (el             ) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const lines = Array.from(range.getClientRects()).filter(r => r.width > 1 && r.height > 2);
    if (lines.length !== 2 || lines[0] .bottom > lines[1] .top + 1) return;
    for (const r of lines) {
      if (!inView(r)) return;
      for (const x of [.1, .5, .9]) {
        const top = document.elementFromPoint(r.x + x*r.width, r.y + r.height/2);
        if (!top || !(el.contains(top) || (top.contains(el) && top.closest(controls)))) return;
      }
    }
    return lines.map(r => Math.round(r.width));
  };
  const frame = (el             ) => {
    const r = el.getBoundingClientRect(), css = getComputedStyle(el);
    return [r.x,r.y,r.width,r.height,css.fontSize,css.lineHeight,css.fontWeight,css.letterSpacing];
  };
  const candidates = [];
  const tags = root.querySelectorAll             ('h1,h2,h3,h4,[role=heading],article *,li *,[role=listitem] *,[data-design-role] *');
  for (const el of Array.from(tags).slice(0,900)) {
    if (el.childNodes.length !== 1 || el.firstChild?.nodeType !== Node.TEXT_NODE ||
        !el.textContent?.trim() || el.textContent.length > 128 || !inView(el.getBoundingClientRect()) ||
        el.closest('[hidden],[aria-hidden=true],[inert],code,pre,svg,[contenteditable],[data-ue-chrome=true]') ||
        !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
    const css=getComputedStyle(el);
    if (!['block','inline-block'].includes(css.display) || css.writingMode !== 'horizontal-tb' ||
        css.whiteSpace !== 'normal' || !['none','uppercase'].includes(css.textTransform) ||
        el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1 ||
        getComputedStyle(el,'::before').content !== 'none' || getComputedStyle(el,'::after').content !== 'none') continue;
    const widths=lineWidths(el);
    if (!widths || widths[0]  < parseFloat(css.fontSize)*3 || widths[1]  > widths[0] *.55) continue;
    const allowBreaks=css.wordBreak==='keep-all' && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(el.textContent);
    candidates.push({el,widths,allowBreaks,kind:el.matches('h1,h2,h3,h4,[role=heading]')?'heading':'label'});
    if (candidates.length===4) break;
  }
  if (!candidates.length) return;
  if (!apply) return candidates.map(c=>({kind:c.kind,before:c.widths}));
  const elements = [...candidates.map(c=>c.el), ...root.querySelectorAll             (controls)];
  if (elements.length>256) return;
  const layout = () => JSON.stringify(elements.map(frame));
  const before = layout(), text = root.innerText;
  for (const {el,allowBreaks} of candidates) {
    const chars = el.textContent ?? '';
    if (apply==='alternative' && allowBreaks && typeof Intl.Segmenter==='function' &&
        /^[\p{Script=Han}]{7,31}$/u.test(chars) && Array.from(chars).length%2===1) {
      // A mathematically even break can split a phrase. Offer the opposite
      // split only at a word boundary and keep the original characters.
      const words=Array.from(new Intl.Segmenter('zh',{granularity:'word'}).segment(chars));
      const split=Array.from(chars).slice(0,Math.floor(Array.from(chars).length/2)).join('').length;
      if (words.some(w=>w.index===split)) {
        el.replaceChildren(chars.slice(0,split),document.createElement('wbr'),chars.slice(split));
        continue;
      }
    }
    if (allowBreaks) el.style.setProperty('word-break','normal','important');
    el.style.setProperty('text-wrap','balance','important');
  }
  if (root.innerText !== text || layout() !== before) return;
  const differences = [];
  for (const c of candidates) {
    const after = lineWidths(c.el);
    if (!after || c.el.scrollWidth > c.el.clientWidth+1 || c.el.scrollHeight > c.el.clientHeight+1) return;
    const delta=(w         )=>Math.abs(w[0] -w[1] );
    if (delta(after)>delta(c.widths)) return;
    if (delta(after)<delta(c.widths)-2) differences.push({kind:c.kind,before:c.widths,after,normalBreaks:c.allowBreaks});
  }
  return differences.length ? differences : undefined;
}

export async function lineStudy(
  client                                         , id       , html       , output       , textScale=1,
) {
  const run=(apply                      )=>client.evaluate                              (
    '('+trialWrap.toString()+')('+JSON.stringify(apply)+')',
  );
  await client.navigate('about:blank');
  try {
    await client.setContent(html);
    if (textScale===2) {
      const sample=await client.evaluate                                               (
        '('+measureMobileText.toString()+')()',
      );
      if (!sample.sampled || sample.sampled!==sample.scaled) return;
    }
    const width=await client.evaluate        ('innerWidth');
    const initial=await run(false);
    if (!initial?.length) return;
    const before=await client.screenshot({format:'png'});
    const changes=await run(true);
    if (!changes?.length || !changes.every(c => 'after' in c && initial.some(a=>
      a.kind===c.kind && a.before[0]===c.before[0] && a.before[1]===c.before[1]))) return;
    const after=await client.screenshot({format:'png'});
    if (before.equals(after)) return;
    const frames=[before,after];
    if (changes.some(change=>'normalBreaks' in change && change.normalBreaks)) {
      // Compare against the very same pixels. Reject animated or changing
      // content rather than presenting unrelated changes as typography.
      await client.navigate('about:blank');
      await client.setContent(html);
      if (textScale===2) await client.evaluate('('+measureMobileText.toString()+')()');
      if (before.equals(await client.screenshot({format:'png'}))) {
        const alternative=await run('alternative');
        if (alternative?.some((c,i)=>'after' in c && JSON.stringify(c)!==JSON.stringify(changes[i]))) {
          const third=await client.screenshot({format:'png'});
          if (!before.equals(third) && !after.equals(third)) frames.push(third);
        }
      }
    }
    mkdirSync(join(output,'studies'),{recursive:true});
    const images=frames.map((bytes,index)=>{
      const file='studies/'+id.replace(/[^a-zA-Z0-9_-]/g,'-')+'-wrap-'+index+'.png';
      writeFileSync(join(output,file),bytes);
      return {file,sha256:createHash('sha256').update(bytes).digest('hex')};
    });
    return {width,textScale,changes,images};
  } finally {
    await client.navigate('about:blank');
  }
}
