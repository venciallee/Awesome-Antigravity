import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { inventory } from '../src/eval/review.ts';

test('a joint probe retains separate crops for two boards with the same cleaned name',
  { skip: !findChromiumBinary() }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'board-crops-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    ensureDesignWorkspace(root);
    const boardIds = ['陶杯', '铜铃'];
    for (const [i, id] of boardIds.entries()) {
      upsertBoard(root, {
        id, w: 480, h: 640, platform: 'doc',
        html: '<article data-doc-type="poster" data-preview-crop="1:1"><strong data-composition="title">Study</strong></article>',
        css: 'article{height:640px;background:' + (i ? '#afa' : '#faf') + '}',
      });
    }
    const run = await runDesignProbe(root, { boardIds });
    const crops = inventory(root, run.proof!.runId).images.filter(image => image.file.startsWith('crops/'));
    assert.equal(new Set(crops.map(image => image.file)).size, 2);
    assert.equal(new Set(crops.map(image => image.sha256)).size, 2);
  });
