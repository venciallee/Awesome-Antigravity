import { replyText } from './reply-text.ts';
import { test } from 'node:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { findChromiumBinary, RawCdpClient } from '../src/export/cdp.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { runDesignProbe, type RunDesignProbeResult } from '../src/eval/index.ts';
import { inventory } from '../src/eval/review.ts';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';

const browser = { skip: !findChromiumBinary() };
test(
  'plain label study preserves source, compares actual pixels and excludes controls and minority accents',
  browser,
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'row-trial-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    ensureDesignWorkspace(root, { activePacks: [] });
    const boardIds = ['tags', 'minority', 'control', 'cropped'];
    for (const id of boardIds) {
      upsertBoard(root, {
        id,
        platform: 'web',
        w: 390,
        h: 600,
        html:
          '<main><ul>' +
          Array.from(
            { length: 7 },
            (_, i) =>
              '<li>Edition ' +
              i +
              ' <span ' +
              (id === 'control' ? 'tabindex="0"' : '') +
              ' class="' +
              (id === 'minority' && i >= 3 ? 'quiet' : 'chip') +
              '">Level ' +
              i +
              '</span></li>',
          ).join('') +
          '</ul></main>',
        css:
          'li{display:block;height:70px}ul{margin:0;padding:0}span{display:inline-block;border-radius:10px;padding:4px 8px}.chip{background-color:#cef}' +
          (id === 'cropped' ? 'ul{height:145px;overflow:auto}' : ''),
      });
    }
    const file = join(root, '.design/boards/tags.html'),
      initial = readFileSync(file);
    const service = createDesignMcpServer({ defaultWorkspaceRoot: root });
    const reply = await service.handleMessage({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'design_probe', arguments: { workspaceRoot: root, boardIds, layers: [1, 3] } },
    });
    const result = reply?.result as { content: { text: string }[]; structuredContent: RunDesignProbeResult };
    assert.match(replyText(result.content), /temporary plain labels/);
    const res = result.structuredContent,
      trial = res.compositions?.tags?.labelStudy;
    assert(trial);
    assert.equal(trial.labels, 7);
    assert.equal(trial.complete, 7);
    assert.notEqual(trial.images[0]!.sha256, trial.images[1]!.sha256);
    assert(!JSON.stringify(trial).includes('Level'));
    for (const id of boardIds.slice(1)) assert.equal(res.compositions?.[id]?.labelStudy, undefined, id);
    assert.deepEqual(readFileSync(file), initial);
    assert(!inventory(root, res.proof!.runId).images.some((i) => i.file.includes('studies/')));
  },
);

test(
  'repeated facts use current frame and scope, including after clicks and keyboard input',
  browser,
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'frame-facts-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    ensureDesignWorkspace(root, { activePacks: [] });
    const boardIds = ['opening', 'click', 'shortcut', 'matched'];
    for (const id of boardIds) {
      upsertBoard(root, {
        id,
        platform: 'web',
        w: 410,
        h: 650,
        html:
          '<main data-entity="library"><span data-ue-id="badge" data-fact="size">eight entries</span><section><span data-ue-id="total" data-fact="size">' +
          (id === 'opening' ? 'six entries' : 'eight entries') +
          '</span></section>' +
          ['filter', 'unit', 'locale', 'revision', 'entity']
            .map((k) => '<b data-fact="size" data-' + k + '="different">other</b>')
            .join('') +
          '<span hidden data-fact="size">old</span><div style="height:1px;overflow:hidden"><div style="height:70px"></div><b data-fact="size">clipped</b></div><button data-ue-id="refresh" data-action="refresh">Refresh</button></main>',
        logicJs:
          "const update=()=>{boardRoot.querySelector('section span').textContent='none left';" +
          (id === 'matched' ? "boardRoot.querySelector('main > span').textContent='none left';" : '') +
          "};onAction('refresh',()=>{" +
          (id === 'click' || id === 'matched' ? 'update();' : '') +
          '});' +
          (id === 'shortcut' ? 'window.onkeydown=update;' : ''),
      });
    }
    const r = await runDesignProbe(root, {
      boardIds,
      layers: [3],
      saveDraft: true,
      interactionChecks: ['click', 'matched'].map((boardId) => ({
        boardId,
        click: 'refresh',
        expect: [{ ueId: 'total', text: 'none left', change: 'updates' }],
      })),
      playbackChecks: [{ boardId: 'shortcut', keyDown: 'e', expect: { ueId: 'total', text: 'none left' } }],
    });
    const issues = r.findings.filter((f) => f.id === 'STATE-FACT-DRIFT');
    assert.deepEqual(issues.map((f) => f.boardId).sort(), ['click', 'opening', 'shortcut']);
    assert(!JSON.stringify(issues).includes('none left'));
    assert(issues.every((f) => f.ueId === 'total' && f.severity === 'P2'));
    assert.match(issues.find((f) => f.boardId === 'click')!.message, /steps\/step-/);
    assert.match(issues.find((f) => f.boardId === 'shortcut')!.message, /playback\//);
    assert(r.interactions!.filter((s) => s.mode === 'journey').every((s) => s.passed));
  },
);

test(
  'review captures keep the authored background below short content without painting over the page',
  browser,
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'canvas-fill-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    ensureDesignWorkspace(root, { activePacks: [] });
    const boardIds = ['dark', 'custom'];
    for (const id of boardIds)
      upsertBoard(root, {
        id,
        platform: 'web',
        w: 400,
        h: 400,
        dominantBg: '#123456',
        html: '<main style="height:80px;background:#fafafa">Collection</main>',
        css: id === 'custom' ? 'body{background:#654321}' : '',
      });
    const r = await runDesignProbe(root, { boardIds, layers: [1, 3], saveDraft: true });
    const client = new RawCdpClient({ width: 400, height: 400 });
    await client.launch();
    try {
      for (const id of boardIds) {
        const path = join(root, '.design/.eval', r.proof!.runId, 'shots', id + '.png');
        const data = readFileSync(path).toString('base64');
        const colors = await client.evaluate(`(async()=>{
        const image=new Image();image.src='data:image/png;base64,${data}';await image.decode();
        const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
        const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
        return [30,image.height-30].map(y=>Array.from(ctx.getImageData(image.width-30,y,1,1).data).slice(0,3));
      })()`);
        assert.deepEqual(colors, [[250, 250, 250], id === 'custom' ? [101, 67, 33] : [18, 52, 86]]);
      }
    } finally {
      await client.close();
    }
  },
);
