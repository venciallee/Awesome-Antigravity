import { replyText } from './reply-text.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { upsertBoard } from '../src/storage/workspace.ts';

test(
  'action spacing distinguishes icon boxes, hit boxes, metadata and a wrapped glyph',
  { skip: !findChromiumBinary() },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'group-check-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const icon =
      '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>';
    const buttons = ['Move', 'Rotate', 'Hide']
      .map((s) => '<button aria-label="' + s + '">' + icon + '</button>')
      .join('');
    const group = (id: string, content = buttons) =>
      '<div data-ue-id="' + id + '">' + content + '<span>Secret value</span></div>';
    upsertBoard(root, {
      id: 'tools',
      platform: 'ios',
      w: 390,
      h: 844,
      html:
        '<main data-mobile-layout="reflow">' +
        group('editor') +
        group('rtl') +
        group('wide') +
        group('mixed', buttons.replace('></button>', '>Text</button>')) +
        group('hidden') +
        group('clipped') +
        '<button data-ue-id="summary"><span>Note</span>' +
        icon +
        '</button>' +
        '<button data-ue-id="more"><span>Field A</span><span>Field B</span>' +
        icon +
        '</button></main>',
      css: 'div,button{display:flex;align-items:center}button{width:46px;height:46px;padding:0;border:none;justify-content:center;flex:none}div span{margin-inline-start:4px} [data-ue-id=rtl]{direction:rtl} [data-ue-id=wide] span{margin-inline-start:24px} [data-ue-id=hidden]{display:none} [data-ue-id=clipped]{overflow:hidden;width:100px} [data-ue-id=more]{width:130px;height:auto;flex-wrap:wrap} [data-ue-id=more] span{width:62px} [data-ue-id=summary]{flex-wrap:wrap;width:140px;height:auto} [data-ue-id=summary] span{width:110px} @media(max-width:320px){[data-ue-id=summary]{width:116px} [data-ue-id=clipped]{display:none}}',
    });
    const server = createDesignMcpServer({ defaultWorkspaceRoot: root });
    const msg = await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'design_probe',
        arguments: { workspaceRoot: root, boardIds: ['tools'], layers: [1, 3] },
      },
    });
    const r = msg?.result as { isError?: boolean; content: { text: string }[] };
    assert(!r.isError, r.content[0]?.text);
    const layout = JSON.parse(readFileSync(join(root, '.design/.eval/latest.json'), 'utf8')).compositions
      .tools;
    assert.deepEqual(
      layout.actionSpacing.groups,
      ['editor', 'rtl', 'wide'].map((group) => ({
        group,
        span: 92,
        buttons: [46, 46, 46],
        icons: [16, 16, 16],
        gaps: [30, 30],
        labelGap: group === 'wide' ? 39 : 19,
      })),
    );
    assert.deepEqual(layout.actionSpacing.tails, [{ control: 'more', width: 130, tailWidth: 16 }]);
    assert.ok(
      layout.narrowTails.some(
        (g: { scale: number; tails: { control: string }[] }) =>
          g.scale === 1 && g.tails.some((t) => t.control === 'summary'),
      ),
    );
    assert.doesNotMatch(JSON.stringify(layout.actionSpacing), /Secret|Rotate/);
    const summary = replyText(r.content).split('\n').find((s) => s.includes('Inspect grouping'));
    assert.match(summary ?? '', /editor/);
    assert.doesNotMatch(summary ?? '', /"wide"/);
  },
);
