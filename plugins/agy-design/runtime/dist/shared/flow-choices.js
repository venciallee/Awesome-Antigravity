// Browser-only helper used by Play, exported HTML and the isolated journey
// runner. Carry named mock options only. No form values, cookies or storage.
export function createFlowChoices(fragment = '') {
  const word = /^[a-z][a-z0-9_-]{0,31}$/;
  const pair = /^([a-z][a-z0-9_-]{0,31}):([a-z][a-z0-9_-]{0,31})$/;
  const groups = new Map                             ();
  const bound = new WeakSet         ();
  const prefix = '#agy-choice/';
  if (fragment.startsWith(prefix) && fragment.length <= 1100) {
    const [name, ...parts] = fragment.slice(prefix.length).split('/');
    if (name && word.test(name) && parts.length <= 16 && parts.every((x) => pair.test(x))) {
      const values = new Map                ();
      for (const part of parts) {
        const [, key, value] = pair.exec(part) ;
        values.set(key , value );
      }
      if (values.size === parts.length) groups.set(name, values);
    }
  }

  function scope(root         ) {
    const nodes = root.querySelectorAll             ('[data-flow-scope]');
    if (nodes.length !== 1) return;
    const el = nodes[0] ,
      name = el.dataset.flowScope;
    if (name && word.test(name)) return { el, name };
  }

  function mount(root         ) {
    const s = scope(root);
    if (!s) return;
    const { el, name } = s;
    let state = groups.get(name);
    if (!state) {
      state = new Map();
      groups.set(name, state);
    }
    const choices = state;
    function apply() {
      const nodes = el.querySelectorAll             ('[data-flow-choice],[data-flow-when]');
      const available = new Set(Array.from(nodes, (n) => n.dataset.flowWhen));
      const options = new Set(Array.from(nodes, (n) => n.dataset.flowChoice));
      for (const node of nodes) {
        const option = pair.exec(node.dataset.flowChoice ?? '');
        const value = option && choices.get(option[1] );
        if (option && value && options.has(option[1] + ':' + value)) {
          const selected = value === option[2];
          const attr = node.matches('[role=radio]')
            ? 'aria-checked'
            : node.matches('[role=option],[role=tab]')
              ? 'aria-selected'
              : 'aria-pressed';
          if (node.hasAttribute(attr)) node.setAttribute(attr, String(selected));
        }
        const when = pair.exec(node.dataset.flowWhen ?? '');
        if (!when) continue;
        const current = choices.get(when[1] );
        if (current && available.has(when[1] + ':' + current)) node.hidden = when[2] !== current;
      }
      el.dispatchEvent(new CustomEvent('agy:choices', { bubbles: true }));
    }
    apply();
    if (bound.has(el)) return;
    bound.add(el);
    el.addEventListener('click', (event) => {
      const entry =
        event.target instanceof Element ? event.target.closest             ('[data-flow-choice]') : null;
      if (!entry || !el.contains(entry) || entry.closest('[disabled],[aria-disabled=true],[hidden],[inert]'))
        return;
      const option = pair.exec(entry.dataset.flowChoice ?? '');
      if (entry.matches('input,textarea,select,[contenteditable]')) return;
      if (!option || (choices.size >= 16 && !choices.has(option[1] ))) return;
      choices.set(option[1] , option[2] );
      apply();
    });
  }

  function route(root         ) {
    const s = scope(root);
    if (!s) return '';
    const values = groups.get(s.name);
    if (!values?.size) return '';
    return prefix + s.name + '/' + Array.from(values, ([k, v]) => k + ':' + v).join('/');
  }
  return { mount, route };
}
