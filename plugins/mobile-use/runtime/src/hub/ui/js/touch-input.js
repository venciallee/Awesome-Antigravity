// Turns the pointer and wheel into one continuous finger on the device.
const TAP_SLOP_PX = 12;
const DRAG_START_PX = 6;
const WHEEL_IDLE_MS = 90;
/** The Hub lifts a finger or key it has not heard of for three seconds, in case its page is gone. */
const HOLD_REPORT_MS = 1000;
/** A scroll view ignores the first points of a drag, so the virtual finger adds them. */
const SCROLL_SLOP_POINTS = 10;
const WHEEL_EDGE = 0.06;

const fingerEl = document.getElementById('finger');

/** The device that input is meant for. Queued input keeps it when the preview moves on. */
function currentTarget() {
  return { platform: devicePlatform(), deviceId: activeDevice };
}

function post(path, body, target = currentTarget()) {
  return hubFetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...target, ...body }),
  });
}

/** Lifts whatever still touches the device. A picture that goes away never sees its pointerup. */
let endPreviewTouch = () => {};

/** The id keeps another page's moves out of this gesture. */
function newGesture() {
  return { ok: true, isDown: false, id: `${Date.now()}-${Math.random()}`, target: currentTarget() };
}

/** Sends one gesture at a time, in order. While a request is out, moves merge into the newest. */
function createTouchChannel(afterMove) {
  let chain = Promise.resolve();
  let pendingMove = null;
  let gesture = newGesture();
  return {
    get gesture() { return gesture; },
    begin() {
      // The finger would wait in the Hub for keys that are down.
      keyboardInput.releaseAll();
      gesture = newGesture();
      return gesture;
    },
    send(phase, x, y) {
      const current = gesture;
      if (phase === 'move' && pendingMove && pendingMove.gesture === current) {
        pendingMove.x = x;
        pendingMove.y = y;
        return chain;
      }
      const event = { gesture: current, x, y };
      pendingMove = phase === 'move' ? event : null;
      chain = chain.then(async () => {
        if (pendingMove === event) pendingMove = null;
        // Other input waits for this finger, so it is lifted even after a failed move.
        if (!current.ok && (phase === 'move' || !current.isDown)) return;
        try {
          const response = await post('/api/touch', { gestureId: current.id, phase, x: event.x, y: event.y }, current.target);
          if (phase === 'down') current.isDown = response.ok;
          if (!response.ok) {
            current.ok = false;
            current.canFallback = phase === 'down' && response.status === 503;
          }
          if (phase === 'move') afterMove?.();
        } catch {
          current.ok = false;
        }
      });
      return chain;
    },
  };
}

/** Maps a client position to the picture, ignoring any letterboxing. */
function pictureBox(mediaEl, dims) {
  const rect = mediaEl.getBoundingClientRect();
  let { left, top, width, height } = rect;
  if (dims.width > 0 && dims.height > 0 && width > 0 && height > 0) {
    const mediaAspect = dims.width / dims.height;
    if (width / height > mediaAspect) {
      width = height * mediaAspect;
      left += (rect.width - width) / 2;
    } else {
      height = width / mediaAspect;
      top += (rect.height - height) / 2;
    }
  }
  return { left, top, width: Math.max(1, width), height: Math.max(1, height) };
}
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
function pointIn(box, clientX, clientY) {
  return {
    x: clamp((clientX - box.left) / box.width, 0, 1),
    y: clamp((clientY - box.top) / box.height, 0, 1),
  };
}

function showFinger(point) {
  const { clientWidth: width = 0, clientHeight: height = 0 } = fingerEl.parentElement || {};
  fingerEl.style.transform = `translate(${point.x * width}px, ${point.y * height}px)`;
  fingerEl.classList.add('down');
}

async function reportFailure(response, fallbackMessage) {
  const error = await response.json().catch(() => ({}));
  showToast(error.error || fallbackMessage);
}

/** One finger for the mouse: down on press, live moves, up on release. */
function bindPointer(mediaEl, getBox, touch, afterAction) {
  // Emulator taps take a faster path, so a live drag begins only once the pointer moves.
  const pressIsLive = activePlatform === 'ios';
  const canDragLive = pressIsLive || /^emulator-\d+$/.test(activeDevice);
  const settle = canDragLive && !pressIsLive ? 0 : 90;
  let start = null;
  let live = false;
  let held = null;
  let holdTimer = null;
  const release = () => {
    start = null;
    clearInterval(holdTimer);
    fingerEl.classList.remove('down');
  };

  mediaEl.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    if (typeof pauseSkyDiveOnTakeover === 'function') pauseSkyDiveOnTakeover();
    keyboardInput.focus();
    const point = pointIn(getBox(), event.clientX, event.clientY);
    start = { ...point, clientX: event.clientX, clientY: event.clientY, at: Date.now() };
    touch.begin();
    live = pressIsLive;
    if (live) touch.send('down', point.x, point.y);
    showFinger(point);
    held = point;
    clearInterval(holdTimer);
    holdTimer = setInterval(() => { if (live && touch.gesture.ok) touch.send('move', held.x, held.y); }, HOLD_REPORT_MS);
    try { mediaEl.setPointerCapture(event.pointerId); } catch {}
  });
  mediaEl.addEventListener('pointermove', (event) => {
    if (!start) return;
    const point = pointIn(getBox(), event.clientX, event.clientY);
    showFinger(point);
    held = point;
    if (!canDragLive || !touch.gesture.ok) return;
    if (!live) {
      if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < DRAG_START_PX) return;
      live = true;
      touch.send('down', start.x, start.y);
    }
    touch.send('move', point.x, point.y);
  });
  const cancel = () => {
    if (start && live) touch.send('cancel', start.x, start.y);
    release();
  };
  mediaEl.addEventListener('pointercancel', cancel);
  mediaEl.addEventListener('pointerup', async (event) => {
    if (!start) return;
    const from = start;
    release();
    try { mediaEl.releasePointerCapture(event.pointerId); } catch {}
    const to = pointIn(getBox(), event.clientX, event.clientY);
    if (live) {
      const { gesture } = touch;
      await touch.send('up', to.x, to.y);
      if (gesture.ok) return void afterAction?.(settle);
      if (!gesture.canFallback) return showToast(t().swipeFailed);
    }
    // No live channel here. Send the finished gesture in one piece.
    const moved = Math.hypot(event.clientX - from.clientX, event.clientY - from.clientY) >= TAP_SLOP_PX;
    const response = moved
      ? await post('/api/swipe', {
        from: { x: from.x, y: from.y },
        to,
        durationMs: clamp(Math.round((Date.now() - from.at) * 0.5), 80, 240),
      })
      : await post('/api/tap', to);
    if (!response.ok) return reportFailure(response, moved ? t().swipeFailed : t().tapFailed);
    return void afterAction?.(settle);
  });
  return { cancel, isPressed: () => start !== null };
}

/** Two-finger scrolling: a finger that rests under the pointer and follows the wheel. */
function bindWheel(mediaEl, getBox, touch, swipeInstead, isPressed) {
  const nextFrame = window.requestAnimationFrame || ((run) => setTimeout(run, 16));
  let finger = null;
  let owed = { x: 0, y: 0 };
  let coarse = false;
  let scheduled = false;
  let idleTimer = null;
  let live = activePlatform === 'ios';

  const lift = () => {
    if (finger) touch.send('up', finger.x, finger.y);
    finger = null;
    owed = { x: 0, y: 0 };
  };
  const press = (anchor, axis, direction) => {
    // Start with room to travel, on the same column or row the pointer is over.
    const room = 1 - WHEEL_EDGE;
    finger = { ...anchor, anchor, axis };
    finger[axis] = clamp(anchor[axis], direction > 0 ? WHEEL_EDGE : 0.2, direction > 0 ? 0.8 : room);
    const gesture = touch.begin();
    touch.send('down', finger.x, finger.y).then(() => { if (gesture.canFallback) live = false; });
    const points = axis === 'y' ? phoneFrame.dataset.screenHeight : phoneFrame.dataset.screenWidth;
    finger[axis] += direction * (SCROLL_SLOP_POINTS / (Number(points) || 800));
  };
  const step = () => {
    scheduled = false;
    if (!finger) return;
    const { axis } = finger;
    const part = coarse && Math.abs(owed[axis]) > 0.004 ? 0.34 : 1;
    const delta = owed[axis] * part;
    owed = { ...owed, [axis]: owed[axis] - delta };
    const next = finger[axis] + delta;
    if (next < WHEEL_EDGE || next > 1 - WHEEL_EDGE) {
      // Out of room: lift and put the finger down again where the pointer is.
      const { anchor } = finger;
      const rest = owed;
      touch.send('up', finger.x, finger.y);
      press(anchor, axis, Math.sign(delta));
      owed = rest;
    } else {
      finger[axis] = next;
    }
    touch.send('move', finger.x, finger.y);
    if (Math.abs(owed[axis]) > 0.0005) schedule();
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    nextFrame(step);
  };

  mediaEl.addEventListener('wheel', (event) => {
    if (!activeDevice) return;
    event.preventDefault();
    if (event.ctrlKey) return stageZoom.pinch(event.deltaY);
    // There is one finger. A second one would wait for the drag, and the drag for it.
    if (isPressed()) return undefined;
    if (!live) return swipeInstead(event);
    const lines = event.deltaMode === 1 ? 16 : 1;
    const box = getBox();
    const dx = (-event.deltaX * lines) / box.width;
    const dy = (-event.deltaY * lines) / box.height;
    if (!dx && !dy) return undefined;
    // Chromium reports a trackpad as exactly three wheel units per pixel. A notched wheel jumps.
    coarse = event.deltaMode === 1 || (Boolean(event.wheelDeltaY)
      && Math.abs(Math.abs(event.wheelDeltaY) - 3 * Math.abs(event.deltaY)) > 1);
    if (!finger) {
      if (typeof pauseSkyDiveOnTakeover === 'function') pauseSkyDiveOnTakeover();
      const axis = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';
      press(pointIn(box, event.clientX, event.clientY), axis, Math.sign(axis === 'y' ? dy : dx));
    }
    owed = { x: owed.x + dx, y: owed.y + dy };
    schedule();
    clearTimeout(idleTimer);
    // Lifting only after the wheel stops leaves the momentum to the trackpad.
    idleTimer = setTimeout(lift, coarse ? WHEEL_IDLE_MS + 90 : WHEEL_IDLE_MS);
    return undefined;
  }, { passive: false });
  const stop = () => {
    clearTimeout(idleTimer);
    lift();
  };
  mediaEl.addEventListener('pointerdown', stop);
  return stop;
}

/** Whole swipes for devices without live touch. */
function createWheelSwipes(getBox, afterAction) {
  let total = { x: 0, y: 0 };
  let timer = null;
  let sending = false;
  const flush = async (at) => {
    timer = null;
    const dx = clamp(total.x * 1.4, -0.35, 0.35);
    const dy = clamp(total.y * 1.4, -0.42, 0.42);
    total = { x: 0, y: 0 };
    if (Math.hypot(dx, dy) < 0.02) return;
    sending = true;
    keyboardInput.releaseAll();
    try {
      const from = { x: clamp(at.x, 0.1, 0.9), y: clamp(at.y, 0.15, 0.85) };
      const to = { x: clamp(from.x + dx, 0.05, 0.95), y: clamp(from.y + dy, 0.08, 0.92) };
      const response = await post('/api/swipe', { from, to, durationMs: 120 });
      if (response.ok) afterAction?.(0);
    } catch {
      showToast(t().swipeFailed);
    } finally {
      sending = false;
      if (total.x || total.y) timer = setTimeout(() => flush(at), 16);
    }
  };
  return (event) => {
    const box = getBox();
    total = { x: total.x - event.deltaX / box.width, y: total.y - event.deltaY / box.height };
    const at = pointIn(box, event.clientX, event.clientY);
    if (!sending && !timer) timer = setTimeout(() => flush(at), 45);
  };
}

function bindPreviewInteractions(mediaEl, getDims, afterAction) {
  endPreviewTouch();
  const emulator = activePlatform === 'android' && /^emulator-\d+$/.test(activeDevice);
  const getBox = () => pictureBox(mediaEl, getDims());
  const touch = createTouchChannel(emulator ? () => afterAction?.(0) : null);
  const swipes = createWheelSwipes(getBox, afterAction);
  const stopWheel = bindWheel(mediaEl, getBox, touch, swipes, () => pointer.isPressed());
  const pointer = bindPointer(mediaEl, getBox, touch, afterAction);
  endPreviewTouch = () => {
    stopWheel();
    pointer.cancel();
  };
}
