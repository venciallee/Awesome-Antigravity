// Expectations are intentionally separate from the board controllers.
import assert from 'node:assert/strict';
import { actingReplays, measureFrame } from './acting-replays.mjs';

export const replays = {
  ...actingReplays,
  async G01({ click, key, seek, state, shot }) {
    await seek(999);
    await state('2 0 160');
    await shot('warning');
    await seek(1000);
    await seek(1040);
    await state('1 1 160');
    await seek(2000);
    await state('0 2 160');
    await click('retry');
    await state('2 0 160');
    for (let i = 0; i < 6; i++) await key('ArrowRight');
    await seek(1000);
    await state('1 1 220');
    await key('ArrowRight');
    await seek(3000);
    await state('1 3 230');
    await shot('survived');
  },
  async G02({ click, state, rect, shot }) {
    await click('a');
    await click('b');
    await state('3 2 lit');
    assert.equal((await rect('.beam')).width, 231, 'Beam must reach the receiver');
    await shot('lit');
    await click('undo');
    await state('1 1 dark');
    await click('reset');
    await state('0 0 dark');
    await shot('reset');
  },
  async G03({ click, state, shot }) {
    for (const step of ['advance', 'advance', 'repair']) await click(step);
    await state('4 2 0 fly');
    for (const step of ['launch', 'advance', 'advance', 'launch']) await click(step);
    await state('0 4 2 lost');
    await shot('lost');
    await click('reset');
    await state('4 0 2 fly');
    for (const first of ['advance', 'repair', 'advance']) {
      for (const action of [first, 'advance', 'launch']) await click(action);
    }
    await state('1 5 2 won');
    await shot('won');
  },
  async G04({ click, state, shot }) {
    await click('bake');
    await state('2 1 0 0');
    await click('cancel');
    await click('cancel');
    await state('3 0 0 0');
    await shot('refunded');
    for (let i = 0; i < 3; i++) {
      await click('bake');
      await click('serve');
    }
    await click('claim');
    await click('claim');
    await state('0 0 3 60');
    await shot('settled');
  },
  async G05({ key, seek, state, shot }) {
    await key('Space', 'keyDown');
    await seek(80);
    await key('Space', 'keyUp');
    await key('ArrowRight');
    await state('0 40');
    await shot('short');
    await key('Space', 'keyDown');
    await seek(380);
    await key('Space', 'keyUp');
    await key('ArrowRight');
    await state('1 100');
    await key('r');
    await state('1 90');
    await shot('checkpoint');
  },
  async C01({ seek, rect, shot, evaluate }) {
    const rest = (await rect('.empty')).y;
    await seek(1200);
    assert.equal((await rect('.empty')).y, rest - 90);
    assert.equal((await rect('.loaded')).y, rest);
    await shot('empty');
    await seek(4800);
    assert.equal((await rect('.loaded')).y, rest - 45);
    await seek(6000);
    assert.equal((await rect('.loaded')).y, rest - 90);
    await shot('loaded');
    await seek(5999);
    const stopped = await evaluate(`new Promise(resolve => {
      const stage = document.querySelector('ag-motion-stage');
      stage.play();
      const timer = setTimeout(() => resolve(false), 2500);
      function check() {
        const { playing, timeMs } = stage.getState();
        if (playing) requestAnimationFrame(check);
        else { clearTimeout(timer); resolve(timeMs === 6000); }
      }
      requestAnimationFrame(check);
    })`);
    assert.ok(stopped, 'Playback did not stop on the final frame');
    await seek(0);
    assert.equal((await rect('.empty')).y, rest, 'Replay must restore the initial pose');
  },
  async C02({ seek, state, rect, shot, evaluate }) {
    await state('search');
    await evaluate("document.querySelector('ag-motion-stage').seekFrame(36)");
    await state('empty');
    await shot('empty');
    await seek(5600);
    await state('notice');
    await seek(8000);
    await state('collect');
    const letter = await rect('.letter'), courier = await rect('.courier');
    assert.ok(Math.abs(letter.x - courier.x) < 7 && letter.bottom >= courier.y);
    await shot('collected');
  },
  async C03({ seek, state, shot, rect }) {
    for (const [ms, expected] of [[2999, 'wide carrier'], [3000, 'close carrier'],
      [4499, 'close carrier'], [4500, 'close receiver'], [5999, 'close receiver'], [6000, 'medium receiver']]) {
      await seek(ms);
      await state(expected);
      await rect('.parcel'); // Exactly one visible parcel before and after every cut.
      if (ms === 2999 || ms === 4500 || ms === 6000) await shot('cut-' + ms);
    }
  },
  async C04({ seek, state, evaluate, shot }) {
    const filters = () => evaluate("['.near','.far'].map(s => getComputedStyle(document.querySelector(s)).filter)");
    assert.deepEqual(await filters(), ['blur(0px)', 'blur(8px)']);
    await shot('near');
    await seek(7500);
    await state('far');
    assert.deepEqual(await filters(), ['blur(8px)', 'blur(0px)']);
    await shot('far');
    await seek(8200);
    await state('lit');
    await shot('lit');
  },
  async C05({ seek, state, rect, shot, click }) {
    const trajectory = async () => {
      const poses = [];
      for (const [ms, expected] of [[0, 244], [1000, 208], [2000, 180], [3000, 208], [4000, 244]]) {
        await seek(ms);
        await state(String(expected));
        const pin = await rect('.pin'), slider = await rect('.slider');
        assert.ok(Math.abs(Math.hypot(pin.x - slider.x, pin.y - slider.y) - 144) < 0.1, 'Detached rod');
        poses.push([pin.x, pin.y, slider.x, slider.y]);
      }
      return poses;
    };
    const before = await trajectory();
    await shot('warm');
    await click('cool');
    assert.deepEqual(await trajectory(), before, 'Relighting changed the mechanism');
    await shot('cool');
  },
  async X01({ key, seek, state, shot, rect }) {
    await seek(1000);
    await state('0');
    const x = (await rect('.runner')).x;
    await seek(0);
    await seek(984);
    await key('ArrowLeft');
    await state('0');
    await shot('airborne');
    await seek(1000);
    await state('-1');
    assert.equal((await rect('.runner')).x, x - 65);
    await shot('landed');
    await key('ArrowRight');
    await state('1');
    assert.equal((await rect('.runner')).x, x + 65);
  },
  async X02({ click, seek, state, rect, shot }) {
    for (const count of [0, 1]) {
      await click('miss');
      await seek(500);
      await state(String(count));
      await click('hit');
      await seek(480);
      await state(String(count));
      assert.ok((await rect('.mallet')).right < (await rect('.bell')).left);
      if (!count) await shot('before');
      await seek(500);
      assert.equal((await rect('.mallet')).right, (await rect('.bell')).left);
      await state(String(count + 1));
      await seek(700);
      await state(String(count + 1));
      if (!count) await shot('contact');
    }
  },
};

export function driver(client, capture) {
  const samples = {};
  const evaluate = expression => client.evaluate(expression);
  async function rect(selector) {
    const box = await evaluate(`(() => {
      const elements = document.querySelectorAll(${JSON.stringify(selector)});
      if (elements.length !== 1) return null;
      const el = elements[0], r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return {...r.toJSON(), visible: el.contains(hit) && style.visibility === 'visible' && +style.opacity > 0};
    })()`);
    assert.ok(box?.visible && box.width > 0 && box.height > 0, 'Missing, duplicate or obscured: ' + selector);
    return box;
  }
  return {
    evaluate, rect, shot: capture,
    async sample(label, masks) {
      const png = await capture(label);
      const image = JSON.stringify(png.toString('base64'));
      const pixels = await evaluate(`(${measureFrame})(${image}, ${JSON.stringify(masks)})`);
      samples[label] = pixels;
      return pixels;
    },
    samples,
    async state(expected) {
      const actual = await evaluate("document.querySelector('output').textContent");
      assert.equal(actual, expected, 'Expected state ' + expected + ', got ' + actual);
    },
    async seek(ms) {
      const actual = await evaluate(`(() => {
        const stage = document.querySelector('ag-motion-stage');
        stage.seek(${ms});
        return stage.getState().timeMs;
      })()`);
      assert.equal(actual, ms);
    },
    async click(action) {
      const b = await rect('[data-action="' + action + '"]');
      assert.ok(b.width >= 44 && b.height >= 44, 'Undersized control: ' + action);
      const point = { x: b.x + b.width / 2, y: b.y + b.height / 2, button: 'left', clickCount: 1 };
      for (const type of ['mousePressed', 'mouseReleased']) {
        await client.send('Input.dispatchMouseEvent', { type, ...point });
      }
    },
    async key(code, type) {
      const key = code === 'Space' ? ' ' : code;
      for (const event of type ? [type] : ['keyDown', 'keyUp']) {
        await client.send('Input.dispatchKeyEvent', { type: event, key, code: code === 'r' ? 'KeyR' : code });
      }
    },
  };
}
