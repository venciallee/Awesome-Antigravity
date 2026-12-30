// Embedded in the browser controller and probes. Do not infer a component
// from an ID suffix alone. Only an actual expanded instance is in scope.
export function localElement(root         , id        )                     {
  if (typeof id !== 'string' || !id) return null;
  const all = Array.from(root.querySelectorAll             ('[data-ue-id]'));
  const exact = all.filter((el) => el.dataset.ueId === id);
  if (exact.length) return exact.length === 1 ? exact[0]  : null;
  if (!/^[\w.-]+$/.test(id)) return null;
  // A fragment may render multiple top-level siblings. Only its first root
  // carries provenance, so use the registered instance rather than ancestry.
  const suffix = '::' + id;
  const instances = new Set(
    Array.from(
      root.querySelectorAll             ('[data-ag-part-instance]'),
      (el) => el.dataset.agPartInstance,
    ),
  );
  const found = all.filter((el) => {
    const name = el.dataset.ueId;
    if (!name?.endsWith(suffix)) return false;
    const path = name.slice(0, -suffix.length);
    return instances.has(path) || instances.has(path.split('::')[0]);
  });
  return found.length === 1 ? found[0]  : null;
}
