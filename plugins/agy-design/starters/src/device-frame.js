import { findDeviceFrame, rotateFrame, fourSides, leftRight, frameVariables, isWatchForm, mobileFrameCss } from './mobile-use.generated.js';

const androidModels = {
  compact: 'phone', 'compact-floor': 'phone', medium: 'fold', expanded: 'tablet',
};
const appleModels = {
  'ipad-mini': 'ipad mini a17', 'ipad-air': 'ipad air 11', 'ipad-pro': 'ipad pro 11',
  'ipad-pro-13': 'ipad pro 13 m4', 'watch-42': 'watch series 10 42', 'watch-46': 'watch series 10 46',
};

// Old Android window-size presets describe layout breakpoints, not a physical model.
const windowSizes = { 'compact-floor': [360, 800], medium: [700, 840], expanded: [840, 1180] };

export function deviceFrame(platform, key, orientation, posture) {
  const android = platform === 'android';
  const id = key.toLowerCase().trim().replace(/[ _]+/g, '-');
  const models = android ? androidModels : appleModels;
  const name = Object.hasOwn(models, id) ? models[id] : id.replaceAll('-', ' ');
  const model = !android && !/iphone|ipad|watch|duo/.test(name) ? 'iphone 16' : name;
  let frame = findDeviceFrame(model, platform);
  if (android && Object.hasOwn(windowSizes, id)) frame.screen = windowSizes[id];
  const watch = isWatchForm(frame.form);
  const duo = frame.form === 'duo';
  const unfolded = duo && (posture ? posture === 'unfolded' : /unfolded|open/.test(name));
  if (unfolded) frame = { ...frame, ...frame.open };
  if (!duo && !watch && orientation === 'landscape') frame = rotateFrame(frame);
  const [width, height] = frame.screen;
  const [top, right, bottom, left] = fourSides(frame.bezel);
  const [rl, rr] = leftRight(frame.radius);
  return {
    ...frame, platform, width, height, watch, duo, unfolded, top, right, bottom, left,
    corners: [rl, rr, rr, rl].map(r => r + 'px').join(' '),
  };
}

// The canvas already applies zoom. One device point here is one layout pixel.
const frameCss = mobileFrameCss + `
  .hardware.phone-frame {
    --u: 1px;
    --shadow-contact: .5;
    --shadow-near: .62;
    --shadow-far: .7;
    position: absolute;
    top: calc(-1px * var(--bt));
    left: calc(-1px * var(--bl));
    margin: 0;
    pointer-events: none;
  }
  .hardware *, .hardware *::before, .hardware *::after { box-sizing: border-box; }
  .hardware .phone-screen { display: block; pointer-events: auto; isolation: isolate; }
  .hardware .bezel-notch, .hardware .frame-crease { z-index: 5; }
  .hardware[data-orientation="landscape"][data-crease="true"] .frame-crease {
    inset: calc(50% - 15px) calc(var(--br) * 1px) auto calc(var(--bl) * 1px);
    width: auto; height: 30px;
    background: linear-gradient(transparent, #0002 38%, #ffffff17 50%, #0001 62%, transparent);
  }
  :host-context([data-theme="light"]) .hardware {
    --shadow-contact: .2; --shadow-near: .26; --shadow-far: .3;
  }
  :host-context([data-theme="light"]) .hw-strap { --strap: #2f3238; }
  :host-context([data-theme="light"]) .hardware[data-form-factor="watch-ultra"] .hw-strap { --strap: #3c3e41; }
`;

export function wrapDeviceFrame(f, screen, bezel) {
  if (!bezel) return screen;
  const parts = [];
  const key = ([side, at, len]) => parts.push(`<i class="hw" data-side="${side}" style="--at:${at};--len:${len}"></i>`);
  for (const k of f.keys || []) key(k);
  if (f.control) parts.push('<i class="hw-control"></i>');
  if (f.watch) {
    parts.push('<i class="hw-strap" style="top:0"></i><i class="hw-strap is-bottom"></i>');
    if (f.form === 'watch-ultra') parts.push('<i class="hw-guard"></i>');
    key(['right', ...f.side]);
    if (f.action) parts.push(`<i class="hw-action" style="--at:${f.action[0]};--len:${f.action[1]}"></i>`);
  }
  const cutout = f.landscape ? 'none' : f.cutout?.type || 'none';
  return `<style>${frameCss}</style>
    <div class="hardware phone-frame" style="${frameVariables(f)}" data-platform="${f.platform}"
      data-form-factor="${f.form}" data-finish="${f.finish}" data-orientation="${f.landscape ? 'landscape' : 'portrait'}"
      data-cutout="${cutout}" data-lens="${f.lens || 'none'}" data-home="${Boolean(f.home && !f.landscape)}"
      data-crease="${Boolean(f.crease || f.unfolded)}" data-duo-state="${f.duo ? (f.unfolded ? 'unfolded' : 'folded') : ''}">
      <div id="frame-hardware" data-ue-chrome="true" aria-hidden="true">${parts.join('')}</div>
      ${f.crown ? `<i class="watch-crown" aria-hidden="true" style="--at:${f.crown[0]};--len:${f.crown[1]}"></i>` : ''}
      <div class="frame-body" aria-hidden="true"></div>
      <i class="frame-spine" aria-hidden="true"></i><i class="frame-lens" aria-hidden="true"></i>
      <i class="frame-home" aria-hidden="true"></i>
      <div class="phone-screen">${screen}</div>
      <div class="bezel-notch" data-ue-chrome="true" aria-hidden="true"></div>
      <div class="frame-crease" aria-hidden="true"></div>
    </div>`;
}
