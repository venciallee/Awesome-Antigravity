// Hardware frames. Every length is in device points and CSS scales it by --u,
// so a frame keeps its exact proportions at any size.
//
// screen: [width, height]   radius: screen corner   outer: body corner
// bezel:  [top, right, bottom, left], metal and glass together
// keys:   [side, offset from the top or left, length, action]

const keysLeftRight = (action, up, down, power, long = 63) => [
  ['left', action, 34, ''],
  ['left', up, long, 'volume_up'],
  ['left', down, long, 'volume_down'],
  ['right', power, 101, 'lock'],
];
const ISLAND = { type: 'island', width: 125, height: 37, top: 12 };
const SMALL_ISLAND = { type: 'island', width: 95, height: 36.5, top: 13.5 };
const notch = (width, height) => ({ type: 'notch', width, height, top: 0 });
const HOLE = { type: 'hole', width: 22, height: 22, top: 14 };

const DEVICE_FRAMES = [
  // iPhone Duo. Open, the same body shows its inner display.
  { match: /\bduo\b/i, form: 'duo', finish: 'natural', screen: [466, 678], radius: [3, 59], outer: [7, 76], bezel: [14, 22, 14, 26],
    keys: [['right', 202, 92, 'lock'], ['top', 236, 63, 'volume_down'], ['top', 316, 63, 'volume_up']],
    open: { screen: [922, 678], radius: 57, outer: 74, bezel: 17,
      keys: [['right', 196, 92, 'lock'], ['top', 712, 63, 'volume_down'], ['top', 790, 63, 'volume_up']] } },

  { match: /iphone 1[67]e/i, screen: [390, 844], radius: 47.3, outer: 68, bezel: 22, finish: 'silver', cutout: notch(162, 33), keys: keysLeftRight(160, 221, 300, 262) },
  { match: /iphone 18 pro max/i, screen: [440, 956], radius: 62, outer: 80, bezel: 18, finish: 'graphite', cutout: SMALL_ISLAND, control: true, keys: keysLeftRight(180, 268, 354, 293) },
  { match: /iphone 1[67] pro max/i, screen: [440, 956], radius: 62, outer: 80, bezel: 18, finish: 'graphite', cutout: ISLAND, control: true, keys: keysLeftRight(180, 268, 354, 293) },
  { match: /iphone air/i, screen: [420, 912], radius: 62, outer: 80, bezel: 18, finish: 'natural', cutout: ISLAND, control: true, keys: keysLeftRight(172, 256, 338, 280) },
  { match: /iphone 18 pro/i, screen: [402, 874], radius: 62, outer: 80, bezel: 18, finish: 'graphite', cutout: SMALL_ISLAND, control: true, keys: keysLeftRight(160, 221, 300, 262) },
  { match: /iphone (1[67] pro|1[78]\b)/i, screen: [402, 874], radius: 62, outer: 80, bezel: 18, finish: 'graphite', cutout: ISLAND, control: true, keys: keysLeftRight(160, 221, 300, 262) },
  { match: /iphone (15 pro max|16 plus)/i, screen: [430, 932], radius: 55, outer: 74, bezel: 18, finish: 'graphite', cutout: ISLAND, keys: keysLeftRight(175, 255, 345, 270) },
  { match: /iphone (15 plus|14 pro max)/i, screen: [430, 932], radius: 55, outer: 74, bezel: 20, finish: 'graphite', cutout: ISLAND, keys: keysLeftRight(173, 237, 322, 282) },
  { match: /iphone (15 pro|16\b)/i, screen: [393, 852], radius: 55, outer: 75, bezel: 18, finish: 'graphite', cutout: ISLAND, keys: keysLeftRight(160, 221, 300, 262) },
  { match: /iphone (15\b|14 pro)/i, screen: [393, 852], radius: 55, outer: 75, bezel: 21, finish: 'silver', cutout: ISLAND, keys: keysLeftRight(174, 239, 324, 284) },
  { match: /iphone (14 plus|1[23] pro max)/i, screen: [428, 926], radius: 53.3, outer: 75, bezel: 22, finish: 'silver', cutout: notch(162, 33), keys: keysLeftRight(186, 249, 333, 272) },
  { match: /iphone 1[23] mini/i, screen: [360, 780], radius: 44, outer: 65, bezel: 22, finish: 'silver', cutout: notch(175, 32), keys: keysLeftRight(138, 206, 297, 229) },
  { match: /iphone 1[34]\b/i, screen: [390, 844], radius: 47.3, outer: 68, bezel: 22, finish: 'silver', cutout: notch(162, 33), keys: keysLeftRight(143, 207, 291, 230) },
  { match: /iphone 12\b/i, screen: [390, 844], radius: 47, outer: 68, bezel: 22, finish: 'silver', cutout: notch(211, 32), keys: keysLeftRight(143, 207, 291, 230) },
  { match: /iphone (11 pro max|xs max)/i, screen: [414, 896], radius: 39, outer: 67, bezel: 29, finish: 'silver', cutout: notch(209, 30), keys: keysLeftRight(147, 217, 306, 240) },
  { match: /iphone (11 pro|xs?\b)/i, screen: [375, 812], radius: 39, outer: 67, bezel: 29, finish: 'silver', cutout: notch(209, 30), keys: keysLeftRight(147, 217, 306, 240) },
  { match: /iphone (11|xr)\b/i, screen: [414, 896], radius: 41.5, outer: 70, bezel: 29, finish: 'silver', cutout: notch(230, 33), keys: keysLeftRight(131, 194, 275, 216) },
  { match: /iphone (se|[5-8])/i, screen: [375, 667], radius: 1, outer: 61, bezel: [111, 28, 111, 28], finish: 'silver', home: true, keys: keysLeftRight(114, 188, 269, 188) },

  { match: /ipad mini.*a20/i, form: 'tablet', finish: 'space', screen: [756, 1158], radius: 47, outer: 81, bezel: 45, lens: 'top', keys: [['top', 90, 58, 'volume_down'], ['top', 165, 58, 'volume_up'], ['top', 698, 58, 'lock']] },
  { match: /ipad mini.*(a17|6th)/i, form: 'tablet', finish: 'space', screen: [744, 1133], radius: 21.5, outer: 81, bezel: 60, lens: 'top', keys: [['top', 82, 58, 'volume_down'], ['top', 158, 58, 'volume_up'], ['top', 724, 58, 'lock']] },
  { match: /ipad pro.*13.*m[4-9]/i, form: 'tablet', finish: 'space', screen: [1032, 1376], radius: 30, outer: 75, bezel: 46, lens: 'right', keys: [['right', 100, 55, 'volume_up'], ['right', 163, 55, 'volume_down'], ['top', 988, 62, 'lock']] },
  { match: /ipad pro.*11.*m[4-9]/i, form: 'tablet', finish: 'space', screen: [834, 1210], radius: 30, outer: 75, bezel: 46, lens: 'right', keys: [['right', 100, 55, 'volume_up'], ['right', 163, 55, 'volume_down'], ['top', 790, 62, 'lock']] },
  { match: /ipad air.*13/i, form: 'tablet', finish: 'silver', screen: [1024, 1366], radius: 18, outer: 81, bezel: 59, lens: 'right', keys: [['right', 120, 55, 'volume_up'], ['right', 182, 55, 'volume_down'], ['top', 996, 62, 'lock']] },
  { match: /ipad (air.*(11|[45]th)|.*(a16|10th))/i, form: 'tablet', finish: 'silver', screen: [820, 1180], radius: 21, outer: 81, bezel: 59, lens: 'right', keys: [['right', 120, 55, 'volume_up'], ['right', 182, 55, 'volume_down'], ['top', 792, 62, 'lock']] },
  { match: /ipad pro.*12/i, form: 'tablet', finish: 'space', screen: [1024, 1366], radius: 18, outer: 61, bezel: 46, lens: 'top', keys: [['right', 113, 50, 'volume_up'], ['right', 167, 50, 'volume_down'], ['top', 924, 62, 'lock']] },
  { match: /ipad pro.*11/i, form: 'tablet', finish: 'space', screen: [834, 1194], radius: 18, outer: 61, bezel: 46, lens: 'top', keys: [['right', 113, 50, 'volume_up'], ['right', 167, 50, 'volume_down'], ['top', 734, 62, 'lock']] },
  { match: /ipad/i, form: 'tablet', finish: 'silver', screen: [810, 1080], radius: 1, outer: 48, bezel: [83, 47, 83, 47], home: true, lens: 'top', keys: [['right', 84, 55, 'volume_up'], ['right', 147, 55, 'volume_down'], ['top', 777, 62, 'lock']] },

  { match: /watch.*ultra( 2)?( 49mm| \(49mm\)|$)/i, form: 'watch-ultra', finish: 'natural', screen: [205, 251], radius: 54, outer: 85, bezel: 31, crown: [64, 46], side: [146, 52], action: [120, 52] },
  { match: /watch.*ultra/i, form: 'watch-ultra', finish: 'natural', screen: [211, 257], radius: 57, outer: 86, bezel: 31, crown: [66, 46], side: [150, 52], action: [124, 52] },
  { match: /watch.*(series 1[0-9]).*42/i, form: 'watch', finish: 'graphite', screen: [187, 223], radius: 44, outer: 65.5, bezel: 22, crown: [55, 42], side: [137, 56] },
  { match: /watch.*(series 1[0-9])/i, form: 'watch', finish: 'graphite', screen: [208, 248], radius: 50, outer: 72.5, bezel: 22, crown: [65, 44], side: [153, 60] },
  { match: /watch.*(series [789]).*41/i, form: 'watch', finish: 'graphite', screen: [176, 215], radius: 38, outer: 60, bezel: 22, crown: [55, 42], side: [137, 54] },
  { match: /watch.*(series [789])/i, form: 'watch', finish: 'graphite', screen: [198, 242], radius: 42, outer: 64, bezel: 22, crown: [65, 44], side: [153, 58] },
  { match: /watch.*4[04] ?mm/i, form: 'watch', finish: 'silver', screen: [173, 211], radius: 31, outer: 58, bezel: 28, crown: [58, 42], side: [141, 54] },
  { match: /watch/i, form: 'watch', finish: 'graphite', screen: [208, 248], radius: 50, outer: 72.5, bezel: 22, crown: [65, 44], side: [153, 60] },

  { match: /tablet/i, android: true, form: 'tablet', finish: 'porcelain', screen: [800, 1280], radius: 16, outer: 60, bezel: 46, lens: 'right', keys: [['right', 110, 58, 'lock'], ['right', 188, 112, 'volume_up']] },
  { match: /fold/i, android: true, form: 'foldable', finish: 'obsidian', screen: [673, 841], radius: 24, outer: 38, bezel: 15, crease: true, keys: [['right', 250, 54, 'lock'], ['right', 330, 116, 'volume_up']] },
];
const DEFAULT_IPHONE = { screen: [402, 874], radius: 62, outer: 80, bezel: 18, finish: 'graphite', cutout: ISLAND, control: true, keys: keysLeftRight(160, 221, 300, 262) };
const DEFAULT_ANDROID = { screen: [412, 915], radius: 38, outer: 55, bezel: 17, finish: 'obsidian', cutout: HOLE, keys: [['right', 236, 50, 'lock'], ['right', 318, 112, 'volume_up']] };

const MAX_SCALE = { watch: 1.5, 'watch-ultra': 1.5 };
const isWatchForm = (form) => form === 'watch' || form === 'watch-ultra';
const fourSides = (value) => (Array.isArray(value) ? value : [value, value, value, value]);
const leftRight = (value) => (Array.isArray(value) ? value : [value, value]);

let duoPosture = 'folded';
let lastAdaptedFrameKey = '';
let frameSize = { width: 0, height: 0 };

function getActiveDeviceName() {
  const found = (latestDevices || []).find((d) => d.id === activeDevice && d.platform === activePlatform);
  // The model survives a rename such as "QA phone", the name does not.
  return found ? found.model || found.name : '';
}

function findDeviceFrame(name, platform) {
  const android = platform === 'android';
  const known = DEVICE_FRAMES.find((f) => Boolean(f.android) === android && f.match.test(name));
  return { form: 'phone', ...(known || (android ? DEFAULT_ANDROID : DEFAULT_IPHONE)) };
}

/** Turns a portrait frame counterclockwise, as when a phone is laid on its left side. */
function rotateFrame(frame) {
  const [top, right, bottom, left] = fourSides(frame.bezel);
  const width = frame.screen[0] + left + right;
  const turned = { left: 'bottom', right: 'top', top: 'left' };
  return {
    ...frame,
    landscape: true,
    screen: [frame.screen[1], frame.screen[0]],
    bezel: [right, bottom, left, top],
    keys: (frame.keys || []).map(([side, at, length, action]) =>
      [turned[side], side === 'top' ? width - at - length : at, length, action]),
    lens: frame.lens && (frame.lens === 'top' ? 'left' : 'top'),
  };
}

/** Picks the frame, then fits its screen to the live picture's exact shape. */
function resolveDeviceFrame(name, platform, naturalW, naturalH, posture) {
  const live = naturalW > 0 && naturalH > 0;
  let frame = findDeviceFrame(name, platform);
  if (frame.form === 'duo') {
    if (posture === 'unfolded') frame = { ...frame, ...frame.open };
  } else if (live && naturalW > naturalH) {
    frame = rotateFrame(frame);
  }
  if (!live) return frame;
  const ratio = naturalW / naturalH;
  const [w, h] = frame.screen;
  if (frame.form === 'phone' && Math.min(ratio, 1 / ratio) >= 0.62 && !frame.home) {
    // An unknown device with a tablet-shaped screen.
    const tablet = { ...frame, form: 'tablet', cutout: null, control: false, keys: [], outer: 70, radius: 24, bezel: 46 };
    return { ...tablet, screen: ratio < 1 ? [820, 820 / ratio] : [820 * ratio, 820] };
  }
  return { ...frame, screen: ratio < 1 ? [w, w / ratio] : [h * ratio, h] };
}

function frameVariables(frame) {
  const [top, right, bottom, left] = fourSides(frame.bezel);
  const [screenLeft, screenRight] = leftRight(frame.radius);
  const [outerLeft, outerRight] = leftRight(frame.outer);
  const cutout = frame.cutout || { width: 0, height: 0, top: 0 };
  const values = {
    '--ow': frame.screen[0] + left + right,
    '--oh': frame.screen[1] + top + bottom,
    '--bt': top, '--br': right, '--bb': bottom, '--bl': left,
    '--sl': screenLeft, '--sr': screenRight,
    '--ol': outerLeft, '--or': outerRight,
    '--cw': cutout.width, '--ch': cutout.height, '--ct': cutout.top,
    '--max-scale': `${MAX_SCALE[frame.form] || 1.04}px`,
    // The corners catch the light, and where they are depends on the shape.
    '--corner': `${Math.round((Math.atan2(frame.screen[0], frame.screen[1]) * 180) / Math.PI)}deg`,
  };
  return Object.entries(values).map(([key, value]) => `${key}:${value}`).join(';');
}

function hardwareKey([side, at, length, action]) {
  const key = document.createElement(action ? 'button' : 'i');
  key.className = 'hw';
  key.dataset.side = side;
  key.style.cssText = `--at:${at};--len:${length}`;
  if (!action) return key;
  key.type = 'button';
  setTip(key, t().hardwareKeys[action]);
  key.addEventListener('click', () => sendKey({ key: action }, t().hardwareKeys[action]));
  return key;
}

function plainPart(className, vars = '') {
  const part = document.createElement('i');
  part.className = className;
  part.style.cssText = vars;
  return part;
}

function renderHardware(frame) {
  const parts = (frame.keys || []).map(hardwareKey);
  if (frame.control) parts.push(plainPart('hw-control'));
  if (isWatchForm(frame.form)) {
    parts.push(plainPart('hw-strap', 'top:0'), plainPart('hw-strap is-bottom'));
    if (frame.form === 'watch-ultra') parts.push(plainPart('hw-guard'));
    parts.push(hardwareKey(['right', ...frame.side, 'lock']));
    if (frame.action) parts.push(plainPart('hw-action', `--at:${frame.action[0]};--len:${frame.action[1]}`));
  }
  document.getElementById('frame-hardware').replaceChildren(...parts);
  if (frame.crown) watchCrownBtn.style.cssText = `--at:${frame.crown[0]};--len:${frame.crown[1]}`;
}

function renderDuoFoldButton(isDuo) {
  if (!duoFoldBtn) return;
  const unfolded = duoPosture === 'unfolded';
  duoFoldBtn.style.display = isDuo && Boolean(activeDevice) ? 'inline-flex' : 'none';
  duoFoldBtn.classList.toggle('active', isDuo && unfolded);
  document.getElementById('btn-duo-fold-label').textContent = unfolded ? sdText('折叠', 'Fold') : sdText('展开', 'Unfold');
  setTip(duoFoldBtn, unfolded ? sdText('折叠 iPhone Duo', 'Fold iPhone Duo') : sdText('展开 iPhone Duo', 'Unfold iPhone Duo'));
}

function adaptFrameToDevice(naturalW, naturalH) {
  frameSize = { width: naturalW, height: naturalH };
  const name = getActiveDeviceName();
  const live = naturalW > 0 && naturalH > 0;
  const isDuo = findDeviceFrame(name, activePlatform).form === 'duo';
  let folds = false;
  const previousUnit = phoneFrame.offsetHeight / (Number(phoneFrame.style.getPropertyValue('--oh')) || Infinity);
  if (isDuo && live) {
    const detected = naturalW >= naturalH ? 'unfolded' : 'folded';
    // Only a live change moves the hinge. The first picture just shows how it already is.
    folds = detected !== duoPosture && phoneFrame.dataset.duoLive === activeDevice;
    duoPosture = detected;
  }
  renderDuoFoldButton(isDuo);

  const key = [name, activePlatform, activeLang, isDuo && duoPosture, live && (naturalW / naturalH).toFixed(3)].join('|');
  if (key === lastAdaptedFrameKey) return;
  lastAdaptedFrameKey = key;
  const before = folds ? captureFoldPicture(foldSource()) : null;
  const frame = resolveDeviceFrame(name, activePlatform, naturalW, naturalH, duoPosture);
  phoneFrame.dataset.formFactor = frame.form;
  phoneFrame.dataset.finish = frame.finish;
  phoneFrame.dataset.orientation = frame.landscape ? 'landscape' : 'portrait';
  phoneFrame.dataset.cutout = frame.landscape ? 'none' : (frame.cutout?.type || 'none');
  phoneFrame.dataset.lens = frame.lens || 'none';
  phoneFrame.dataset.screenWidth = String(Math.round(frame.screen[0]));
  phoneFrame.dataset.screenHeight = String(Math.round(frame.screen[1]));
  phoneFrame.dataset.home = String(Boolean(frame.home) && !frame.landscape);
  phoneFrame.dataset.crease = String((isDuo && duoPosture === 'unfolded') || Boolean(frame.crease));
  if (isDuo) phoneFrame.dataset.duoState = duoPosture;
  else delete phoneFrame.dataset.duoState;
  if (isDuo && live) phoneFrame.dataset.duoLive = activeDevice;
  else if (!isDuo) delete phoneFrame.dataset.duoLive;
  phoneFrame.style.cssText = frameVariables(frame);
  renderHardware(frame);
  if (folds) playDuoFold(duoPosture, previousUnit, before);
  else if (!isDuo || !live) stopDuoFold();
}

document.getElementById('frame-home').addEventListener('click', () => sendKey({ key: 'home' }, t().dockHome));
