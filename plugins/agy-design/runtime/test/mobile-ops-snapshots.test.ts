import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import {
  applyOps,
  deleteElementInHtml,
  ensureDesignWorkspace,
  insertElementInHtml,
  listSnapshots,
  readBoardSource,
  setBoardStatus,
  toggleElementLockInHtml,
  upsertBoard,
} from '../src/storage/workspace.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Mobile Direct-Editing Ops (el.insert, el.delete, el.toggleLock)', () => {
  it('inserts all 4 semantic Light-DOM element kinds (text, frame, rect, sticky) with stable data-ue-id and zero Google Fonts', () => {
    const ws = makeTempDir('ag-mobile-ops-');
    ensureDesignWorkspace(ws, { title: 'Mobile Editor' });
    upsertBoard(ws, {
      id: 'home-ios',
      label: '01 Home',
      platform: 'ios',
      html: '<main data-ue-id="root-home"><h1 data-ue-id="hero-title">Dashboard</h1><div data-ue-id="stack-slot"></div></main>\n',
    });

    const res = applyOps(ws, [
      {
        type: 'el.insert',
        boardId: 'home-ios',
        parentUeId: 'stack-slot',
        elementKind: 'text',
        ueId: 'mob-text-1',
        text: 'Weekly Summary',
        styles: {
          'font-size': '17px',
          'font-family': 'https://fonts.googleapis.com/css2?family=Inter',
        },
      },
      {
        type: 'el.insert',
        boardId: 'home-ios',
        parentUeId: 'stack-slot',
        elementKind: 'frame',
        ueId: 'mob-frame-1',
        text: 'Metrics Card',
        styles: { 'border-radius': '20px' },
      },
      {
        type: 'el.insert',
        boardId: 'home-ios',
        elementKind: 'rect',
        ueId: 'mob-rect-1',
        styles: { background: '#2563EB' },
      },
      {
        type: 'el.insert',
        boardId: 'home-ios',
        elementKind: 'sticky',
        text: 'Check safe-area spacing',
      },
    ]);

    assert.equal(res.ok, true);
    assert.equal(res.appliedCount, 4);
    assert.deepEqual(res.changedBoardIds, ['home-ios']);
    assert.equal(res.insertedUeIds?.length, 4);
    assert.equal(res.insertedUeIds?.[0], 'mob-text-1');
    assert.equal(res.insertedUeIds?.[1], 'mob-frame-1');
    assert.equal(res.insertedUeIds?.[2], 'mob-rect-1');
    assert.match(res.insertedUeIds?.[3] ?? '', /^ue-sticky-/);

    const { source } = readBoardSource(ws, 'home-ios');
    assert.ok(source.includes('<p data-ue-id="mob-text-1" data-ue-kind="text">Weekly Summary</p>'));
    assert.ok(source.includes('<section data-ue-id="mob-frame-1" data-ue-kind="frame">Metrics Card</section>'));
    assert.ok(source.includes('<div data-ue-id="mob-rect-1" data-ue-kind="rect" role="presentation"></div>'));
    assert.ok(source.includes(`data-ue-id="${res.insertedUeIds?.[3]}" data-ue-kind="sticky">Check safe-area spacing</aside>`));

    // Zero Google Fonts leakage & styles stored in #ue-overrides so el.setStyle overrides cleanly
    assert.equal(/fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(source), false);
    assert.ok(source.includes('[data-ue-id="mob-text-1"]'));
    assert.ok(source.includes('font-size: 17px;'));
    assert.ok(source.includes('[data-ue-id="mob-rect-1"]'));
    assert.ok(source.includes('background: #2563EB;'));

    // Subsequent el.setStyle cleanly updates the inserted element's rule
    const styleRes = applyOps(ws, [
      { type: 'el.setStyle', boardId: 'home-ios', ueId: 'mob-rect-1', styles: { background: '#10B981' } },
    ]);
    assert.equal(styleRes.ok, true);
    const afterStyle = readBoardSource(ws, 'home-ios').source;
    assert.ok(afterStyle.includes('background: #10B981;'));
    assert.equal(afterStyle.includes('background: #2563EB;'), false);
  });

  it('toggles data-ue-locked cleanly and deletes elements along with orphaned override CSS rules', () => {
    const ws = makeTempDir('ag-mobile-lock-del-');
    ensureDesignWorkspace(ws, { title: 'Lock & Delete' });
    upsertBoard(ws, {
      id: 'screen-a',
      label: '01 Screen A',
      platform: 'ios',
      html: '<main data-ue-id="root"><div data-ue-id="card-1"><p data-ue-id="inner-p">Body</p></div></main>\n',
    });

    // Lock element
    const lockRes = applyOps(ws, [
      { type: 'el.toggleLock', boardId: 'screen-a', ueId: 'card-1', locked: true },
    ]);
    assert.equal(lockRes.ok, true);
    let src = readBoardSource(ws, 'screen-a').source;
    assert.ok(src.includes('data-ue-id="card-1" data-ue-locked="true"'));

    // Idempotent lock does not duplicate attribute
    applyOps(ws, [{ type: 'el.toggleLock', boardId: 'screen-a', ueId: 'card-1', locked: true }]);
    src = readBoardSource(ws, 'screen-a').source;
    assert.equal((src.match(/data-ue-locked=/g) ?? []).length, 1);

    // Unlock removes data-ue-locked
    applyOps(ws, [{ type: 'el.toggleLock', boardId: 'screen-a', ueId: 'card-1', locked: false }]);
    src = readBoardSource(ws, 'screen-a').source;
    assert.equal(src.includes('data-ue-locked'), false);

    // Insert + style + delete cleans up element and its CSS override rule
    applyOps(ws, [
      { type: 'el.insert', boardId: 'screen-a', elementKind: 'rect', ueId: 'temp-box', styles: { width: '160px' } },
    ]);
    assert.ok(readBoardSource(ws, 'screen-a').source.includes('data-ue-id="temp-box"'));

    const delRes = applyOps(ws, [
      { type: 'el.delete', boardId: 'screen-a', ueId: 'temp-box' },
      { type: 'el.delete', boardId: 'screen-a', ueId: 'card-1' },
    ]);
    assert.equal(delRes.ok, true);
    const afterDel = readBoardSource(ws, 'screen-a').source;
    assert.equal(afterDel.includes('temp-box'), false);
    assert.equal(afterDel.includes('card-1'), false);
    assert.equal(afterDel.includes('inner-p'), false);
    assert.ok(afterDel.includes('data-ue-id="root"'));
  });

  it('enforces ERR_BOARD_FROZEN on approved boards and OCC_CONFLICT on stale expectedContentHash', async () => {
    const ws = makeTempDir('ag-mobile-freeze-');
    ensureDesignWorkspace(ws, { title: 'Freeze Guard' });
    const { board } = upsertBoard(ws, {
      id: 'approved-screen',
      label: '01 Approved',
      platform: 'ios',
      html: '<main data-ue-id="root"><p data-ue-id="p1">Stable</p></main>\n',
    });

    // Stale expectedContentHash rejected before approval
    assert.throws(
      () =>
        applyOps(ws, [
          {
            type: 'el.insert',
            boardId: 'approved-screen',
            elementKind: 'text',
            text: 'Oops',
            expectedContentHash: 'deadbeef0000',
          },
        ]),
      (err: Error & { code?: string }) => err.code === 'OCC_CONFLICT',
    );

    assert.throws(
      () =>
        applyOps(ws, [
          {
            type: 'el.toggleLock',
            boardId: 'approved-screen',
            ueId: 'p1',
            locked: true,
            expectedContentHash: 'deadbeef0000',
          },
        ]),
      (err: Error & { code?: string }) => err.code === 'OCC_CONFLICT',
    );

    assert.throws(
      () =>
        applyOps(ws, [
          {
            type: 'el.delete',
            boardId: 'approved-screen',
            ueId: 'p1',
            expectedContentHash: 'deadbeef0000',
          },
        ]),
      (err: Error & { code?: string }) => err.code === 'OCC_CONFLICT',
    );

    // Freeze board as approved
    await setBoardStatus(ws, 'approved-screen', 'approved', { by: 'reviewer' });
    const frozenBefore = readBoardSource(ws, 'approved-screen').source;

    for (const op of [
      { type: 'el.insert', boardId: 'approved-screen', elementKind: 'sticky', text: 'Nope' } as const,
      { type: 'el.toggleLock', boardId: 'approved-screen', ueId: 'p1', locked: true } as const,
      { type: 'el.delete', boardId: 'approved-screen', ueId: 'p1' } as const,
    ]) {
      assert.throws(
        () => applyOps(ws, [op]),
        (err: Error & { code?: string }) => err.code === 'ERR_BOARD_FROZEN',
      );
    }

    assert.equal(readBoardSource(ws, 'approved-screen').source, frozenBefore);
    assert.equal(board.id, 'approved-screen');
  });

  it('handles pure HTML helper edge cases (collision suffixing & void tag lock)', () => {
    const base = '<div data-ue-id="wrap"><img data-ue-id="img-1" src="a.png" /><p data-ue-id="dup">A</p></div>';
    const ins = insertElementInHtml(base, { elementKind: 'text', ueId: 'dup', text: 'B' });
    assert.equal(ins.ueId, 'dup-2');
    const locked = toggleElementLockInHtml(ins.html, 'img-1', true);
    assert.ok(locked.includes('data-ue-id="img-1" src="a.png" data-ue-locked="true" />'));
    const deleted = deleteElementInHtml(locked, 'img-1');
    assert.equal(deleted.includes('img-1'), false);
  });
});

describe('Upgraded LOD-0 Snapshots & MCP Server Wiring', () => {
  it('returns real non-blank thumbnails for EVERY board (snapshots -> .eval/latest/shots -> deterministic SVG preview)', () => {
    const ws = makeTempDir('ag-mobile-snaps-');
    ensureDesignWorkspace(ws, { title: 'Snapshot Coverage' });

    upsertBoard(ws, {
      id: 'board-snap',
      label: '01 Snap Board',
      platform: 'ios',
      dominantBg: '#FAF9F5',
      html: '<main><h1>Overview</h1><p>Direct snapshot file</p></main>',
    });
    upsertBoard(ws, {
      id: 'board-eval',
      label: '02 Eval Shot Board',
      platform: 'android',
      dominantBg: '#F4F3EE',
      html: '<main><h1>Settings</h1><p>Captured during probe</p></main>',
    });
    upsertBoard(ws, {
      id: 'board-svg-ios',
      label: '03 Checkout iOS',
      platform: 'ios',
      dominantBg: '#141413',
      html: '<main><h1>Order Review</h1><p>2 items ready to ship</p><button>Pay Now</button></main>',
    });
    upsertBoard(ws, {
      id: 'board-svg-mp',
      label: '04 MiniProgram Home',
      platform: 'miniprogram',
      dominantBg: '#FFFFFF',
      html: '<main><h1>Member Hub</h1><p>Points balance 1,280</p></main>',
    });
    upsertBoard(ws, {
      id: 'board-svg-deck',
      label: '05 Launch Deck',
      platform: 'deck',
      dominantBg: '#FAF9F5',
      html: '<section><h1>Q4 Architecture</h1><p>Zero-CDN runtime</p><p>Native handoff</p></section>',
    });

    // Write real JPEG bytes for board-snap and board-eval
    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    writeFileSync(join(ws, '.design', 'snapshots', 'board-snap.jpg'), fakeJpeg);
    mkdirSync(join(ws, '.design', '.eval', 'latest', 'shots'), { recursive: true });
    writeFileSync(join(ws, '.design', '.eval', 'latest', 'shots', 'board-eval.jpg'), fakeJpeg);

    const snaps = listSnapshots(ws);
    assert.equal(snaps.length, 5, 'Every board must have a non-blank LOD-0 thumbnail');

    const byId = new Map(snaps.map((s) => [s.boardId, s]));

    assert.equal(byId.get('board-snap')?.source, 'snapshot');
    assert.equal(byId.get('board-snap')?.mimeType, 'image/jpeg');
    assert.ok(byId.get('board-snap')?.dataUri.startsWith('data:image/jpeg;base64,'));

    assert.equal(byId.get('board-eval')?.source, 'eval-shot');
    assert.equal(byId.get('board-eval')?.mimeType, 'image/jpeg');
    assert.ok(byId.get('board-eval')?.dataUri.startsWith('data:image/jpeg;base64,'));

    for (const id of ['board-svg-ios', 'board-svg-mp', 'board-svg-deck']) {
      const entry = byId.get(id);
      assert.ok(entry, `Missing SVG fallback thumbnail for ${id}`);
      assert.equal(entry.source, 'svg-preview');
      assert.equal(entry.mimeType, 'image/svg+xml');
      assert.ok(entry.dataUri.startsWith('data:image/svg+xml;base64,'));
      const decodedSvg = Buffer.from(entry.dataUri.replace('data:image/svg+xml;base64,', ''), 'base64').toString('utf8');
      assert.ok(decodedSvg.startsWith('<svg ') && decodedSvg.endsWith('</svg>'));
      assert.equal(/fonts\.googleapis|fonts\.gstatic|<script|@import|href=["']https?:\/\//i.test(decodedSvg), false);
    }

    // Verify real title, dark dominantBg, and CTA text appear in board-svg-ios preview
    const iosSvg = Buffer.from(
      byId.get('board-svg-ios')!.dataUri.replace('data:image/svg+xml;base64,', ''),
      'base64',
    ).toString('utf8');
    assert.ok(iosSvg.includes('Order Review'));
    assert.ok(iosSvg.includes('#141413'));
    assert.ok(iosSvg.includes('Pay Now'));

    // Deterministic output across consecutive calls
    const snaps2 = listSnapshots(ws);
    assert.equal(snaps2.find((s) => s.boardId === 'board-svg-ios')?.dataUri, byId.get('board-svg-ios')?.dataUri);
  });

  it('enforces snapshot hash freshness, removes hardcoded #D97757 default, and extracts real button accent colors', () => {
    const ws = makeTempDir('ag-mobile-snap-fresh-');
    ensureDesignWorkspace(ws, { title: 'Freshness & Accent' });

    const { board: freshBoard } = upsertBoard(ws, {
      id: 'snap-fresh',
      label: 'Fresh Snapshot',
      platform: 'ios',
      dominantBg: '#FFFFFF',
      html: '<main><h1>Fresh</h1><button>Continue</button></main>',
    });
    const { board: staleBoard } = upsertBoard(ws, {
      id: 'snap-stale',
      label: 'Stale Snapshot',
      platform: 'ios',
      dominantBg: '#FFFFFF',
      html: '<main><h1>Updated Screen</h1><p>No orange default</p><button>Proceed</button></main>',
    });
    upsertBoard(ws, {
      id: 'accent-blue',
      label: 'Blue CTA',
      platform: 'web',
      dominantBg: '#FFFFFF',
      html: '<main><h1>Billing</h1><p>Manage plan</p><button style="background:#2563EB;color:#fff">Upgrade</button></main>',
    });
    upsertBoard(ws, {
      id: 'neutral-dark',
      label: 'Dark Neutral',
      platform: 'ios',
      dominantBg: '#111112',
      html: '<main><h1>Dark Mode</h1><p>Minimal surface</p><button>Done</button></main>',
    });

    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const snapDir = join(ws, '.design', 'snapshots');
    // Fresh snapshot with matching .hash sidecar -> must return source: 'snapshot'
    writeFileSync(join(snapDir, 'snap-fresh.jpg'), fakeJpeg);
    writeFileSync(join(snapDir, 'snap-fresh.hash'), `${freshBoard.contentHash}\n`, 'utf8');

    // Stale snapshot with mismatched .hash sidecar -> must skip stale JPEG and fall back to fresh svg-preview
    writeFileSync(join(snapDir, 'snap-stale.jpg'), fakeJpeg);
    writeFileSync(join(snapDir, 'snap-stale.hash'), '000000000000\n', 'utf8');
    assert.notEqual(staleBoard.contentHash, '000000000000');

    const snaps = listSnapshots(ws);
    const byId = new Map(snaps.map((s) => [s.boardId, s]));

    assert.equal(byId.get('snap-fresh')?.source, 'snapshot');
    assert.equal(byId.get('snap-fresh')?.mimeType, 'image/jpeg');

    // Stale snapshot bypassed cleanly
    assert.equal(byId.get('snap-stale')?.source, 'svg-preview');
    const staleSvg = Buffer.from(
      byId.get('snap-stale')!.dataUri.replace('data:image/svg+xml;base64,', ''),
      'base64',
    ).toString('utf8');
    assert.equal(/#D97757/i.test(staleSvg), false, 'Fallback SVG must NEVER use hardcoded #D97757 default');
    assert.ok(staleSvg.includes('#18181B'), 'Light fallback SVG must use Apple x Linear neutral #18181B');
    assert.ok(staleSvg.includes('Draft preview'), 'Fallback SVG should show quiet Draft preview micro-pill');

    // Dark fallback uses #F4F4F5 neutral (zero #D97757)
    const darkSvg = Buffer.from(
      byId.get('neutral-dark')!.dataUri.replace('data:image/svg+xml;base64,', ''),
      'base64',
    ).toString('utf8');
    assert.equal(/#D97757/i.test(darkSvg), false);
    assert.ok(darkSvg.includes('#F4F4F5'));

    // Real accent extracted from <button style="background:#2563EB">
    const blueSvg = Buffer.from(
      byId.get('accent-blue')!.dataUri.replace('data:image/svg+xml;base64,', ''),
      'base64',
    ).toString('utf8');
    assert.equal(/#D97757/i.test(blueSvg), false);
    assert.ok(blueSvg.includes('#2563EB'), 'Fallback SVG must extract real button accent #2563EB');
    assert.ok(blueSvg.includes('Upgrade'));
  });

  it('wires design_app_apply_ops (3 new ops), design_app_get_snapshots, and app-visible design_export over MCP JSON-RPC', async () => {
    const ws = makeTempDir('ag-mobile-mcp-');
    ensureDesignWorkspace(ws, { title: 'MCP Mobile Wire' });
    upsertBoard(ws, {
      id: 'mobile-1',
      label: '01 Mobile Screen',
      platform: 'ios',
      html: '<main data-ue-id="m-root"><h1 data-ue-id="m-h1">Hello Mobile</h1></main>\n',
    });

    const server = createDesignMcpServer({ pluginRoot: PLUGIN_ROOT, defaultWorkspaceRoot: ws });

    const listRes = (await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
      result: { tools: Array<{ name: string; _meta?: { ui?: { visibility?: string[] } } }> };
    };
    assert.equal(listRes.result.tools.length, 44);
    assert.ok(listRes.result.tools.some(t=>t.name==='design_record_review'));
    const exportTool = listRes.result.tools.find((t) => t.name === 'design_export');
    assert.deepEqual(exportTool?._meta?.ui?.visibility, ['model', 'app']);

    // Call design_app_apply_ops with el.insert + el.toggleLock
    const opsRes = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'design_app_apply_ops',
        arguments: {
          workspaceRoot: ws,
          ops: [
            { type: 'el.insert', boardId: 'mobile-1', elementKind: 'text', ueId: 'note-1', text: 'Tap to edit' },
            { type: 'el.toggleLock', boardId: 'mobile-1', ueId: 'note-1', locked: true },
          ],
        },
      },
    })) as { result: { isError?: boolean; structuredContent: { ok: boolean; insertedUeIds?: string[] } } };
    assert.notEqual(opsRes.result.isError, true);
    assert.equal(opsRes.result.structuredContent.ok, true);
    assert.deepEqual(opsRes.result.structuredContent.insertedUeIds, ['note-1']);

    // Call design_app_get_snapshots and verify non-blank thumbnail returned
    const snapRes = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'design_app_get_snapshots',
        arguments: { workspaceRoot: ws },
      },
    })) as { result: { structuredContent: { snapshots: Array<{ boardId: string; dataUri: string; source: string }> } } };
    assert.equal(snapRes.result.structuredContent.snapshots.length, 1);
    assert.equal(snapRes.result.structuredContent.snapshots[0]?.boardId, 'mobile-1');
    assert.equal(snapRes.result.structuredContent.snapshots[0]?.source, 'svg-preview');
    assert.ok(snapRes.result.structuredContent.snapshots[0]?.dataUri.startsWith('data:image/svg+xml;base64,'));

    // Call design_app_apply_ops with el.delete
    const delRes = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'design_app_apply_ops',
        arguments: {
          workspaceRoot: ws,
          ops: [{ type: 'el.delete', boardId: 'mobile-1', ueId: 'note-1' }],
        },
      },
    })) as { result: { structuredContent: { ok: boolean } } };
    assert.equal(delRes.result.structuredContent.ok, true);
    assert.equal(readBoardSource(ws, 'mobile-1').source.includes('note-1'), false);

    // Call design_export for mobile Share Sheet (standalone-html)
    const expRes = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'design_export',
        arguments: { workspaceRoot: ws, format: 'standalone-html', boardIds: ['mobile-1'] },
      },
    })) as { result: { isError?: boolean; structuredContent: { outputPath: string; format: string } } };
    assert.notEqual(expRes.result.isError, true);
    assert.equal(expRes.result.structuredContent.format, 'standalone-html');
    const htmlOut = readFileSync(expRes.result.structuredContent.outputPath, 'utf8');
    assert.ok(htmlOut.includes('Hello Mobile'));
  });
});
