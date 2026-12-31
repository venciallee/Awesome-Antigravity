import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { runDesignProbe } from '../src/eval/index.ts';
import { compileStandaloneBoardPreviewHtml } from '../src/export/board-preview.ts';
import { findChromiumBinary, RawCdpClient } from '../src/export/cdp.ts';
import { upsertBoard } from '../src/storage/workspace.ts';

test(
  'single responsive web surfaces fill available height in review and standalone without trapping long content',
  { skip: !findChromiumBinary() },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'reflow-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const pluginRoot = resolve(import.meta.dirname, '../..');
    const html = '<main data-mobile-layout="reflow"><div>Page</div></main>';
    for (const id of ['short', 'long', 'multiple', 'fixed', 'doc', 'imported', 'ordinary']) {
      upsertBoard(root, {
        id,
        platform: 'web',
        w: 640,
        h: 540,
        dominantBg: '#fafafa',
        tags: id === 'imported' ? ['source-layout'] : [],
        html:
          id === 'multiple'
            ? html + '<footer>End</footer>'
            : id === 'ordinary'
              ? '<main>Page</main>'
              : id === 'doc'
                ? html.replace('<main', '<main data-doc-type="report"')
                : html,
        css:
          'main{min-height:100%;background:#123456}div{height:' +
          (id === 'long' ? 1260 : 80) +
          'px}' +
          (id === 'fixed' ? 'main{height:180px;min-height:0}' : ''),
      });
    }
    const client = new RawCdpClient({ width: 640, height: 540 });
    await client.launch();
    try {
      for (const id of ['short', 'long', 'multiple', 'fixed', 'doc', 'imported', 'ordinary']) {
        const page = compileStandaloneBoardPreviewHtml(root, id, { pluginRoot }).html;
        await client.navigate('about:blank');
        await client.setContent(page);
        for (const [w, h] of [
          [640, 540],
          [320, 740],
        ]) {
          await client.setViewport(w!, h!, 1, false);
          await client.waitReady();
          const [mode, height, width, atEnd] = await client.evaluate<
            [string, number, number, boolean]
          >(`(()=>{
 const main=document.querySelector('main');
 const r=main.getBoundingClientRect();
 window.scrollTo(0,document.scrollingElement.scrollHeight);
 const end=Math.abs(main.getBoundingClientRect().bottom-innerHeight)<=1;
 window.scrollTo(0,0);
 return [getComputedStyle(main.parentElement).display,r.height,r.width,end]
 })()`);
          assert.equal(width, w, id);
          if (['short', 'long', 'fixed'].includes(id)) {
            assert.equal(mode, 'grid', id);
            assert.equal(height, id === 'short' ? h : id === 'long' ? 1260 : 180, id);
            if (id !== 'fixed') assert.equal(atEnd, true, id);
          } else assert.notEqual(mode, 'grid', id);
        }
      }
      const r = await runDesignProbe(root, { boardIds: ['short'], layers: [1, 3], saveDraft: true });
      const png = readFileSync(join(root, '.design/.eval', r.proof!.runId, 'shots/short.png')).toString(
        'base64',
      );
      const sample =
        await client.evaluate(`(async()=>{const im=new Image();im.src='data:image/png;base64,${png}';await im.decode();
     const can=document.createElement('canvas');can.width=im.width;can.height=im.height;
     const ctx=can.getContext('2d');ctx.drawImage(im,0,0);
     return [...ctx.getImageData(120,im.height-20,1,1).data];
   })()`);
      assert.deepEqual(sample, [18, 52, 86, 255]);
    } finally {
      await client.close();
    }
  },
);
