import type { RawCdpClient } from '../export/cdp.ts';
import type { EvalFinding } from './static-probes.ts';
import { visibleBounds } from './geometry.ts';

// Serialized into the browser. Group by explicit meaning, never by the
// appearance being tested. Do not sample the label or the field value.
export function describeRole(el: HTMLElement) {
  const context = (key: string) => el.closest('[data-' + key + ']')?.getAttribute('data-' + key) || '';
  const role = el.dataset.designRole || '';
  const state = [
    el.dataset.variant,
    context('state'),
    ...['pressed', 'selected', 'checked', 'expanded', 'current', 'invalid'].map((key) =>
      el.getAttribute('aria-' + key),
    ),
    !!el.closest(':disabled,[aria-disabled=true],[inert]'),
    context('surface-mode'),
    context('design-region'),
  ];
  const css = getComputedStyle(el);
  // A bounding box is a layout measurement, not the count of painted pixels.
  const measure = () => {
    if (!role || !el.matches('button,a[href],[role="button"],[role="link"],input[type="submit"]') ||
        el.closest('[hidden],[inert],[aria-hidden="true"],:disabled,[aria-disabled="true"]') ||
        el.matches(':hover,:focus-within,:active')) return;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.left < -0.5 || r.top < -0.5 ||
        r.right > innerWidth+0.5 || r.bottom > innerHeight+0.5 ||
        ![[.5,.5],[.15,.5],[.85,.5],[.5,.15],[.5,.85]].every(([x,y]) =>
          el.contains(document.elementFromPoint(r.left + r.width*x!, r.top + r.height*y!)))) return;
    const channels = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(css.backgroundColor);
    let fill: 'neutral' | 'clear' | 'accent' | 'unknown' = 'unknown';
    let tone: 'light' | 'dark' | 'mid' | 'unknown' = 'unknown';
    if (channels && css.backgroundImage === 'none' && css.opacity === '1' &&
        getComputedStyle(el, '::before').content === 'none' && getComputedStyle(el, '::after').content === 'none') {
      const rgb = channels.slice(1,4).map(Number), alpha = Number(channels[4] ?? 1);
      if (alpha === 0) fill = 'clear';
      else if (alpha >= .95) {
        fill = Math.max(...rgb) - Math.min(...rgb) > 24 ? 'accent' : 'neutral';
        if (fill === 'neutral') tone = Math.min(...rgb) >= 180 ? 'light' : Math.max(...rgb) <= 110 ? 'dark' : 'mid';
      }
    }
    // Intrinsic text can make a compact button wider than half a phone.
    // Check a single line and normal insets without collecting the label.
    const fitsLabel = () => {
      if (r.width <= .45 * innerWidth || r.width >= .70 * innerWidth ||
          el.childElementCount || !el.textContent?.trim() || css.transform !== 'none') return false;
      const width = el.computedStyleMap?.().get('width')?.toString();
      if (!width || !['auto','fit-content','max-content'].includes(width)) return false;
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = range.getClientRects();
      const left = parseFloat(css.paddingLeft), right = parseFloat(css.paddingRight);
      if (rects.length !== 1 || Math.max(left,right) > 2 * parseFloat(css.fontSize)) return false;
      const expected = rects[0]!.width + left + right +
        parseFloat(css.borderLeftWidth) + parseFloat(css.borderRightWidth);
      return Math.abs(r.width-expected) <= 2;
    };
    return {role, variant:el.dataset.variant || '', ueId:el.dataset.ueId?.slice(0,96), fill, tone,
      fitsLabel: fitsLabel(),
      widthPct: Math.round(1000*r.width/innerWidth)/10};
  };
  return {
    role,
    ueId: el.dataset.ueId,
    key: JSON.stringify([role, ...state]),
    emphasis: measure(),
    appearance: {
      color: css.color,
      background: css.backgroundColor,
      radius: css.borderRadius,
      family: css.fontFamily,
      size: css.fontSize,
      weight: css.fontWeight,
    },
  };
}
type Sample = ReturnType<typeof describeRole>;
export type ControlEmphasis = NonNullable<Sample['emphasis']>;
export function roleDifferences(left: Sample['appearance'], right: Sample['appearance']) {
  return (Object.keys(left) as (keyof typeof left)[]).filter((k) => left[k] !== right[k]);
}
export const roleHint =
  'Compare the two controls at this state. Keep a shared binding for equal states. Mark a real status with data-state, and an intentional treatment with data-variant. Do not group by item ID or color.';

// Inspect only visible repetitions of roles in the active direction. Keep
// temporary pointer and focus styles out of the comparison.
function capture(roles: string[], describe: typeof describeRole, bounds: typeof visibleBounds) {
  const root = document.getElementById('ag-preview-root');
  if (!root) return { samples: [], exposed: [] };
  const allowed = new Set(roles);
  const visible = bounds(innerWidth, innerHeight);
  const samples: Sample[] = [];
  const exposed = new Set<string>();
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-design-role]')).slice(0, 512)) {
    const role = el.dataset.designRole;
    if (!role || !allowed.has(role) || el.closest('[hidden],[inert],[aria-hidden=true]')) continue;
    const r = el.getBoundingClientRect();
    const box = visible(el, r, true);
    if (
      !box ||
      !el.contains(document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2))
    )
      continue;
    // Focus changes paint but still proves the role exists. Only credit a
    // complete box, including its edges, in a successful saved frame.
    if (
      r.width >= 2 &&
      r.height >= 2 &&
      box.right - box.left >= r.width - 1 &&
      box.bottom - box.top >= r.height - 1 &&
      [
        [0.5, 0.12],
        [0.5, 0.88],
        [0.12, 0.5],
        [0.88, 0.5],
      ].every(([x, y]) =>
        el.contains(document.elementFromPoint(r.left + x! * r.width, r.top + y! * r.height)),
      )
    )
      exposed.add(role);
    if (!el.matches(':hover,:focus-within,:active')) samples.push(describe(el));
  }
  return { samples, exposed: [...exposed] };
}

export async function checkLiveRoles(
  client: RawCdpClient,
  boardId: string,
  roles: readonly string[],
  image: string,
  findings: EvalFinding[],
) {
  if (!roles.length) return { exposed: [], controls: [] };
  const { samples, exposed } = await client.evaluate<ReturnType<typeof capture>>(
    '(' +
      capture.toString() +
      ')(' +
      JSON.stringify(roles) +
      ',' +
      describeRole.toString() +
      ',' +
      visibleBounds.toString() +
      ')',
  );
  const previous = new Map<string, Sample>();
  for (const item of samples) {
    const first = previous.get(item.key);
    if (!first) {
      previous.set(item.key, item);
      continue;
    }
    const fields = roleDifferences(first.appearance, item.appearance);
    if (!fields.length) continue;
    findings.push({
      id: 'SYSTEM-STATE-ROLE',
      boardId,
      layer: 3,
      severity: 'P2',
      category: 'continuity',
      ueId: item.ueId,
      message:
        item.role +
        ' differs in ' +
        fields.join(', ') +
        ' between ' +
        (first.ueId || 'first instance') +
        ' and ' +
        (item.ueId || 'another instance') +
        ' in ' +
        image +
        '.',
      fixHint: roleHint,
    });
    break;
  }
  const controls = samples.flatMap(s => s.emphasis ? [s.emphasis] : []).slice(0,64);
  return { exposed, controls };
}
