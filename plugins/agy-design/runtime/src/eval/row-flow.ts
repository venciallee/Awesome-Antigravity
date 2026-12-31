import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RawCdpClient } from '../export/cdp.ts';
import { measureMobileText } from './mobile-text.ts';

// Inspect only a repeated group with a text control followed by a separate
// action. The model owns the hierarchy; do not rewrite arbitrary rows.
function pairGeometry(role: string) {
  const root = document.getElementById('ag-preview-root')!;
  const items = Array.from(root.querySelectorAll<HTMLElement>('[data-design-role]')).filter(
    (el) => el.dataset.designRole === role,
  );
  const parent = items[0]?.parentElement;
  const id = parent?.dataset.ueId;
  if (
    !parent ||
    !id ||
    items.length < 2 ||
    items.length > 32 ||
    Array.from(root.querySelectorAll<HTMLElement>('[data-ue-id]')).filter((el) => el.dataset.ueId === id)
      .length !== 1
  )
    return;
  const rows = [];
  const controls = 'button,a[href],[role=button]';
  for (const item of items) {
    const pair = item.firstElementChild;
    if (
      item.parentElement !== parent ||
      !pair ||
      pair.children.length !== 2 ||
      !getComputedStyle(pair).display.includes('flex') ||
      !item.getClientRects().length
    )
      return;
    const [a, b] = Array.from(pair.children);
    if (
      !(a instanceof HTMLElement) ||
      !(b instanceof HTMLElement) ||
      !a.matches(controls) ||
      !b.matches(controls) ||
      !a.innerText.trim() ||
      !b.innerText.trim() ||
      !a.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
      !b.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      return;
    const x = a.getBoundingClientRect(),
      y = b.getBoundingClientRect();
    const conflict =
      x.left < y.right - 1 && x.right > y.left + 1 && x.top < y.bottom - 1 && x.bottom > y.top + 1;
    if (conflict || Math.min(x.width, x.height, y.width, y.height) <= 0) return;
    const nodes = [a, b, ...Array.from(pair.querySelectorAll<HTMLElement>('*'))];
    if (nodes.length > 128) return;
    const text = nodes.filter(
      (el) =>
        el instanceof HTMLElement &&
        Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim()),
    );
    const clipped = text.filter(
      (el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1,
    );
    rows.push({
      copy: text.map((el) => [el.innerText, getComputedStyle(el).fontSize]),
      clipped: clipped.length,
      height: item.offsetHeight,
      stacked: y.top >= x.bottom - 1,
      action: [y.width, y.height],
      leading: [x.width, x.height],
    });
  }
  return { id, rows, overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth) };
}
const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
export function rowFlowCss(parent: string, role: string) {
  if (![parent, role].every((s) => typeof s === 'string' && /^[\w.:-]{1,96}$/.test(s)))
    throw Error('Invalid group identity');
  const pair = '[data-ue-id="' + parent + '"] > [data-design-role="' + role + '"] > :first-child';
  return (
    [
      pair + ' { flex-flow: row wrap; align-items: center; }',
      pair + ' > :first-child { flex: 1 1 min-content; align-items: center; }',
      pair + ' > :first-child * { overflow-wrap: break-word; }',
      pair + ' > :last-child { margin-inline-start: auto; align-self: center; }',
    ].join('\n') + '\n'
  );
}

export async function tryRowFlow(
  client: RawCdpClient,
  html: string,
  dir: string,
  prefix: string,
  role: string,
  low: number,
  high: number,
  max: number,
) {
  const sample = () =>
    client.evaluate<ReturnType<typeof pairGeometry>>(
      '(' + pairGeometry.toString() + ')(' + JSON.stringify(role) + ')',
    );
  const settle = () =>
    client.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
  const sizes = [...new Set([low, high, 320, max])].map((width) => ({ width, double: false }));
  sizes.push({ width: 320, double: true });
  let css = '',
    photo: Buffer | undefined,
    original: Buffer | undefined;
  const changes = [];
  for (const { width, double } of sizes) {
    await client.navigate('about:blank');
    await client.setViewport(width, 740);
    await client.setContent(html);
    await client.evaluate('document.fonts.ready.then(()=>true)');
    if (double) {
      const labels = await client.evaluate<Awaited<ReturnType<typeof measureMobileText>>>(
        '(' + measureMobileText.toString() + ')()',
      );
      if (!labels.sampled || labels.scaled !== labels.sampled) return;
    }
    await settle();
    const before = await sample();
    if (!before || before.overflow > 1) return;
    const rule = rowFlowCss(before.id, role);
    if (css && rule !== css) return;
    css = rule;
    if (width === low && !double) original = await client.screenshot();
    await client.evaluate(
      '(()=>{const s=document.createElement("style");s.textContent=' +
        JSON.stringify(css) +
        ';document.head.append(s);return true})()',
    );
    await settle();
    const after = await sample();
    if (!after || after.id !== before.id || after.rows.length !== before.rows.length || after.overflow > 1)
      return;
    let gained = 0,
      shorter = 0;
    for (const [i, a] of before.rows.entries()) {
      const b = after.rows[i]!;
      if (
        digest(JSON.stringify(a.copy)) !== digest(JSON.stringify(b.copy)) ||
        b.clipped > a.clipped ||
        b.height > a.height + 1 ||
        b.action.some((n, j) => n < a.action[j]! - 1) ||
        b.leading.some((n, j) => n < Math.min(a.leading[j]!, a.action[j]!) - 1)
      )
        return;
      if (a.stacked && !b.stacked && a.height > b.height + 1) shorter++;
      gained += a.height - b.height;
    }
    if (width === low && !double) {
      if (shorter < 2 || gained <= 0) return;
      photo = await client.screenshot();
    }
    changes.push({
      width,
      textScale: double ? 2 : 1,
      gained,
      shorter,
      heights: after.rows.map((r) => r.height),
    });
  }
  if (!photo || !original || original.equals(photo)) return;
  const cssFile = 'studies/' + prefix + '-flow.css';
  writeFileSync(join(dir, cssFile), css);
  const frames = [original, photo].map((bytes, i) => {
    const file = 'studies/' + prefix + '-flow-' + i + '.png';
    writeFileSync(join(dir, file), bytes);
    return { file, sha256: digest(bytes) };
  });
  return { cssFile, cssHash: digest(css), changes, frames };
}
