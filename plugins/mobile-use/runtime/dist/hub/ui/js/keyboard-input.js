// Types on the device with the Mac keyboard while the preview has focus.
// iOS receives real key presses. Composed text, such as Chinese, is inserted whole.
const HID_USAGE = (() => {
  const usages = {
    Enter: 40, Escape: 41, Backspace: 42, Space: 44, Minus: 45, Equal: 46, BracketLeft: 47, BracketRight: 48,
    Backslash: 49, Semicolon: 51, Quote: 52, Backquote: 53, Comma: 54, Period: 55, Slash: 56,
    Home: 74, PageUp: 75, Delete: 76, End: 77, PageDown: 78, ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82,
    ControlLeft: 224, ShiftLeft: 225, AltLeft: 226, MetaLeft: 227, ControlRight: 228, ShiftRight: 229, AltRight: 230, MetaRight: 231,
  };
  for (let i = 0; i < 26; i++) usages['Key' + String.fromCharCode(65 + i)] = 4 + i;
  for (let i = 1; i <= 9; i++) usages['Digit' + i] = 29 + i;
  usages.Digit0 = 39;
  return usages;
})();
const COMMAND_KEY = HID_USAGE.MetaLeft;
/** Command shortcuts that belong to the device. The browser keeps the rest. */
const DEVICE_SHORTCUTS = new Set(['KeyA', 'KeyC', 'KeyX', 'KeyZ']);
/** A device that missed one connection usually has the next one ready by then. */
const LIVE_KEYS_RETRY_MS = 12000;
const NAMED_KEYS = {
  Enter: 'enter', Backspace: 'backspace', Escape: 'escape',
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
};

const keyboardInput = (() => {
  const sink = document.getElementById('keyboard-sink');
  const button = document.getElementById('btn-keyboard');
  /** Lets the Hub tell this page's keys from those of another page. */
  const keyboardId = `${Date.now()}-${Math.random()}`;
  /** Pressed keys, each with the device it went down on. */
  const held = new Map();
  let reportTimer = null;
  let queue = [];
  let sending = false;
  let composing = false;
  // Without a hardware keyboard channel the device takes text instead.
  let textOnly = { deviceId: '', until: 0 };

  const usesText = () => activePlatform === 'android' || (textOnly.deviceId === activeDevice && Date.now() < textOnly.until);
  const asText = (item) => {
    if (item.kind !== 'key') return [item];
    if (!item.down || !item.typed) return [];
    const { target, typed } = item;
    return [NAMED_KEYS[typed] ? { kind: 'named', key: NAMED_KEYS[typed], target } : { kind: 'text', text: typed, target }];
  };

  /** Joins neighbours of the same kind for the same device, so fast typing never piles up requests. */
  const takeBatch = () => {
    const [first, ...rest] = queue;
    const differs = (item) => item.kind !== first.kind || item.target.deviceId !== first.target.deviceId;
    const same = first.kind === 'named' ? 0 : rest.findIndex(differs);
    const batch = queue.slice(0, same === -1 ? queue.length : same + 1).slice(0, 100);
    queue = queue.slice(batch.length);
    return batch;
  };
  const deliver = (batch) => {
    const { kind, target } = batch[0];
    if (kind === 'text') return post('/api/text', { text: batch.map((item) => item.text).join('') }, target);
    if (kind === 'named') return post('/api/key', { key: batch[0].key }, target);
    return post('/api/keys', { keyboardId, events: batch.map(({ usage, down }) => ({ usage, down })) }, target);
  };
  const stopReporting = () => {
    clearInterval(reportTimer);
    reportTimer = null;
  };
  const flush = async () => {
    if (sending) return;
    sending = true;
    try {
      while (queue.length) {
        const batch = takeBatch();
        const response = await deliver(batch);
        if (response.ok) continue;
        if (batch[0].kind === 'key' && response.status === 503) {
          const { deviceId } = batch[0].target;
          textOnly = { deviceId, until: Date.now() + LIVE_KEYS_RETRY_MS };
          held.clear();
          queue = [...batch, ...queue].flatMap((item) => (item.target.deviceId === deviceId ? asText(item) : [item]));
        } else {
          // The Hub has lifted the keys. Another report would press them again.
          stopReporting();
          await reportFailure(response, sdText('输入失败', 'Typing failed'));
        }
      }
    } catch {
      stopReporting();
      queue = [];
      showToast(sdText('输入失败', 'Typing failed'));
    } finally {
      sending = false;
    }
    triggerScreenTick?.();
  };
  const push = (...items) => {
    if (!activeDevice) return;
    const target = currentTarget();
    queue = [...queue, ...items.map((item) => ({ target, ...item }))];
    void flush();
  };
  /** typed: the character or named key, in case the press has to be sent as text. */
  const key = (usage, down, typed = '') => ({ kind: 'key', usage, down, typed });
  /** The Hub keeps other input waiting while keys are down, and lifts them when it hears nothing for three seconds. */
  const reportHeld = () => {
    if (!held.size) return stopReporting();
    if (!sending) push(...[...held].map(([usage, target]) => ({ ...key(usage, true), target })));
    return undefined;
  };
  const releaseAll = () => {
    const ups = [...held].map(([usage, target]) => ({ ...key(usage, false), target }));
    held.clear();
    if (ups.length) push(...ups);
  };
  const takeOver = () => { if (typeof pauseSkyDiveOnTakeover === 'function') pauseSkyDiveOnTakeover(); };
  const insert = (text) => {
    if (!text) return;
    // The text would wait for keys that are down, and their release for the text.
    releaseAll();
    push({ kind: 'text', text });
  };

  const typeAsText = (event) => {
    const named = NAMED_KEYS[event.key];
    if (named) push({ kind: 'named', key: named });
    else if (event.key.length === 1 && !event.ctrlKey) insert(event.key);
    else return;
    event.preventDefault();
  };
  const typeAsKeys = (event) => {
    const usage = HID_USAGE[event.code];
    if (!usage) return;
    event.preventDefault();
    // The device repeats a held key by itself.
    if (event.repeat || held.has(usage)) return;
    held.set(usage, currentTarget());
    reportTimer ??= setInterval(reportHeld, HOLD_REPORT_MS);
    push(key(usage, true, event.key.length === 1 && !event.ctrlKey ? event.key : NAMED_KEYS[event.key] && event.key));
  };

  sink.addEventListener('keydown', (event) => {
    // The Mac input method owns these keys until it commits the text.
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Tab') return;
    takeOver();
    if (event.metaKey || event.key === 'Meta') {
      // macOS never reports the release of a key that goes up while Command is down.
      releaseAll();
      if (event.shiftKey || event.altKey || event.ctrlKey) return;
      if (!DEVICE_SHORTCUTS.has(event.code) || usesText()) return;
      event.preventDefault();
      const usage = HID_USAGE[event.code];
      push(key(COMMAND_KEY, true), key(usage, true), key(usage, false), key(COMMAND_KEY, false));
      return;
    }
    if (usesText()) typeAsText(event);
    else typeAsKeys(event);
  });
  sink.addEventListener('keyup', (event) => {
    const usage = HID_USAGE[event.code];
    const target = held.get(usage);
    if (held.delete(usage)) push({ ...key(usage, false), target });
  });
  sink.addEventListener('compositionstart', () => {
    composing = true;
    releaseAll();
  });
  sink.addEventListener('compositionend', (event) => {
    composing = false;
    sink.value = '';
    insert(event.data);
  });
  // Dictation, the emoji picker and some input methods insert without composing.
  sink.addEventListener('input', () => {
    if (composing) return;
    insert(sink.value);
    sink.value = '';
  });
  sink.addEventListener('paste', (event) => {
    event.preventDefault();
    takeOver();
    insert(event.clipboardData?.getData('text/plain'));
  });
  sink.addEventListener('focus', () => {
    phoneFrame.classList.add('typing');
    button.classList.add('active');
  });
  sink.addEventListener('blur', () => {
    releaseAll();
    composing = false;
    sink.value = '';
    phoneFrame.classList.remove('typing');
    button.classList.remove('active');
  });
  button.addEventListener('click', () => {
    if (!activeDevice) return showToast(t().noDeviceToast);
    keyboardInput.focus();
    return showToast(t().keyboardReady);
  });

  return { focus: () => sink.focus?.({ preventScroll: true }), releaseAll };
})();
