import { actingScenes } from './acting-scenes.mjs';

// Small original test scenes. Only the public board API and starter events are
// available inside each controller. Expected results live in replay.mjs.
const css = `
  .study { background: var(--game-canvas, #0d111c); color: var(--game-ink-primary, #f4f1ea);
    width: 100%; min-height: 360px; padding: 14px; box-sizing: border-box; font: 16px system-ui; }
  .study h2 { margin: 0 0 12px; font-size: 18px; }
  .study output { display: block; margin: 12px 0; font: 18px monospace; }
  .study nav { display: flex; flex-wrap: wrap; gap: 10px; }
  .study button { transition: none; min-height: 48px; min-width: 48px; padding: 0 12px; }
  .study .scene { position: relative; width: 320px; height: 180px; overflow: hidden;
    background: #182438; color: #f4f1ea; }
  .scene i, .scene ag-sprite { display: block; position: absolute; box-sizing: border-box;
    width: 24px; height: 24px; border-radius: 6px; background: var(--game-accent, #eab308); }
  .scene i { background: #5587a8; }
  .scene .rod { pointer-events: none; }
  .scene .track { width: 284px; height: 4px; left: 18px; top: 141px; }
`;

const sprite = (name, x, y, end, toX, toY, start = 0) =>
  `<ag-sprite class="${name}" style="left:${x}px;top:${y}px" start="${start}" end="${end}"
    easing="linear" from-x="0" from-y="0" to-x="${toX}" to-y="${toY}"></ag-sprite>`;

const scenes = {
  ...actingScenes,
  G01: {
    duration: 3000, actions: ['retry'],
    body: '<i style="left:100px;top:30px;width:120px;height:120px;border-radius:50%;background:#a43e48"></i><i class="foot"></i>',
    run({ $, onAction, show, seek, clock }) {
      let hp, x, wave;
      function draw() {
        $('.foot').style.cssText = 'top:78px;left:' + (x - 12) + 'px;background:#eab308';
        show(hp, wave, x);
      }
      function reset() { hp = 2; x = 160; wave = 0; seek(0); draw(); }
      clock(t => {
        while (hp && t >= (wave + 1) * 1000) {
          wave++;
          if (Math.abs(x - 160) <= 60) hp--;
        }
        draw();
      });
      window.addEventListener('keydown', e => {
        if (e.key === 'ArrowRight') x += 10;
        draw();
      });
      onAction('retry', reset);
      reset();
    },
  },
  G02: {
    actions: ['a', 'b', 'undo', 'reset'], mobile: true,
    body: '<i class="beam" style="left:28px;top:80px;height:8px"></i><i style="left:259px;top:72px"></i>',
    run({ $, onAction, show }) {
      let history = [0];
      function draw() {
        const mirrors = history.at(-1);
        $('.beam').style.width = [40, 119, 40, 231][mirrors] + 'px';
        $('[data-action="undo"]').disabled = history.length < 2;
        show(mirrors, history.length - 1, mirrors === 3 ? 'lit' : 'dark');
      }
      for (const [action, mask] of [['a', 1], ['b', 2]]) onAction(action, () => {
        history.push(history.at(-1) ^ mask);
        draw();
      });
      onAction('undo', () => { if (history.length > 1) history.pop(); draw(); });
      onAction('reset', () => { history = [0]; draw(); });
      draw();
    },
  },
  G03: {
    actions: ['repair', 'advance', 'launch', 'reset'],
    body: '<i class="ship" style="top:82px;border-radius:50%"></i>',
    run({ $, onAction, show }) {
      let hp, distance, turn, energy;
      function draw() {
        $('.ship').style.left = (20 + 50 * distance) + 'px';
        show(hp, distance, energy, !hp ? 'lost' : turn < 3 ? 'fly' : distance >= 5 ? 'won' : 'short');
      }
      function reset() { hp = 4; distance = 0; turn = 0; energy = 2; draw(); }
      for (const job of ['repair', 'advance']) onAction(job, () => {
        if (!energy || !hp || turn >= 3) return;
        if (job === 'repair') hp = Math.min(6, hp + 2);
        else distance++;
        energy--;
        draw();
      });
      onAction('launch', () => {
        if (energy || !hp || turn >= 3) return;
        hp = Math.max(0, hp - [2, 2, 1][turn++]);
        energy = 2;
        draw();
      });
      onAction('reset', reset);
      reset();
    },
  },
  G04: {
    mobile: true, actions: ['bake', 'cancel', 'serve', 'claim'],
    body: '<i class="stock" style="left:28px;top:68px;height:44px"></i>',
    run({ $, onAction, show }) {
      let stock = 3, tray = 0, done = 0, paid = 0;
      function draw() {
        $('.stock').style.width = (stock * 80 + 8) + 'px';
        show(stock, tray, done, paid);
      }
      onAction('bake', () => { if (stock && !tray) { stock--; tray++; } draw(); });
      onAction('cancel', () => { stock += tray; tray = 0; draw(); });
      onAction('serve', () => { done += tray; tray = 0; draw(); });
      onAction('claim', () => { if (done === 3 && !paid) paid = 60; draw(); });
      draw();
    },
  },
  G05: {
    duration: 2400,
    body: '<i class="runner" style="left:42px;top:117px"></i><i style="left:195px;top:51px;width:97px;height:94px"></i>',
    run({ $, show, clock }) {
      let t = 0, down = null, cp = 0, y = 0;
      function draw() {
        $('.runner').style.transform = 'translate(' + (cp * 150) + 'px,' + -y + 'px)';
        show(cp, y);
      }
      clock(ms => { t = ms; });
      window.addEventListener('keydown', e => {
        if (e.code === 'Space' && down === null) down = t;
        if (e.key === 'ArrowRight' && y >= 90) cp = 1;
        if (e.key === 'r') { y = cp * 90; down = null; }
        draw();
      });
      window.addEventListener('keyup', e => {
        if (e.code === 'Space' && down !== null) {
          y = Math.min(100, (t - down) / 2);
          down = null;
          draw();
        }
      });
      draw();
    },
  },
  C01: {
    duration: 6000,
    body: sprite('empty', 66, 117, 1200, 0, -90) + sprite('loaded', 214, 117, 6000, 0, -90, 3600),
  },
  C02: {
    duration: 8000, fps: 12,
    body: sprite('courier', 12, 117, 7600, 244, 0) +
      '<i class="letter" style="top:60px;left:251px;background:#ee5846"></i>',
    run({ $, show, clock }) {
      clock(t => {
        $('.letter').style.top = (t >= 7600 ? 97 : 60) + 'px';
        show(t < 2500 ? 'search' : t < 5000 ? 'empty' : t < 7600 ? 'notice' : 'collect');
      });
    },
  },
  C03: {
    duration: 9000,
    body: sprite('parcel', 12, 72, 6000, 244, 0),
    run({ $, show, clock }) {
      clock(t => {
        const shot = t < 3000 ? 'wide' : t < 6000 ? 'close' : 'medium';
        $('.parcel').style.background = '#ee5846';
        $('.scene').style.background = shot === 'close' ? '#253e57' : '#182438';
        show(shot, t < 4500 ? 'carrier' : 'receiver');
      });
    },
  },
  C04: {
    duration: 12000,
    body: '<i class="near" style="left:42px;top:51px;width:70px;height:75px"></i>' +
      '<i class="far" style="left:219px;top:40px;height:90px"></i>',
    run({ $, show, clock }) {
      clock(t => {
        const focus = Math.min(1, t / 7000);
        $('.near').style.filter = 'blur(' + focus * 8 + 'px)';
        $('.far').style.filter = 'blur(' + (1 - focus) * 8 + 'px)';
        $('.far').style.background = t < 8200 ? '#5587a8' : '#eab308';
        show(t < 7000 ? 'near' : t < 8200 ? 'far' : 'lit');
      });
    },
  },
  C05: {
    duration: 4000, actions: ['cool'],
    body: '<i class="pin"></i><i class="slider" style="top:78px"></i><i class="rod" style="height:4px;width:144px;transform-origin:left"></i>',
    run({ $, onAction, clock, show }) {
      onAction('cool', () => { $('.scene').style.background = '#144b74'; });
      $('.scene').style.background = '#593423';
      clock(t => {
        const phase = t * Math.PI / 2000;
        const x = 68 + 32 * Math.cos(phase), y = 90 + 32 * Math.sin(phase);
        const dx = Math.sqrt(144 ** 2 - (90 - y) ** 2);
        $('.pin').style.left = x - 12 + 'px';
        $('.pin').style.top = y - 12 + 'px';
        $('.slider').style.left = x + dx - 12 + 'px';
        $('.rod').style.left = x + 'px';
        $('.rod').style.top = y - 2 + 'px';
        $('.rod').style.transform = 'rotate(' + Math.atan2(90 - y, dx) + 'rad)';
        show(Math.round(x + dx));
      });
    },
  },
  X01: {
    duration: 1500,
    body: sprite('runner', 148, 12, 1000, 0, 105),
    run({ $, show, clock }) {
      let time = 0, pending = 0, direction = 0;
      function draw() { $('.runner').style.left = 148 + 65 * direction + 'px'; show(direction); }
      clock(t => {
        if (t < time) pending = direction = 0;
        if (time < 1000 && t >= 1000) direction = pending;
        time = t;
        draw();
      });
      window.addEventListener('keydown', e => {
        const dir = e.key === 'ArrowLeft' ? -1 : 1;
        if (time >= 1000) direction = dir;
        else if (time >= 800) pending = dir;
        draw();
      });
    },
  },
  X02: {
    duration: 1000, actions: ['hit', 'miss'],
    body: sprite('mallet', 24, 68, 500, 120, 0) + '<i class="bell" style="left:168px;top:68px"></i>',
    run({ $, onAction, clock, show, seek }) {
      let armed = false, count = 0;
      clock(t => {
        if (armed && t >= 500) { count++; armed = false; }
        $('.bell').style.background = armed || !t ? '#5587a8' : count ? '#ef4444' : '#5587a8';
        show(count);
      });
      onAction('hit', () => { armed = true; seek(0); });
      onAction('miss', () => { armed = false; seek(0); });
    },
  },
};

export function createScene(id) {
  const scene = scenes[id];
  const content = `<div class="scene"><i class="track"></i>${scene.body}</div>`;
  const stage = scene.duration
    ? `<ag-motion-stage width="320" height="180" duration="${scene.duration}" fps="${scene.fps ?? 60}"
        loop="false" show-controls="false">${content}</ag-motion-stage>`
    : content;
  const controls = (scene.actions ?? []).map(action =>
    `<button class="game-tactile-btn" data-action="${action}" data-ue-id="${action}">${action}</button>`).join('');
  // Exercise component expansion and namespaced IDs in the same preview as the controller.
  const component = controls ? { name: 'operation-bar', html: `<nav>${controls}</nav>` } : null;
  const logicJs = `
    const $ = selector => boardRoot.querySelector(selector);
    const show = (...values) => { $('output').textContent = values.join(' '); };
    const stage = $('ag-motion-stage');
    const seek = ms => stage.seek(ms);
    const clock = fn => stage.addEventListener('ag-motion-seek', e => fn(e.detail.timeMs));
    ${scene.run ? 'const controller = {' + scene.run.toString() + '}; controller.run({ $, onAction, show, clock, seek });' : ''}
    if (stage) seek(0);
  `;
  const board = {
    id: id.toLowerCase(), label: id, platform: id.startsWith('C') ? 'motion' : 'game',
    w: scene.mobile ? 390 : 640, h: 380, css, logicJs,
    html: `<section class="study" data-surface-mode="dark">
      <h2>${id}</h2>${stage}<output></output>${component ? '<ag-part src="operation-bar"></ag-part>' : ''}
    </section>`,
  };
  return { board, component };
}
