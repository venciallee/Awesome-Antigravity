// Serialized into the editor, offline preview and handoff. A handler may
// replace a button or change its action. Only the next click should see it.
// Keep separate listeners for native ordering and stopImmediatePropagation.
export function bindBoardActions(boardRoot: HTMLElement | Document) {
  const dispatch = new WeakMap<Event, { target: Element; name: string | null }>();
  boardRoot.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
    if (target && boardRoot.contains(target)) {
      dispatch.set(event, { target, name: target.getAttribute('data-action') });
    } else dispatch.delete(event);
  });
  return (name: string, handler: (event: Event, target: Element) => void) => {
    boardRoot.addEventListener('click', event => {
      const action = dispatch.get(event);
      if (action && (name === '*' || action.name === name)) handler(event, action.target);
    });
  };
}

export const actionBinding = 'const onAction = (' + bindBoardActions.toString() + ')(boardRoot);';
