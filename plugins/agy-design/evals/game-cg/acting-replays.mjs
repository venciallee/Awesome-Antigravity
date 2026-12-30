import assert from 'node:assert/strict';

// Measure the composited stage, including occlusion. Regions use the 320 × 180 fixture coordinates.
// Each mask is [RGB, left, right, top, bottom] with exclusive right and bottom bounds.
export function measureFrame(png, masks) {
  const image = new Image();
  image.src = 'data:image/png;base64,' + png;
  return image.decode().then(() => {
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    if (image.width !== 320 || image.height !== 180) throw new Error('Unexpected frame size');
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, 320, 180).data;
    const results = {};
    for (const [id, [rgb, x0 = 0, x1 = 320, y0 = 0, y1 = 180]] of Object.entries(masks)) {
      let left = 320, right = 0, top = 180, bottom = 0, count = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = 4 * (320 * y + x);
        if (Math.abs(pixels[i] - (rgb >> 16)) > 3 ||
            Math.abs(pixels[i + 1] - ((rgb >> 8) & 255)) > 3 ||
            Math.abs(pixels[i + 2] - (rgb & 255)) > 3) continue;
        left = Math.min(x, left);
        right = Math.max(x + 1, right);
        top = Math.min(y, top);
        bottom = Math.max(y + 1, bottom);
        count++;
      }
      results[id] = count ? { left, right, top, bottom, count, x: (left + right) / 2 } : null;
    }
    return results;
  });
}


export const actingReplays = {
  async G06({ click, seek, sample, state }) {
    const masks = { toe: [0xfff2d8], heel: [0xffc66d, 0, 90], seam: [0x8debd1, 0, 160] };
    await click('step');
    const start = await sample('plant', masks);
    const edge = start.seam.x;
    assert.equal(start.toe.right, edge);
    for (const t of [150, 300, 450, 600]) {
      await seek(t);
      const { toe, heel, seam } = await sample('support-' + t, masks);
      assert.ok(seam.x === edge && Math.abs(toe.right - edge) <= 3 &&
        Math.abs(toe.bottom - seam.top) <= 2, 'Support slipped relative to seam');
      if (t === 600) assert.ok(heel.bottom < seam.top - 9, 'Heel did not roll off');
    }
    await click('stop');
    await seek(900);
    await state('moving');
    const swing = await sample('swing', masks);
    assert.ok(swing.toe.bottom < swing.seam.top - 20);
    await seek(1200);
    await state('settled');
    const end = await sample('stop', { toe: masks.toe, seam: [0x8debd1, 160] });
    assert.equal(end.toe.right, end.seam.x);
    assert.equal(end.toe.bottom, end.seam.top);
    await click('reset');
    await state('ready');
    assert.deepEqual(await sample('reset', masks), start);
    await click('step');
    await seek(600);
    await sample('roll', masks);
  },

  async G07({ click, seek, state, sample }) {
    const masks = { face: [0xc6805a], a: [0x10151d, 0, 160], b: [0x10151d, 160] };
    for (const [cue, choice, wrong, sign] of [['west', 'left', 'right', -1], ['east', 'right', 'left', 1]]) {
      await click(cue);
      const start = await sample(cue + '-start', masks);
      await seek(400);
      const aim = await sample(cue + '-aim', masks);
      assert.equal(aim.face.x, start.face.x, 'Head moved before gaze');
      for (const eye of ['a', 'b']) {
        assert.ok(sign * (aim[eye].x - start[eye].x) >= 8, 'Pupils did not lead toward exit');
      }
      await seek(1100);
      const end = await sample(cue + '-turn', masks);
      assert.ok(sign * (end.face.x - start.face.x) > 10);
      await click(wrong);
      await state('retry');
      await click(cue);
      await seek(400);
      await click(choice);
      await state('safe');
    }
  },

  async C06({ click, seek, sample }) {
    const masks = { iris: [0x183e44], cheek: [0xde755f], mouth: [0x842f43] };
    const takes = [];
    for (const take of ['open', 'guarded']) {
      await click(take);
      const rest = await sample(take + '-rest', masks);
      await seek(640);
      const half = await sample(take + '-half', masks);
      assert.ok(half.iris.count < rest.iris.count && half.iris.count > 0);
      assert.equal(half.iris.right - half.iris.left, rest.iris.right - rest.iris.left);
      await seek(700);
      assert.equal((await sample(take + '-blink', masks)).iris, null, 'Incomplete blink');
      await seek(1500);
      const hold = await sample(take + '-hold', masks);
      assert.ok(hold.mouth.top < rest.mouth.top && hold.iris.count > half.iris.count);
      assert.equal(hold.iris.x, rest.iris.x);
      await seek(0);
      assert.deepEqual(await sample(take + '-rewind', masks), rest);
      takes.push(hold);
    }
    assert.ok(takes[0].cheek.top < takes[1].cheek.top - 3 &&
      takes[0].iris.count < takes[1].iris.count, 'Only the mouth changed');
    await seek(1500);
    assert.deepEqual(await sample('replay', masks), takes[1]);
  },

  async C07({ seek, sample }) {
    const masks = { ball: [0x7498ac], cup: [0xb57453], glint: [0xfff2ce],
      diffuse: [0xdf9e6d], shadow: [0x101724, 0, 160, 137], cupShadow: [0x101724, 160, 320, 137], table: [0x4c6770] };
    const left = await sample('left', masks);
    await seek(1000);
    const blocked = await sample('blocked', masks);
    await seek(2000);
    const right = await sample('right', masks);
    for (const part of ['ball', 'cup', 'table']) {
      for (const edge of ['left', 'right', 'top', 'bottom']) {
        assert.equal(left[part][edge], blocked[part][edge]);
        assert.equal(left[part][edge], right[part][edge]);
      }
    }
    assert.ok(!blocked.glint && !blocked.diffuse && blocked.shadow.count < left.shadow.count);
    for (const [frame, side] of [[left, -1], [right, 1]]) {
      assert.ok(side * (frame.glint.x - frame.ball.x) > 10);
      assert.ok(side * (frame.diffuse.x - frame.cup.x) > 10);
      assert.ok(frame.diffuse.count > 5 * frame.glint.count);
      assert.ok(side * (frame.shadow.x - frame.ball.x) < -20 &&
        side * (frame.cupShadow.x - frame.cup.x) < -20, 'Shadow did not oppose light');
    }
  },

  async X03({ click, seek, sample, state }) {
    const masks = { token: [0xffc275], seat: [0x65cbbc], left: [0xe5744d, 0, 125], right: [0xe5744d, 125] };
    const seated = await sample('start', masks);
    assert.equal(seated.token.bottom, seated.seat.top);
    await click('lift');
    await seek(250);
    await click('cancel');
    await seek(300);
    assert.deepEqual(await sample('cancel-early', masks), seated);
    await click('move');
    await click('lift');
    await seek(900);
    await state('out');
    const missed = await sample('miss', masks);
    assert.ok(missed.token.left > missed.right.right && missed.token.bottom === missed.seat.top);
    await click('move');
    await click('lift');
    const check = async (label, t) => {
      await seek(t);
      const { token, seat, left, right } = await sample(label, masks);
      const gap = token.left - left.right;
      assert.equal(gap, right.left - token.right);
      assert.ok(gap >= 0 && token.bottom <= seat.top);
      if (token.bottom < seat.top) {
        assert.ok(gap === 0 && left.bottom > token.top && right.bottom > token.top &&
          left.top < token.bottom && right.top < token.bottom, 'Lift without opposed contact');
      }
      return [gap, seat.top - token.bottom];
    };
    assert.ok((await check('approach', 350))[0] > 0);
    assert.deepEqual(await check('grip', 500), [0, 0]);
    assert.ok((await check('raised', 950))[1] > 20);
    await click('cancel');
    assert.ok((await check('return', 150))[1] > 0);
    assert.deepEqual(await check('set-down', 400), [0, 0]);
    assert.ok((await check('release', 900))[0] > 0);
    await seek(1000);
    assert.deepEqual(await sample('reset', masks), seated);
    await click('lift');
    assert.deepEqual(await check('retry', 1400), [0, 70]);
  },
};
