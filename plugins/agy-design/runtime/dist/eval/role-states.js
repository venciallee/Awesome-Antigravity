                                                     
                                                      
import { visibleBounds } from './geometry.js';

// Serialized into the browser. Group by explicit meaning, never by the
// appearance being tested. Do not sample the label or the field value.
export function describeRole(el             ) {
  const context = (key        ) => el.closest('[data-' + key + ']')?.getAttribute('data-' + key) || '';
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
  return {
    role,
    ueId: el.dataset.ueId,
    key: JSON.stringify([role, ...state]),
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
                                              
export function roleDifferences(left                      , right                      ) {
  return (Object.keys(left)                         ).filter((k) => left[k] !== right[k]);
}
export const roleHint =
  'Compare the two controls at this state. Keep a shared binding for equal states. Mark a real status with data-state, and an intentional treatment with data-variant. Do not group by item ID or color.';

// Inspect only visible repetitions of roles in the active direction. Keep
// temporary pointer and focus styles out of the comparison.
function capture(roles          , describe                     , bounds                      ) {
  const root = document.getElementById('ag-preview-root');
  if (!root) return { samples: [], exposed: [] };
  const allowed = new Set(roles);
  const visible = bounds(innerWidth, innerHeight);
  const samples           = [];
  const exposed = new Set        ();
  for (const el of Array.from(root.querySelectorAll             ('[data-design-role]')).slice(0, 512)) {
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
        el.contains(document.elementFromPoint(r.left + x  * r.width, r.top + y  * r.height)),
      )
    )
      exposed.add(role);
    if (!el.matches(':hover,:focus-within,:active')) samples.push(describe(el));
  }
  return { samples, exposed: [...exposed] };
}

export async function checkLiveRoles(
  client              ,
  boardId        ,
  roles                   ,
  image        ,
  findings               ,
) {
  if (!roles.length) return [];
  const { samples, exposed } = await client.evaluate                            (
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
  const previous = new Map                ();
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
  return exposed;
}
