import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unionArea } from '../src/eval/geometry.ts';
import { buildDomAuditScript } from '../src/eval/cdp-probes.ts';
import { findChromiumBinary, RawCdpClient } from '../src/export/cdp.ts';

test('box area is independent of overlap, order, coincident edges and fractional translation', () => {
  const group = [
    { left: 0, right: 4, top: 0, bottom: 4 },
    { left: 2, right: 6, top: 2, bottom: 6 },
    { left: 4, right: 5, top: 0, bottom: 2 },
  ];
  assert.equal(unionArea([...group, ...group]), 30);
  assert.equal(
    unionArea(
      group
        .reverse()
        .map((b) => ({
          left: b.left + 0.5,
          right: b.right + 0.5,
          top: b.top - 3.75,
          bottom: b.bottom - 3.75,
        })),
    ),
    30,
  );
  assert.equal(unionArea([{ left: 4, right: 4, top: 2, bottom: 100 }]), 0);
  // Compare with an independent discrete mask, not another sweep.
  for (let seed = 0; seed < 17; seed++) {
    const cells = new Set<number>();
    const boxes = Array.from({ length: 22 }, (_, i) => {
      const left = (37 * i + seed) % 29,
        top = (3 * i + 5 * seed) % 19,
        right = left + (i % 7) + 1,
        bottom = top + ((seed + i) % 8) + 1;
      for (let x = left; x < right; x++) for (let y = top; y < bottom; y++) cells.add(x * 100 + y);
      return { left, right, top, bottom };
    });
    assert.equal(unionArea(boxes), cells.size);
  }
});

test(
  'density follows visible bounds, still flags saturated surfaces and honors scroll boundaries',
  { skip: !findChromiumBinary() },
  async () => {
    const board = {
      id: 'demo',
      label: 'Demo',
      platform: 'web',
      x: 0,
      y: 0,
      w: 800,
      h: 640,
      renderMode: 'shadow-static',
      file: 'boards/demo.html',
      contentHash: 'demo',
    } as const;
    const c = new RawCdpClient({ width: 800, height: 640 });
    const script = buildDomAuditScript(board, [], []);
    const check = async (html: string) => {
      await c.setContent('<!doctype html><body style="margin:0">' + html + '</body>');
      const a = await c.evaluate<{
        density: { openPct: number };
        hierarchyFindings: { id: string; severity: string }[];
      }>(script);
      return [a.density.openPct, a.hierarchyFindings.find((f) => f.id === 'HIER-SPACE-01')?.severity];
    };
    const bars = (n: number, h: number, offset = 0) =>
      Array.from(
        { length: n },
        (_, i) =>
          '<button aria-label="sample" style="padding:0;border:0;display:block;position:absolute;width:800px;height:' +
          h +
          'px;top:' +
          ((i * 640) / n + offset) +
          'px"></button>',
      ).join('');
    try {
      await c.launch();
      assert.deepEqual(await check(bars(16, 4)), [90, undefined]);
      assert.deepEqual(await check(bars(8, 40, 1)), [50, undefined]);
      assert.deepEqual(await check(bars(16, 32)), [20, 'P2']);
      assert.deepEqual(await check(bars(16, 40)), [0, 'P1']);
      assert.deepEqual(
        await check(
          '<section style="height:160px;overflow:auto"><button style="height:640px;width:800px;display:block"></button></section>',
        ),
        [75, undefined],
      );
      assert.deepEqual(
        await check(
          '<section style="height:120px;overflow:hidden"><button style="position:fixed;inset:0"></button></section>',
        ),
        [0, 'P1'],
      );
    } finally {
      await c.close();
    }
  },
);
