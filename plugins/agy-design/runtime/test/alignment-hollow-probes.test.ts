import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { buildContactSheetHtml } from '../src/eval/cdp-probes.ts';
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
      { boardId: 'ios-01', label: 'iOS Home', imageBase64: 'AAAA', p0: 0, p1: 0 },
      { boardId: 'mac-01', label: 'macOS Workbench', imageBase64: 'BBBB', p0: 0, p1: 1 },
      { boardId: 'and-01', label: 'Android Pass', imageBase64: 'CCCC', p0: 1, p1: 0 },
      { boardId: 'ios-02', label: 'iOS Detail', imageBase64: 'DDDD', p0: 0, p1: 0 },
      { boardId: 'and-02', label: 'Android Detail', imageBase64: 'EEEE', p0: 0, p1: 0 },
      { boardId: 'mac-02', label: 'macOS Inspector', imageBase64: 'FFFF', p0: 0, p1: 0 },
    ]);
    assert.match(html, /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
    assert.match(html, /\.stage\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*justify-content:\s*center;/);
    assert.match(html, /\.stage img\s*\{[^}]*object-fit:\s*contain;/);
    assert.match(html, /<div class="stage">/);
  });
});

describe('HIER-AXIS-01 & HIER-HOLLOW-01 Deterministic CDP Probes', { skip: !HAS_CHROME }, () => {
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
});
