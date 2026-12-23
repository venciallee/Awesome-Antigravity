// iPhone Duo fold. The right half stays put, the cover swings on the hinge towards
// the viewer, and the device glides so that it stays centred. Lengths are device points.

const FOLD = {
  duration: 1250,
  easing: 'cubic-bezier(.5, .04, .16, 1)',
  /** Play the same curve backwards. */
  easingBack: 'cubic-bezier(.84, 0, .5, .96)',
  open: { width: 956, height: 712 },
  // The closed body is a little wider than half the open one: it includes the spine.
  closed: { width: 514, height: 706 },
  pictures: { unfolded: [2852, 2006], folded: [1398, 2034] },
  depth: 22,
  corner: 75,
  cornerSteps: 10,
  /** The simulator switches screens about half a second after the hinge moves. */
  pictureTimeoutMs: 5000,
};
const FOLD_CLOSED_SHIFT = FOLD.open.width / 2 - FOLD.closed.width / 2;

let foldRun = null;
/** The fold the simulator was asked for, until its picture arrives. */
let awaitedFold = null;

const foldSource = () => phoneScreen.querySelector('canvas, img');
/** Which screen the live picture comes from. Until it changes, it is still the old one. */
function livePosture(source) {
  if (!source) return null;
  if (source.dataset.posture) return source.dataset.posture;
  return source.naturalWidth ? (source.naturalWidth >= source.naturalHeight ? 'unfolded' : 'folded') : null;
}

function captureFoldPicture(source) {
  const width = source?.naturalWidth || source?.width;
  const height = source?.naturalHeight || source?.height;
  if (!width || !height) return null;
  const copy = document.createElement('canvas');
  copy.width = Math.round(width / 2);
  copy.height = Math.round(height / 2);
  copy.getContext('2d').drawImage(source, 0, 0, copy.width, copy.height);
  return copy;
}

/** A screen that can go out of focus and dark. The blur is a tiny copy scaled up, which costs nothing per frame. */
function foldPicture(className) {
  const screen = document.createElement('div');
  screen.className = `fold-screen ${className}`;
  const sharp = document.createElement('canvas');
  const soft = document.createElement('canvas');
  soft.className = 'fold-soft';
  const shade = plainPart('fold-shade');
  screen.append(sharp, soft, shade);
  const draw = (source) => {
    const width = source?.naturalWidth || source?.width;
    const height = source?.naturalHeight || source?.height;
    if (!width || !height) return;
    if (sharp.width !== width || sharp.height !== height) {
      Object.assign(sharp, { width, height });
      Object.assign(soft, { width: Math.max(8, Math.round(width / 44)), height: Math.max(8, Math.round(height / 44)) });
    }
    sharp.getContext('2d').drawImage(source, 0, 0, sharp.width, sharp.height);
    soft.getContext('2d').drawImage(source, 0, 0, soft.width, soft.height);
  };
  return { screen, sharp, soft, shade, draw };
}

/** One face of the device: the whole body, seen through a window the size of one half. */
function foldFace(className, inner) {
  const face = document.createElement('div');
  face.className = `fold-face ${className}`;
  const device = document.createElement('div');
  device.className = `fold-device ${inner ? 'is-open' : 'is-closed'}`;
  const body = document.createElement('div');
  body.className = 'frame-body';
  const picture = foldPicture(inner ? 'is-inner' : 'is-cover');
  device.append(body, picture.screen);
  if (!inner) device.append(plainPart('fold-spine'));
  face.append(device);
  return { ...picture, face };
}

/** The polished side of the cover, seen while it points at the viewer: a strip that turns round both corners. */
function foldRim() {
  const { corner, cornerSteps, open, closed } = FOLD;
  // The cover is a little shorter than the open body, and the strip must not stand out from behind it.
  const top = (open.height - closed.height) / 2 + 0.5;
  const bottom = open.height - top;
  const step = Math.PI / 2 / cornerSteps;
  const parts = [plainPart('fold-rim', `--x:0.5;--y:${top + corner};--len:${bottom - top - 2 * corner};--turn:0rad;--dim-top:0;--dim-end:0`)];
  for (let i = 0; i < cornerSteps; i++) {
    const angle = (i + 0.5) * step;
    const length = corner * step + 2;
    const x = 0.5 + corner - corner * Math.cos(angle);
    const inset = corner - corner * Math.sin(angle);
    // Darker towards the top and bottom, where the metal turns away from the light.
    const [near, far] = [i, i + 1].map((n) => (0.72 * Math.sin(n * step) ** 2).toFixed(3));
    parts.push(
      plainPart('fold-rim', `--x:${x};--y:${top + inset - length / 2};--len:${length};--turn:${angle}rad;--dim-top:${far};--dim-end:${near}`),
      plainPart('fold-rim', `--x:${x};--y:${bottom - inset - length / 2};--len:${length};--turn:${-angle}rad;--dim-top:${near};--dim-end:${far}`),
    );
  }
  return parts;
}

function buildFoldStage() {
  const stage = document.createElement('div');
  stage.className = 'fold-stage';
  stage.setAttribute('aria-hidden', 'true');
  const device = document.createElement('div');
  device.className = 'fold-body';
  const flap = document.createElement('div');
  flap.className = 'fold-flap';
  const base = foldFace('is-base', true);
  const inside = foldFace('is-inside', true);
  const cover = foldFace('is-cover', false);
  flap.append(inside.face, cover.face, ...foldRim());
  const grounds = { open: plainPart('fold-ground is-open'), closed: plainPart('fold-ground is-closed') };
  device.append(grounds.open, grounds.closed, base.face, flap);
  stage.append(device);
  return { stage, device, flap, base, inside, cover, grounds };
}

/** The device shrinks early, so that the cover has room when it comes round to the left. */
function foldPath(closedScale) {
  const steps = 16;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const progress = i / steps;
    const eased = Math.min(1, progress / 0.78);
    const smooth = eased * eased * (3 - 2 * eased);
    const scale = (closedScale + (1 - closedScale) * smooth) * (1 - 0.05 * Math.sin(Math.PI * progress));
    const shift = -FOLD_CLOSED_SHIFT * (1 - progress);
    return { transform: `scale(${scale}) translateX(calc(${shift} * var(--u)))` };
  });
}

function animateFold(parts, unfolding, closedScale) {
  const options = {
    duration: FOLD.duration,
    easing: unfolding ? FOLD.easing : FOLD.easingBack,
    fill: 'both',
    direction: unfolding ? 'normal' : 'reverse',
  };
  const fade = (node, frames) => node.animate(frames.map(([offset, opacity]) => ({ offset, opacity })), options);
  return [
    parts.device.animate(foldPath(closedScale), options),
    parts.flap.animate([{ transform: 'rotateY(180deg)' }, { transform: 'rotateY(0deg)' }], options),
    fade(parts.grounds.closed, [[0, 1], [0.35, 0], [1, 0]]),
    fade(parts.grounds.open, [[0, 0], [0.86, 0], [1, 1]]),
    fade(parts.cover.soft, [[0, 0], [0.22, 1], [1, 1]]),
    fade(parts.cover.shade, [[0, 0], [0.5, 0.86], [1, 0.86]]),
    fade(parts.inside.soft, [[0, 1], [0.62, 1], [1, 0]]),
    fade(parts.inside.shade, [[0, 0.9], [0.5, 0.86], [1, 0]]),
    fade(parts.base.soft, [[0, 1], [0.4, 0.8], [0.85, 0], [1, 0]]),
    fade(parts.base.shade, [[0, 0.8], [0.3, 0.6], [0.8, 0], [1, 0]]),
  ];
}

function stopDuoFold() {
  foldRun?.finish();
}

/** Copies the live picture onto the faces, from the moment it shows the new screen. */
function followFold(faces, posture, onArrival) {
  let frame = 0;
  let arrived = false;
  const follow = () => {
    frame = requestAnimationFrame(follow);
    const source = foldSource();
    if (livePosture(source) !== posture) return;
    faces.forEach((face) => face.draw(source));
    if (arrived) return;
    arrived = true;
    faces.forEach((face) => face.screen.classList.add('has-picture'));
    onArrival();
  };
  follow();
  return () => cancelAnimationFrame(frame);
}

/** Plays the fold over the real frame, which already has its new shape underneath. */
function playDuoFold(posture, previousUnit, before) {
  stopDuoFold();
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const unit = phoneFrame.offsetHeight / Number(phoneFrame.style.getPropertyValue('--oh'));
  if (!unit || !previousUnit) return;

  const unfolding = posture === 'unfolded';
  const openUnit = unfolding ? unit : previousUnit;
  const closedUnit = unfolding ? previousUnit : unit;
  const parts = buildFoldStage();
  parts.stage.style.setProperty('--u', `${openUnit}px`);
  phoneFrame.append(parts.stage);
  phoneFrame.classList.add('is-folding');

  const inner = [parts.base, parts.inside];
  const incoming = unfolding ? inner : [parts.cover];
  (unfolding ? [parts.cover] : inner).forEach((face) => {
    face.draw(before);
    face.screen.classList.add('has-picture');
  });
  const animations = animateFold(parts, unfolding, closedUnit / openUnit);
  let unfollow = () => {};
  let deadline = 0;
  const run = {
    posture,
    finish() {
      if (foldRun !== run) return;
      foldRun = null;
      unfollow();
      clearTimeout(deadline);
      animations.forEach((animation) => animation.cancel());
      parts.stage.remove();
      phoneFrame.classList.remove('is-folding');
    },
  };
  foldRun = run;
  const picture = new Promise((resolve) => { unfollow = followFold(incoming, posture, resolve); });
  const late = new Promise((resolve) => { deadline = setTimeout(resolve, FOLD.pictureTimeoutMs); });
  Promise.all([animations[0].finished, Promise.race([picture, late])])
    .then(run.finish, () => { /* cancelled by finish() */ });
}

/** Fits the frame to the live picture. During a fold the old one stays up for a while and must not undo it. */
function adaptToLivePicture(width, height) {
  if (awaitedFold?.deviceId === activeDevice) {
    if ((width >= height ? 'unfolded' : 'folded') !== awaitedFold.posture) return;
    awaitedFold = null;
  }
  adaptFrameToDevice(width, height);
}

/** Shows the frame as the live picture really is, after a fold that did not happen. */
function restoreDuoPosture(posture) {
  if (duoPosture === posture || livePosture(foldSource()) !== posture) return;
  adaptFrameToDevice(...FOLD.pictures[posture]);
}

/** The frame starts to move at the press. The simulator's picture joins on the way. */
async function toggleDuoFold() {
  if (!activeDevice) return showToast(t().noDeviceToast);
  const deviceId = activeDevice;
  const previous = duoPosture;
  const next = previous === 'unfolded' ? 'folded' : 'unfolded';
  const stillHere = () => activeDevice === deviceId && duoPosture === next;
  const awaited = { deviceId, posture: next };
  const giveUp = () => {
    if (awaitedFold === awaited) awaitedFold = null;
    if (stillHere()) restoreDuoPosture(previous);
  };
  if (phoneFrame.dataset.duoLive === deviceId && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    awaitedFold = awaited;
    adaptFrameToDevice(...FOLD.pictures[next]);
  }
  try {
    const response = await hubFetch('/api/duo/posture', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, posture: next }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    setTimeout(giveUp, FOLD.pictureTimeoutMs);
  } catch (error) {
    console.warn('[mobile-use] fold failed:', error.message);
    giveUp();
    showToast(t().foldFailedToast);
  }
  return undefined;
}
