import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findChromiumBinary, RawCdpClient } from '../src/export/cdp.ts';
import { inspectTextScale } from '../src/eval/cdp-probes.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { reviewBatch } from '../src/eval/review.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { ensureDesignWorkspace, sha256Hex } from '../src/storage/topology.ts';

const browser = { skip: !findChromiumBinary() };
const html = '<div aria-hidden="true" inert data-ue-id="surface">Evening session</div>';
const css =
  '[data-ue-id="surface"]{font:1rem/1.2 sans-serif;color:black;background:white;width:270px;height:22px;overflow:hidden}';

test(
  'a text stress capture uses the failed scale and restores all root styles even on a write error',
  browser,
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'scale-frame-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const client = new RawCdpClient({ width: 480, height: 600, stableRaster: true });
    await client.launch();
    try {
      await client.setContent(
        '<!doctype html><html style="--dt-scale: 1; font-size:100%; color:green"><head><style>' +
          css +
          '</style></head><body>' +
          html +
          '</body></html>',
      );
      const style = () => client.evaluate("document.documentElement.getAttribute('style')");
      const initial = await style();
      const regular = await client.screenshot({ format: 'png' });
      const a = await inspectTextScale(client, 'regular', 480, 1, root);
      assert.equal(a.textScaleCapture, undefined);
      assert.equal(a.clippedCount, 0);
      const b = await inspectTextScale(client, 'changed', 480, 1.35, root);
      assert.equal(b.firstClip?.inactive, true);
      assert.ok(b.firstClip!.extra > 2);
      assert.equal(b.firstClippedUeId, 'surface');
      assert.equal(b.textScaleCapture?.percent, 135);
      const bytes = readFileSync(join(root, b.textScaleCapture!.file));
      assert.equal(sha256Hex(bytes), b.textScaleCapture!.sha256);
      assert(!regular.equals(bytes));
      assert.equal(await style(), initial);
      const blocked = join(root, 'blocked');
      writeFileSync(blocked, 'file');
      await assert.rejects(inspectTextScale(client, 'failure', 480, 1.35, blocked));
      assert.equal(await style(), initial);
      assert(regular.equals(await client.screenshot({ format: 'png' })));
    } finally {
      await client.close();
    }
  },
);

test(
  'a failing enlarged view is in the review inventory and a changed image invalidates the batch',
  browser,
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'scale-review-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    ensureDesignWorkspace(root, { activePacks: [] });
    upsertBoard(root, { id: 'listing', platform: 'web', html, css, w: 480, h: 600 });
    const result = await runDesignProbe(root, { boardIds: ['listing'] });
    const finding = result.findings.find((f) => f.id === 'TYPE-CLAMP-01' && f.textScaleCapture);
    assert.equal(finding?.severity, 'P0');
    assert.match(finding!.message, /inert/);
    const run = result.proof!.runId,
      frame = finding!.textScaleCapture!;
    const page = reviewBatch(root, run);
    assert(page.images.some((i) => i.file.endsWith(frame.file) && i.action === 'text-scale/135'));
    const path = join(root, '.design/.eval', run, frame.file);
    writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.from('modified')]));
    assert.throws(() => reviewBatch(root, run), /changed|invalid/);
  },
);
