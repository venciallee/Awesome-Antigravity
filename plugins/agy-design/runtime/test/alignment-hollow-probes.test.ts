import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { buildContactSheetHtml, buildDomAuditScript } from '../src/eval/cdp-probes.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HAS_CHROME = Boolean(findChromiumBinary());
const tempDirs: string[] = [];

function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe('Contact Sheet Framing Alignment', () => {
  it('centers mixed portrait and landscape boards inside uniform matte stage tiles', () => {
    const html = buildContactSheetHtml([
      { boardId: 'ios-01', label: 'iOS Home', imageBase64: 'AAAA' },
      { boardId: 'mac-01', label: 'macOS Workbench', imageBase64: 'BBBB' },
      { boardId: 'and-01', label: 'Android Pass', imageBase64: 'CCCC' },
      { boardId: 'ios-02', label: 'iOS Detail', imageBase64: 'DDDD' },
      { boardId: 'and-02', label: 'Android Detail', imageBase64: 'EEEE' },
      { boardId: 'mac-02', label: 'macOS Inspector', imageBase64: 'FFFF' },
    ]);
    assert.match(html, /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
    assert.match(html, /\.stage\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*justify-content:\s*center;/);
    assert.match(html, /\.stage img\s*\{[^}]*object-fit:\s*contain;/);
    assert.match(html, /<div class="stage">/);
    assert.match(html, /data:image\/png;base64,AAAA/, 'contact sheet must default to lossless PNG data URIs');
    assert.match(html, /<span class="title">iOS Home<\/span>/, 'each thumbnail carries the board name only');
    assert.doesNotMatch(html, /P0|P1|badge/, 'the sheet must not carry a verdict');
  });

  it('calibrates HIER-HOLLOW-01 to >56% void AND <30% coverage while exempting minimal-hero / game-hud / editorial layouts', () => {
    const js = buildDomAuditScript(
      {
        id: 'mobile-hero',
        label: 'Mobile Hero',
        file: 'boards/mobile-hero.html',
        platform: 'ios',
        renderMode: 'shadow-static',
        x: 0,
        y: 0,
        w: 393,
        h: 852,
        contentHash: 'h0',
      },
      [],
      [],
    );
    assert.match(js, /maxContiguousVoidPct \?\? 56/);
    assert.match(js, /minVerticalCoveragePct \?\? 30/);
    assert.match(js, /voidRatio > maxVoidRatioLimit && covRatio < minCoverageLimit/);
    assert.match(js, /data-modality="game-hud"/);
    assert.match(js, /data-layout="minimal-hero"/);
    assert.match(js, /TYPE-KPI-WRAP-01/);
    assert.match(js, /IOS-DOCK-MARGIN-01/);
  });
});

describe('HIER-AXIS-01 & HIER-HOLLOW-01 Deterministic CDP Probes', { skip: !HAS_CHROME }, () => {
  it('reports the occupied side of a trailing action without inventing a left text rail', async () => {
    const ws = makeTmp('rail-side-');
    ensureDesignWorkspace(ws);
    const ids = ['aligned', 'right', 'left'];
    for (const id of ids) {
      const row = '<header><span>Details</span><span>42</span></header>';
      upsertBoard(ws, {
        id, platform: 'web', w: 390, h: 740,
        html: '<main><section>' + row + '<footer><button>View</button></footer></section><section>' + row + '</section></main>',
        css: 'main{padding:16px}section{margin-bottom:16px;background:#eef2fa}header,footer{display:flex;justify-content:space-between;padding:16px}' +
          'footer{justify-content:flex-end;padding-left:4px;padding-right:' + (id === 'right' ? 10 : 16) + 'px}' +
          'section:first-child header{padding-left:' + (id === 'left' ? 22 : 16) + 'px}',
      });
    }
    const result = await runDesignProbe(ws, { boardIds:ids, pluginRoot:PLUGIN_ROOT });
    const issues = result.findings.filter(f => f.id === 'HIER-AXIS-01');
    assert.equal(issues.find(f => f.boardId === 'aligned'), undefined);
    assert.match(issues.find(f => f.boardId === 'left')?.message ?? '', /inner left/);
    assert.match(issues.find(f => f.boardId === 'right')?.message ?? '', /inner right/);
  });

  it('HIER-AXIS-01 flags stacked cards with 20px vs 16px inner padding drift and passes aligned rails', async () => {
    const ws = makeTmp('ag-hier-axis-');
    ensureDesignWorkspace(ws);

    const makeMobileHtml = (card1Pad: number, card2Pad: number): string => `
      <style>
        body { margin: 0; background: #F5F5F7; color: #141413; font-family: -apple-system, system-ui, sans-serif; }
        .screen { padding: 52px 16px 40px; display: flex; flex-direction: column; gap: 16px; min-height: 852px; box-sizing: border-box; }
        .hdr { display: flex; justify-content: space-between; align-items: center; }
        .hdr h1 { margin: 0; font-size: 26px; font-weight: 700; }
        .card-a { background: #FFFFFF; border: 1px solid #E5E5EA; border-radius: 16px; padding: 16px ${card1Pad}px; }
        .card-b { background: #FFFFFF; border: 1px solid #E5E5EA; border-radius: 16px; padding: 16px ${card2Pad}px; }
        .card-c { background: #FFFFFF; border: 1px solid #E5E5EA; border-radius: 16px; padding: 16px ${card2Pad}px; }
        .row { display: flex; justify-content: space-between; padding: 12px 0; border-bottom: 1px solid #EFEFF4; }
        .row:last-child { border-bottom: none; }
        .meta { font-size: 13px; color: #52525B; }
        .val { font-weight: 600; font-variant-numeric: tabular-nums; }
      </style>
      <main class="screen" data-ue-id="screen-root">
        <header class="hdr" data-ue-id="hdr-top">
          <h1 data-ue-id="hdr-title">Transit Pass</h1>
          <span class="meta" data-ue-id="hdr-sub">Zone 1-3</span>
        </header>
        <section class="card-a" data-ue-id="card-balance">
          <div class="meta">Metro Balance</div>
          <div style="font-size:28px;font-weight:700;margin-top:4px;">$42.50</div>
          <div class="meta" style="margin-top:6px;">Auto-reload enabled when below $15</div>
        </section>
        <section class="card-b" data-ue-id="card-departures">
          <div class="row"><span>Express Line A</span><span class="val">4 min</span></div>
          <div class="row"><span>Harbor Ferry</span><span class="val">12 min</span></div>
          <div class="row"><span>Crosstown Bus 18</span><span class="val">17 min</span></div>
        </section>
        <section class="card-c" data-ue-id="card-activity">
          <div class="row"><span>Central Station Tap-in</span><span class="val">-$2.75</span></div>
          <div class="row"><span>Waterfront Pier Transfer</span><span class="val">-$1.25</span></div>
          <div class="row"><span>Auto-Reload Visa 4021</span><span class="val">+$25.00</span></div>
        </section>
      </main>
    `;

    upsertBoard(ws, {
      id: 'axis-bad',
      label: 'Axis Misaligned',
      platform: 'android',
      w: 412,
      h: 915,
      html: makeMobileHtml(20, 16),
    });
    upsertBoard(ws, {
      id: 'axis-good',
      label: 'Axis Aligned',
      platform: 'android',
      w: 412,
      h: 915,
      html: makeMobileHtml(16, 16),
    });

    const res = await runDesignProbe(ws, {
      boardIds: ['axis-bad', 'axis-good'],
      layers: [1, 3],
      activePacks: [],
      pluginRoot: PLUGIN_ROOT,
    });

    const badHits = res.findings.filter((f) => f.boardId === 'axis-bad' && f.id === 'HIER-AXIS-01');
    const goodHits = res.findings.filter((f) => f.boardId === 'axis-good' && f.id === 'HIER-AXIS-01');
    assert.equal(badHits.length, 1, `Expected HIER-AXIS-01 on 20px vs 16px stacked cards, got: ${JSON.stringify(res.findings)}`);
    assert.equal(badHits[0]?.severity, 'P1');
    assert.equal(goodHits.length, 0, `Expected 0 HIER-AXIS-01 on aligned 16px cards, got: ${JSON.stringify(goodHits)}`);
  });

  it('HIER-HOLLOW-01 flags hollow dead-void mobile screens, passes full screens, and skips deck/empty-state', async () => {
    const ws = makeTmp('ag-hier-hollow-');
    ensureDesignWorkspace(ws);

    upsertBoard(ws, {
      id: 'hollow-bad',
      label: 'Hollow Mobile Detail',
      platform: 'android',
      w: 412,
      h: 915,
      html: `
        <style>
          body { margin: 0; background: #FFFFFF; color: #141413; font-family: system-ui, sans-serif; }
          .screen { min-height: 915px; padding: 36px 16px 24px; box-sizing: border-box; display: flex; flex-direction: column; justify-content: space-between; }
          .card { border: 1px solid #E5E7EB; border-radius: 16px; padding: 16px; margin-top: 16px; }
          .cta { width: 100%; height: 48px; border: none; border-radius: 999px; background: #4F46E5; color: #FFFFFF; font-weight: 600; }
        </style>
        <main class="screen" data-ue-id="hollow-root">
          <div>
            <h1 style="margin:0;font-size:24px;">Zone 1-3 Pass</h1>
            <div class="card"><div>Remaining Days</div><strong style="font-size:24px;">24 Days</strong></div>
          </div>
          <button class="cta" type="button" data-ue-id="btn-renew">Renew Pass · $85</button>
        </main>
      `,
    });

    upsertBoard(ws, {
      id: 'hollow-deck',
      label: 'Intentional Airy Deck Slide',
      platform: 'deck',
      w: 1280,
      h: 720,
      html: `
        <style>body { margin: 0; background: #FAF9F5; color: #141413; font-family: system-ui, sans-serif; padding: 80px; }</style>
        <main data-ue-id="slide-root"><h1 style="font-size:48px;margin:0;">Quarterly Architecture</h1><p style="font-size:20px;">Focused thesis slide.</p></main>
      `,
    });

    upsertBoard(ws, {
      id: 'hollow-empty',
      label: 'Intentional Empty State',
      platform: 'ios',
      w: 393,
      h: 852,
      html: `
        <style>body { margin: 0; background: #FAF9F5; color: #141413; font-family: system-ui, sans-serif; padding: 80px 24px; }</style>
        <main data-ue-id="empty-root" data-role="empty-state"><h1>No Messages Yet</h1><p>Start a conversation to see threads here.</p></main>
      `,
    });

    const res = await runDesignProbe(ws, {
      boardIds: ['hollow-bad', 'hollow-deck', 'hollow-empty'],
      layers: [1, 3],
      activePacks: [],
      pluginRoot: PLUGIN_ROOT,
    });

    const badHits = res.findings.filter((f) => f.boardId === 'hollow-bad' && f.id === 'HIER-HOLLOW-01');
    const deckHits = res.findings.filter((f) => f.boardId === 'hollow-deck' && f.id === 'HIER-HOLLOW-01');
    const emptyHits = res.findings.filter((f) => f.boardId === 'hollow-empty' && f.id === 'HIER-HOLLOW-01');

    assert.equal(badHits.length, 1, `Expected HIER-HOLLOW-01 on hollow-bad, got: ${JSON.stringify(res.findings)}`);
    assert.equal(badHits[0]?.severity, 'P1');
    assert.match(badHits[0]?.fixHint ?? '', /unreachable action/);
    assert.doesNotMatch(badHits[0]?.fixHint ?? '', /activity feed|detail cards/);
    assert.equal(deckHits.length, 0, 'Deck slides must be exempt from HIER-HOLLOW-01');
    assert.equal(emptyHits.length, 0, 'Explicit [data-role="empty-state"] screens must be exempt from HIER-HOLLOW-01');
  });

  it('OVL-BOTTOM-BAR-01 and CRAFT-CTA-SPAM-01 catch tabbar-sliced buttons and repeating purple CTA spam on mobile', async () => {
    const ws = makeTmp('ag-probe-mobile-restraint-');
    ensureDesignWorkspace(ws);

    upsertBoard(ws, {
      id: 'mobile-cluttered',
      label: 'Cluttered Mobile Inbox',
      platform: 'ios',
      w: 393,
      h: 852,
      html: `
        <style>
          body { margin: 0; background: #0B0C0F; color: #F4F5F8; font-family: -apple-system, sans-serif; }
          .list { padding: 64px 16px 0; display: flex; flex-direction: column; gap: 16px; }
          .card { padding: 16px; border-radius: 14px; background: #14161C; border: 1px solid rgba(255,255,255,0.08); height: 220px; display: flex; flex-direction: column; justify-content: flex-end; }
          .cta { height: 44px; width: 220px; border-radius: 10px; border: none; background: #6C76E8; color: #FFFFFF; font-weight: 600; }
          .tabbar { position: fixed; left: 16px; right: 16px; bottom: 20px; height: 60px; border-radius: 999px; background: rgba(24,26,32,0.92); display: flex; align-items: center; justify-content: space-around; }
        </style>
        <main class="list" data-ue-id="clutter-root">
          <div class="card"><button class="cta" data-ue-id="cta-1">Approve 1</button></div>
          <div class="card"><button class="cta" data-ue-id="cta-2">Approve 2</button></div>
          <div class="card"><button class="cta" data-ue-id="cta-3">Approve 3</button></div>
        </main>
        <nav class="tabbar" role="tablist" data-ue-id="floating-tabbar"><span>Inbox</span><span>Agents</span></nav>
      `,
    });

    upsertBoard(ws, {
      id: 'mobile-clean-linear',
      label: 'Restrained Linear Mobile',
      platform: 'ios',
      w: 393,
      h: 852,
      html: `
        <style>
          body { margin: 0; background: #0B0C0F; color: #F4F5F8; font-family: -apple-system, sans-serif; }
          .list { padding: 68px 20px 116px; display: flex; flex-direction: column; gap: 14px; }
          .row { padding: 14px 0; border-bottom: 0.5px solid rgba(255,255,255,0.08); }
          .primary { height: 44px; width: 100%; border-radius: 10px; border: none; background: #5E6AD2; color: #FFFFFF; font-weight: 600; }
          .tabbar { position: fixed; left: 20px; right: 20px; bottom: 20px; height: 56px; border-radius: 999px; background: rgba(22,24,29,0.88); display: flex; align-items: center; justify-content: space-around; }
        </style>
        <main class="list" data-ue-id="clean-root">
          <div class="row" data-ue-id="row-1">Research summary ready</div>
          <div class="row" data-ue-id="row-2">Design review rescheduled</div>
          <div class="row" data-ue-id="row-3">Daily digest archived</div>
          <button class="primary" data-ue-id="primary-cta">Review Selected</button>
        </main>
        <nav class="tabbar" role="tablist" data-ue-id="clean-tabbar"><span>Focus</span><span>Agents</span></nav>
      `,
    });

    const res = await runDesignProbe(ws, {
      boardIds: ['mobile-cluttered', 'mobile-clean-linear'],
      layers: [1, 3],
      activePacks: [],
      pluginRoot: PLUGIN_ROOT,
    });

    const ovlBad = res.findings.filter((f) => f.boardId === 'mobile-cluttered' && f.id === 'OVL-BOTTOM-BAR-01');
    const spamBad = res.findings.filter((f) => f.boardId === 'mobile-cluttered' && f.id === 'CRAFT-CTA-SPAM-01');
    const ovlGood = res.findings.filter((f) => f.boardId === 'mobile-clean-linear' && f.id === 'OVL-BOTTOM-BAR-01');
    const spamGood = res.findings.filter((f) => f.boardId === 'mobile-clean-linear' && f.id === 'CRAFT-CTA-SPAM-01');

    assert.equal(ovlBad.length, 1, `Expected OVL-BOTTOM-BAR-01 on mobile-cluttered, got: ${JSON.stringify(res.findings)}`);
    assert.equal(spamBad.length, 1, `Expected CRAFT-CTA-SPAM-01 on mobile-cluttered, got: ${JSON.stringify(res.findings)}`);
    assert.equal(ovlGood.length, 0, `Unexpected OVL-BOTTOM-BAR-01 on mobile-clean-linear: ${JSON.stringify(ovlGood)}`);
    assert.equal(spamGood.length, 0, `Unexpected CRAFT-CTA-SPAM-01 on mobile-clean-linear: ${JSON.stringify(spamGood)}`);
  });

  it('OVL-BOTTOM-BAR-01 catches floating composer overlap and apple-ios@26 preserves --text-large-title without TYPE-COLLAPSE-01', async () => {
    const ws = makeTmp('ag-probe-composer-type-');
    ensureDesignWorkspace(ws);

    upsertBoard(ws, {
      id: 'mobile-composer-bug',
      label: 'Composer Overlap & Collapsed H1',
      platform: 'ios',
      w: 393,
      h: 852,
      html: `
        <style>
          body { margin: 0; background: #0B0C0E; color: #F4F5F7; font-family: -apple-system, sans-serif; }
          .wrap { padding: 64px 20px 0; height: 852px; box-sizing: border-box; position: relative; }
          h1 { margin: 0 0 12px; font-size: 16px; }
          p { margin: 0 0 640px; font-size: 15px; color: #A1A6B3; }
          .adopt { height: 48px; width: 220px; border-radius: 999px; border: 0; background: #F4F5F7; color: #0B0C0E; }
          .thread-composer-dock { position: absolute; left: 0; right: 0; bottom: 0; height: 92px; padding: 8px 16px 34px; box-sizing: border-box; }
          .composer-pill { height: 48px; border-radius: 999px; background: rgba(24,26,31,0.9); display: flex; align-items: center; justify-content: space-between; padding: 0 14px; }
        </style>
        <div class="wrap" data-platform="ios" data-surface-mode="dark" data-ue-id="bug-root">
          <h1 data-ue-id="tiny-h1">收件箱</h1>
          <p>Subheadline body copy</p>
          <button class="adopt" data-ue-id="adopt-btn">采纳并归档</button>
          <div class="thread-composer-dock" data-ue-id="composer-dock">
            <div class="composer-pill"><span>输入指令...</span><button type="button" data-ue-id="send-btn">发送</button></div>
          </div>
        </div>
      `,
    });

    upsertBoard(ws, {
      id: 'mobile-ios-type-ok',
      label: 'iOS Large Title Preserved',
      platform: 'ios',
      w: 393,
      h: 852,
      html: `
        <style>
          body { margin: 0; background: #0B0C0E; color: #F4F5F7; font-family: var(--font-sf); }
          .wrap { padding: 64px 20px 120px; height: 852px; box-sizing: border-box; }
          h1 { margin: 0 0 12px; font-size: var(--text-large-title); line-height: var(--lh-large-title); font-weight: 700; }
          p { margin: 0; font-size: var(--text-subhead); color: #A1A6B3; }
        </style>
        <div class="wrap" data-platform="ios" data-surface-mode="dark" data-ue-id="ok-root">
          <h1 data-ue-id="good-h1">收件箱</h1>
          <p>2 项待拍板 · 后台推进中</p>
        </div>
      `,
    });

    const res = await runDesignProbe(ws, {
      boardIds: ['mobile-composer-bug', 'mobile-ios-type-ok'],
      layers: [1, 3],
      activePacks: ['apple-ios@26-liquid-glass'],
      pluginRoot: PLUGIN_ROOT,
    });

    const composerOvl = res.findings.filter((f) => f.boardId === 'mobile-composer-bug' && f.id === 'OVL-BOTTOM-BAR-01');
    const tinyH1 = res.findings.filter((f) => f.boardId === 'mobile-composer-bug' && f.id === 'TYPE-COLLAPSE-01');
    const goodH1 = res.findings.filter((f) => f.boardId === 'mobile-ios-type-ok' && f.id === 'TYPE-COLLAPSE-01');

    assert.equal(composerOvl.length, 1, `Expected OVL-BOTTOM-BAR-01 on composer overlap, got: ${JSON.stringify(res.findings)}`);
    assert.equal(tinyH1.length, 1, `Expected TYPE-COLLAPSE-01 on 16px h1, got: ${JSON.stringify(res.findings)}`);
    assert.equal(goodH1.length, 0, `Unexpected TYPE-COLLAPSE-01 when using --text-large-title with apple-ios@26: ${JSON.stringify(goodH1)}`);
  });

  it('TYPE-KPI-WRAP-01 catches 3-line wrapped numeric KPIs and IOS-DOCK-MARGIN-01 catches 0px edge-bleed floating dock pills', async () => {
    const ws = makeTmp('ag-probe-kpi-dock-');
    ensureDesignWorkspace(ws);

    upsertBoard(ws, {
      id: 'kpi-wrap-bad',
      label: 'Wrapped KPI & Edge-Bleed Dock',
      platform: 'ios',
      w: 393,
      h: 852,
      html: `
        <style>
          body { margin: 0; background: #0D0E12; color: #F4F5F7; font-family: -apple-system, sans-serif; }
          .screen { min-height: 852px; padding: 64px 16px 120px; box-sizing: border-box; }
          .kpi-box { width: 38px; overflow-wrap: anywhere; word-break: break-all; }
          .kpi-num { font-size: 32px; font-weight: 700; display: block; }
          .dock { position: fixed; left: 0; right: 0; bottom: 34px; display: flex; justify-content: space-between; padding: 0; }
          .dock-pill { min-width: 92px; height: 48px; border-radius: 999px; border: 0; background: #1D2130; color: #F4F5F7; font-size: 14px; }
        </style>
        <main class="screen" data-ue-id="kpi-dock-root">
          <div class="kpi-box"><span class="kpi-num" data-ue-id="wrapped-kpi">94.2%</span></div>
        </main>
        <nav class="dock" data-role="tabbar" data-ue-id="edge-dock">
          <button type="button" class="dock-pill" data-ue-id="pill-left">订单板</button>
          <button type="button" class="dock-pill" data-ue-id="pill-mid">工坊</button>
          <button type="button" class="dock-pill" data-ue-id="pill-right">采集点</button>
        </nav>
      `,
    });

    upsertBoard(ws, {
      id: 'kpi-wrap-good',
      label: 'Nowrap KPI & Inset Dock',
      platform: 'ios',
      w: 393,
      h: 852,
      html: `
        <style>
          body { margin: 0; background: #0D0E12; color: #F4F5F7; font-family: -apple-system, sans-serif; }
          .screen { min-height: 852px; padding: 64px 16px 120px; box-sizing: border-box; }
          .kpi-num { font-size: 32px; font-weight: 700; white-space: nowrap; display: inline-block; }
          .dock { position: fixed; left: 0; right: 0; bottom: 38px; display: flex; justify-content: space-between; padding: 0 16px; }
          .dock-pill { min-width: 92px; height: 48px; border-radius: 999px; border: 0; background: #1D2130; color: #F4F5F7; font-size: 14px; }
        </style>
        <main class="screen" data-ue-id="kpi-good-root">
          <span class="kpi-num" data-ue-id="clean-kpi">94.2%</span>
        </main>
        <nav class="dock" data-role="tabbar" data-ue-id="inset-dock">
          <button type="button" class="dock-pill" data-ue-id="good-left">订单板</button>
          <button type="button" class="dock-pill" data-ue-id="good-mid">工坊</button>
          <button type="button" class="dock-pill" data-ue-id="good-right">采集点</button>
        </nav>
      `,
    });

    const res = await runDesignProbe(ws, {
      boardIds: ['kpi-wrap-bad', 'kpi-wrap-good'],
      layers: [1, 3],
      activePacks: [],
      pluginRoot: PLUGIN_ROOT,
    });

    const badWrap = res.findings.filter((f) => f.boardId === 'kpi-wrap-bad' && f.id === 'TYPE-KPI-WRAP-01');
    const badDock = res.findings.filter((f) => f.boardId === 'kpi-wrap-bad' && f.id === 'IOS-DOCK-MARGIN-01');
    const goodWrap = res.findings.filter((f) => f.boardId === 'kpi-wrap-good' && f.id === 'TYPE-KPI-WRAP-01');
    const goodDock = res.findings.filter((f) => f.boardId === 'kpi-wrap-good' && f.id === 'IOS-DOCK-MARGIN-01');

    assert.equal(badWrap.length, 1, `Expected TYPE-KPI-WRAP-01 on wrapped KPI, got: ${JSON.stringify(res.findings)}`);
    assert.equal(badDock.length, 1, `Expected IOS-DOCK-MARGIN-01 on 0px edge-bleed dock pill, got: ${JSON.stringify(res.findings)}`);
    assert.equal(goodWrap.length, 0, `Unexpected TYPE-KPI-WRAP-01 on nowrap KPI: ${JSON.stringify(goodWrap)}`);
    assert.equal(goodDock.length, 0, `Unexpected IOS-DOCK-MARGIN-01 on 16px inset dock: ${JSON.stringify(goodDock)}`);
  });
});
