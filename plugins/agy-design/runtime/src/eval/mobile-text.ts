// Run inside the isolated preview. Only test the author's real text response.
// Enlarging every computed pixel value here would manufacture evidence for fixed type.
export async function measureMobileText() {
  const page = document.documentElement;
  const root = document.getElementById('ag-preview-root')!;
  const visible = (e: Element) => {
    const style = getComputedStyle(e);
    return (
      e.getClientRects().length > 0 &&
      style.visibility !== 'hidden' &&
      style.opacity !== '0' &&
      e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    );
  };
  const samples = Array.from(root.querySelectorAll('*'))
    .filter(
      (e) =>
        visible(e) &&
        !e.closest('[aria-hidden="true"],svg,script,style,noscript') &&
        (Array.from(e.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()) ||
          ((e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement) &&
            (e.value || e.placeholder))),
    )
    .map((e) => ({ e, before: parseFloat(getComputedStyle(e).fontSize) }))
    .filter((x) => x.before > 0);
  const initial = parseFloat(getComputedStyle(page).fontSize);
  const freeze = document.createElement('style');
  freeze.textContent = '*,*::before,*::after{transition:none!important;animation:none!important}';
  document.head.append(freeze);
  page.style.setProperty('font-size', initial * 2 + 'px', 'important');
  page.style.setProperty('--dt-scale', '2');
  await document.fonts.ready;
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  let scaled = 0;
  let first: string | undefined;
  for (const { e, before } of samples) {
    const ratio = parseFloat(getComputedStyle(e).fontSize) / before;
    if (visible(e) && ratio >= 1.95 && ratio <= 2.05) scaled++;
    else first ??= e.closest('[data-ue-id]')?.getAttribute('data-ue-id') ?? e.localName;
  }
  return { sampled: samples.length, scaled, first };
}

// The large-text first screen often ends before the control in question.
// Scroll to it without dispatching an action or changing the prototype's state.
export async function reachMobileControl(id: string) {
  const root = document.getElementById('ag-preview-root')!;
  const nodes = root.querySelectorAll<HTMLElement>('[data-ue-id="' + CSS.escape(id) + '"]');
  const target = nodes[0];
  if (nodes.length !== 1 || !target || target.closest(':disabled,[inert],[aria-disabled=true]')) return false;
  target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  if (!target.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  const r = target.getBoundingClientRect();
  return (
    r.width > 0 &&
    r.height > 0 &&
    target.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
  );
}
