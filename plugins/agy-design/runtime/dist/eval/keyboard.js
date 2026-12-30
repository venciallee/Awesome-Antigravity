                                                     
import { isolatePreview } from './action-probes.js';

                            
                     
                    
                    
                  
                          
                      
                         
                  
 

// Runs in the disposable document. Return only the stable IDs of explicitly
// marked controls. Never collect user-provided labels, field contents or URLs.
function readFocus() {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  const rect = el.getBoundingClientRect();
  const modal = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"],dialog:modal'))
    .filter(
      (e) =>
        e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
        e.getClientRects().length &&
        !e.closest('[hidden],[inert],[aria-hidden=true]'),
    )
    .at(-1);
  const hidden =
    !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
    !!el.closest('[inert],[hidden],[aria-hidden=true]') ||
    rect.width < 1 ||
    rect.height < 1 ||
    rect.right <= 0 ||
    rect.bottom <= 0 ||
    rect.top >= innerHeight ||
    rect.left >= innerWidth;
  return {
    hidden,
    escaped: !!modal && !modal.contains(el),
    id: el.hasAttribute('data-keyboard-check') ? el.getAttribute('data-ue-id') : null,
  };
}
export async function keyboardPath(client              , html        )                     {
  await client.navigate('about:blank');
  try {
    await client.setContent(isolatePreview(html));
    const ids = await client.evaluate          (
      `Array.from(document.querySelectorAll('[data-keyboard-check]'),el=>el.getAttribute('data-ue-id')||'')`,
    );
    if (
      !ids.length ||
      ids.length > 16 ||
      ids.some((id) => !/^[\w.:-]{1,128}$/.test(id)) ||
      new Set(ids).size !== ids.length
    )
      throw Error('Mark one to sixteen distinct controls with stable IDs for the keyboard path.');
    const reached = new Set        ();
    let sampled = 0,
      hiddenStops = 0,
      escapedDialog = false,
      reverseSampled = false;
    const step = async (back         ) => {
      for (const type of ['rawKeyDown', 'keyUp'])
        await client.send('Input.dispatchKeyEvent', {
          type,
          key: 'Tab',
          code: 'Tab',
          windowsVirtualKeyCode: 9,
          modifiers: back ? 8 : 0,
        });
      const focus = await client.evaluate                              ('(' + readFocus.toString() + ')()');
      if (!focus) return false;
      sampled++;
      if (focus.escaped) escapedDialog = true;
      if (focus.hidden) hiddenStops++;
      const id = focus.id;
      if (!back && id && ids.includes(id) && !focus.hidden && !focus.escaped) reached.add(id);
      return true;
    };
    let forward = 0;
    for (; forward < 24; forward++) {
      if (!(await step(false)) || reached.size === ids.length) break;
    }
    if (sampled > 1) reverseSampled = await step(true);
    return {
      required: ids,
      reached: [...reached],
      missing: ids.filter((id) => !reached.has(id)),
      sampled,
      hiddenStops,
      escapedDialog,
      reverseSampled,
      capped: forward === 24,
    };
  } finally {
    await client.navigate('about:blank');
  }
}
