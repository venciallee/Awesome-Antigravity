#!/usr/bin/env node
/**
 * Renders the AGY Design README showcase in English and Chinese:
 *   - docs/showcase/agy-design.{en,zh}.webp  (animated 8.2s seamless loop, 800x500)
 *   - docs/showcase/agy-design.{en,zh}.png   (static fallback poster, 1200x750)
 *
 * Uses real AGY Design Web Components (<ag-motion-stage>, <ag-ios-frame>) bundled via
 * plugins/agy-design/runtime/dist/compiler/preview.js, driven deterministically through
 * headless Chrome CDP and encoded with img2webp. Needs Google Chrome and img2webp.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { collectReferencedStarterScripts } from '../../plugins/agy-design/runtime/dist/compiler/preview.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const PLUGIN_ROOT = join(REPO, 'plugins', 'agy-design');
const CHROME =
  process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const IMG2WEBP = process.env.IMG2WEBP || 'img2webp';

const DURATION_MS = 8200;

function buildFrameSchedule() {
  // Adaptive cadence: dense (60ms ~16.7fps) during motion, lighter during static holds.
  const dense = [
    [160, 1300],
    [1300, 3960],
    [3960, 5680],
    [5680, 6860],
    [7200, 8200],
  ];
  const isDense = (t) => dense.some(([a, b]) => t >= a && t <= b);
  const times = [];
  let t = 0;
  while (t < DURATION_MS) {
    times.push(t);
    t += isDense(t) ? 60 : 180;
  }
  return times.map((ts, idx) => {
    const next = idx + 1 < times.length ? times[idx + 1] : DURATION_MS;
    return { timeMs: ts, durationMs: Math.max(40, next - ts) };
  });
}

function buildMotionDocument(lang) {
  const zh = lang === 'zh';
  const bodyHtml = `
  <ag-motion-stage id="stage" width="1000" height="625" duration="${DURATION_MS}" fps="60" loop="true" autoplay="false" show-controls="false" data-surface-mode="light">
    <div class="canvas-scene" id="scene">
      <div class="glass-pill top-left">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10 3.5L5.5 8l4.5 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <span class="sep"></span>
        <span>${zh ? '海湾潮汐 · iOS、Watch 与演示稿' : 'Harbor 2.0 · iOS, Watch &amp; Deck'}</span>
        <span class="sep"></span>
        <span class="dot"></span>
      </div>

      <div class="probe-banner" id="probe-banner" style="display:none">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <span>${zh ? 'WCAG AAA 9.2 · 0 处重叠 · 触控热区通过' : 'WCAG AAA 9.2 · 0 overlaps · 44pt targets'}</span>
      </div>

      <div class="glass-pill top-right">
        <span class="icon-btn" aria-label="Play">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M5 3.5l8 4.5-8 4.5V3.5z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
        </span>
        <span class="icon-btn" id="btn-tweaks" aria-label="Tweaks">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M2.5 5h11M2.5 11h11" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="6" cy="5" r="1.8" fill="#fff" stroke="currentColor" stroke-width="1.5"/><circle cx="10.5" cy="11" r="1.8" fill="#fff" stroke="currentColor" stroke-width="1.5"/></svg>
        </span>
        <span class="icon-btn" id="btn-export" aria-label="Export">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M8 2.5v7.5M5 5.2L8 2.2l3 3M3 10.5v2a1.5 1.5 0 001.5 1.5h7a1.5 1.5 0 001.5-1.5v-2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </span>
        <span class="icon-btn" aria-label="More">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor"><circle cx="3.5" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="12.5" cy="8" r="1.2"/></svg>
        </span>
      </div>

      <div class="scan-beam" id="scan-beam" style="display:none"></div>

      <div class="world">
        <div class="board-slot slot-phone">
          <div class="probe-ring" id="ring-phone"></div>
          <ag-ios-frame device="iphone-16-pro" appearance="dark">
            <div class="ocean-stage">
              <div class="ocean-hdr">
                <span class="ocean-loc">${zh ? '半月湾 · 浮标 04' : 'HALF MOON BAY'}</span>
                <span class="ocean-sun"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="3.2" fill="currentColor"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>${zh ? '日出 06:48' : '06:48'}</span>
              </div>
              <div class="ocean-hero">
                <h1 class="ocean-val">${zh ? '+1.8 m' : '+4.8 ft'}</h1>
                <p class="ocean-sub">${zh ? '涨潮中 · 10:24 达最高潮位' : 'Rising tide · Peak at 10:24 AM'}</p>
              </div>
              <svg class="tide-svg" viewBox="0 0 349 184" fill="none">
                <path d="M 6 132 C 52 130, 92 34, 156 34 C 218 34, 260 138, 304 138 C 324 138, 336 122, 345 110 L 345 164 L 6 164 Z" fill="var(--accent-soft)" opacity="0.5"/>
                <g stroke="rgba(255,255,255,0.16)" stroke-width="5" stroke-linecap="round">
                  <line x1="36" y1="154" x2="36" y2="120"/><line x1="66" y1="154" x2="66" y2="102"/>
                  <line x1="96" y1="154" x2="96" y2="70"/><line x1="126" y1="154" x2="126" y2="44"/>
                  <line x1="156" y1="154" x2="156" y2="34" stroke="var(--peak-dot)"/>
                  <line x1="186" y1="154" x2="186" y2="48"/><line x1="216" y1="154" x2="216" y2="80"/>
                  <line x1="246" y1="154" x2="246" y2="114"/><line x1="276" y1="154" x2="276" y2="132"/>
                  <line x1="306" y1="154" x2="306" y2="138"/>
                </g>
                <path d="M 6 132 C 52 130, 92 34, 156 34 C 218 34, 260 138, 304 138 C 324 138, 336 122, 345 110" stroke="var(--accent)" stroke-width="3.2" stroke-linecap="round"/>
                <circle cx="156" cy="34" r="6.5" fill="var(--peak-dot)" stroke="#0d2b40" stroke-width="3"/>
                <text x="8" y="178" fill="#a8c3d4" font-size="12" font-family="-apple-system,sans-serif">06:00</text>
                <text x="156" y="178" text-anchor="middle" fill="var(--peak-dot)" font-size="12" font-weight="600" font-family="-apple-system,sans-serif">${zh ? '10:24 满潮' : '10:24 High'}</text>
                <text x="342" y="178" text-anchor="end" fill="#a8c3d4" font-size="12" font-family="-apple-system,sans-serif">${zh ? '16:50 干潮' : '16:50 Low'}</text>
              </svg>
              <div class="ocean-metrics">
                <div class="om"><b>${zh ? '1.1 m' : '3.2 ft'}</b><span>${zh ? '涌浪 · 13秒' : 'Swell · 13s'}</span></div>
                <div class="om"><b>${zh ? '16°C' : '58°F'}</b><span>${zh ? '表层水温' : 'Water Temp'}</span></div>
                <div class="om"><b>${zh ? '4 级' : '7 kt'}</b><span>${zh ? '西北微风' : 'Wind · NW'}</span></div>
              </div>
              <div class="sched">
                <div class="srow"><span class="k">${zh ? '最高潮位' : 'High Tide'}</span><span class="t">10:24 AM</span><span class="v">${zh ? '+2.1 m' : '+5.4 ft'}</span></div>
                <div class="srow"><span class="k">${zh ? '最低潮位' : 'Low Tide'}</span><span class="t">04:50 PM</span><span class="v">${zh ? '+0.3 m' : '+0.6 ft'}</span></div>
                <div class="srow"><span class="k">${zh ? '次日满潮' : 'Next High'}</span><span class="t">10:52 PM</span><span class="v">${zh ? '+1.9 m' : '+4.9 ft'}</span></div>
              </div>
              <div class="phone-dock">
                <span class="ptab on">${zh ? '潮汐' : 'Tides'}</span><span class="ptab">${zh ? '海浪' : 'Swell'}</span><span class="ptab">${zh ? '海湾' : 'Spots'}</span>
              </div>
            </div>
          </ag-ios-frame>
        </div>

        <div class="board-slot slot-watch">
          <div class="probe-ring" id="ring-watch"></div>
          <ag-ios-frame device="apple-watch-ultra-3" appearance="dark">
            <div class="w-stage">
              <div class="w-top"><span>${zh ? '潮汐' : 'TIDE'}</span><span>10:24</span></div>
              <div>
                <div class="w-val">${zh ? '+1.8 m' : '+4.8 ft'}</div>
                <div class="w-sub">${zh ? '2 小时后满潮' : 'High in 2h 18m'}</div>
              </div>
              <svg class="w-svg" viewBox="0 0 170 54" fill="none">
                <path d="M 4 42 C 32 42, 54 12, 86 12 C 118 12, 138 44, 166 44" stroke="var(--accent)" stroke-width="3.5" stroke-linecap="round"/>
                <circle cx="86" cy="12" r="5" fill="var(--peak-dot)"/>
              </svg>
            </div>
          </ag-ios-frame>
        </div>

        <div class="board-slot slot-slide">
          <div class="probe-ring" id="ring-slide"></div>
          <div class="slide">
            <header class="s-top">
              <span><b>${zh ? '海湾潮汐 2.0' : 'HARBOR 2.0'}</b> &nbsp;/&nbsp; ${zh ? '产品发布演示' : 'KEYNOTE DECK'}</span>
              <span>04 / 12</span>
            </header>
            <section class="s-main">
              <div class="s-left">
                <div class="kicker"><i></i>${zh ? '实时海岸遥测' : 'COASTAL TELEMETRY'}</div>
                <h2 class="s-title">${zh ? '一眼读懂<br/>潮汐与风浪' : 'Tide clarity<br/>at a glance.'}</h2>
                <p class="s-desc">${zh ? '覆盖 iPhone 与 Watch 的离线浮标预测、涌浪曲线与夜航高对比度设计。' : 'Offline buoy forecasts, swell telemetry and night optics across iPhone and Watch.'}</p>
                <div class="s-stats">
                  <div class="st"><strong>99.4%</strong><span>${zh ? '潮位预测精度' : 'Forecast accuracy'}</span></div>
                  <div class="st"><strong>AAA 9.2</strong><span>${zh ? '夜间对比度通过' : 'Night contrast ratio'}</span></div>
                </div>
              </div>
              <div class="s-art">
                <div class="art-top">
                  <span>${zh ? '实时曲线 · 浮标 04' : 'LIVE BUOY 04 · PACIFIC'}</span>
                  <span class="art-pill"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>${zh ? 'WCAG 通过' : 'WCAG Passed'}</span>
                </div>
                <svg class="art-svg" viewBox="0 0 460 280" fill="none">
                  <circle cx="204" cy="115" r="92" stroke="rgba(255,255,255,0.09)" stroke-width="1.5"/>
                  <circle cx="204" cy="115" r="134" stroke="rgba(255,255,255,0.06)" stroke-width="1.5" stroke-dasharray="5 6"/>
                  <path d="M 10 206 C 68 204, 120 66, 204 66 C 288 66, 344 216, 412 216 C 430 216, 444 202, 454 190 L 454 258 L 10 258 Z" fill="var(--accent-soft)" opacity="0.45"/>
                  <path d="M 10 206 C 68 204, 120 66, 204 66 C 288 66, 344 216, 412 216 C 430 216, 444 202, 454 190" stroke="var(--accent)" stroke-width="4.5" stroke-linecap="round"/>
                  <line x1="204" y1="66" x2="204" y2="248" stroke="var(--peak-dot)" stroke-width="2" stroke-dasharray="5 5"/>
                  <circle cx="204" cy="66" r="10" fill="var(--peak-dot)" stroke="#0d2b40" stroke-width="4"/>
                  <rect x="228" y="42" width="194" height="44" rx="12" fill="rgba(255,255,255,0.12)" stroke="rgba(255,255,255,0.2)"/>
                  <text x="325" y="70" text-anchor="middle" fill="#ffffff" font-size="18" font-weight="700" font-family="-apple-system,sans-serif">${zh ? '10:24 满潮 +2.1 m' : '10:24 Peak +5.4 ft'}</text>
                </svg>
                <div class="art-foot">
                  <strong>${zh ? '+1.8 m · 涨潮中' : '+4.8 ft · Rising'}</strong>
                  <span>${zh ? '高清矢量稿' : 'Vector Edition'}</span>
                </div>
              </div>
            </section>
            <footer class="s-foot">
              <span>${zh ? '海湾设计系统 · 本地画布' : 'Harbor Design System · Local Studio'}</span>
              <div class="chips"><span>PPTX</span><span>PDF</span><span>Figma</span></div>
            </footer>
          </div>
        </div>
      </div>

      <div class="tweaks-card" id="tweaks-card" style="display:none">
        <div class="tw-hdr"><b>${zh ? '实时调参 Tweaks' : 'Live Tweaks'}</b><span class="tw-badge">${zh ? '0 Token' : '0 tokens'}</span></div>
        <div class="tw-label"><span>${zh ? '配色主题' : 'Palette'}</span><span id="tw-theme-val">${zh ? '深海青' : 'Pacific'}</span></div>
        <div class="swatches">
          <div class="swatch sw-ocean is-on" id="sw-ocean">${zh ? '深海' : 'Ocean'}</div>
          <div class="swatch sw-sunset" id="sw-sunset">${zh ? '日落' : 'Clay'}</div>
          <div class="swatch sw-forest">${zh ? '松绿' : 'Pine'}</div>
        </div>
        <div class="tw-label"><span>${zh ? '卡片圆角' : 'Card Radius'}</span><span id="tw-radius-val">22px</span></div>
        <div class="tw-track">
          <div class="tw-fill" id="tw-fill" style="width:36%"></div>
          <div class="tw-thumb" id="tw-thumb" style="left:36%"></div>
        </div>
      </div>

      <div class="export-card" id="export-card" style="display:none">
        <div class="ex-hdr">${zh ? '本地确定性导出' : 'Deterministic Export'}</div>
        <div class="ex-list">
          <div class="ex-row is-hi"><span>${zh ? '可编辑演示文稿' : 'Editable Deck'}</span><code>.pptx</code></div>
          <div class="ex-row"><span>${zh ? '可打印矢量文档' : 'Vector Print'}</span><code>.pdf</code></div>
          <div class="ex-row"><span>${zh ? '分层设计稿' : 'Layered Canvas'}</span><code>Figma</code></div>
          <div class="ex-row"><span>${zh ? '研发交付包' : 'Dev Bundle'}</span><code>Handoff</code></div>
        </div>
        <div class="ex-status" id="ex-status">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <span>${zh ? '已导出 Harbor-2.0.pptx' : 'Exported Harbor-2.0.pptx'}</span>
        </div>
      </div>

      <div class="ask-popover" id="ask-popover" style="display:none">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 1.5l1.7 4.8L14.5 8l-4.8 1.7L8 14.5l-1.7-4.8L1.5 8l4.8-1.7L8 1.5z" fill="#d97757"/></svg>
        <span>${zh ? '画海湾潮汐的 iOS、Watch 与 16:9 演示稿' : 'Design iOS, Watch &amp; 16:9 deck for Harbor'}</span>
      </div>

      <div class="bottom-dock">
        <span class="dock-tool on"><svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M3.5 2.5l9 4.8-4.2 1.3-1.5 4.2-3.3-10.3z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg></span>
        <span class="dock-tool"><svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M5 8V4.5a1 1 0 012 0V7M7 7V3.5a1 1 0 012 0V7M9 7V4.5a1 1 0 012 0V8.5a4 4 0 01-4 4H6.5A3.5 3.5 0 013 9V7.5a1 1 0 012 0" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
        <span class="dock-tool"><svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M3.5 4h9M8 4v8.5M6 12.5h4" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"/></svg></span>
        <span class="dock-tool"><svg width="15" height="15" viewBox="0 0 16 16" fill="none"><rect x="3" y="3" width="10" height="10" rx="2" stroke="currentColor" stroke-width="1.4"/></svg></span>
        <span class="dock-tool"><svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M8 3a5 5 0 00-4.3 7.5L3 13l2.6-.7A5 5 0 108 3z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/></svg></span>
        <span class="dock-sep"></span>
        <span class="dock-ask">Ask</span>
      </div>

      <div class="cursor-wrap" id="cursor" style="display:none">
        <div class="click-ripple" id="click-ripple"></div>
        <svg class="cursor-svg" viewBox="0 0 22 26" fill="none">
          <path d="M3 2l15 11.2-6.6 1.3 2.8 6.4-2.8 1.2-2.8-6.4L3 20V2z" fill="#141413" stroke="#ffffff" stroke-width="1.7" stroke-linejoin="round"/>
        </svg>
      </div>
    </div>
  </ag-motion-stage>
  `;

  const starterScripts = collectReferencedStarterScripts(PLUGIN_ROOT, bodyHtml);

  return `<!doctype html>
<html lang="${zh ? 'zh' : 'en'}">
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0; width: 1000px; height: 625px; overflow: hidden;
      background: #f5f5f7;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "PingFang SC", system-ui, sans-serif;
    }
    ag-motion-stage { display: block; margin: -1px 0 0 -1px; }
    .canvas-scene {
      position: relative; width: 1000px; height: 625px; overflow: hidden;
      background: #f5f5f7 radial-gradient(rgba(20, 20, 19, 0.085) 1px, transparent 1px) 0 0 / 20px 20px;
      color: #141413;
      --ocean-top: #092238; --ocean-mid: #113e60; --ocean-bot: #09243a;
      --accent: #7ae5d3; --accent-soft: rgba(122, 229, 211, 0.36);
      --accent-pill-bg: rgba(122, 229, 211, 0.16); --accent-pill-border: rgba(122, 229, 211, 0.36);
      --accent-pill-ink: #8af0df; --peak-dot: #f6d58e; --card-radius: 22px;
      --kicker-ink: #a83f1d; --kicker-dot: #c8522b;
    }
    .glass-pill {
      position: absolute; top: 16px; height: 40px; display: inline-flex; align-items: center;
      background: rgba(255, 255, 255, 0.88); border: 1px solid rgba(20, 20, 19, 0.09); border-radius: 999px;
      box-shadow: 0 6px 20px rgba(20, 20, 19, 0.07), inset 0 1px 0 rgba(255, 255, 255, 0.9);
      backdrop-filter: blur(16px); z-index: 20;
    }
    .top-left { left: 16px; padding: 0 14px; gap: 10px; font-size: 13.5px; font-weight: 600; color: #1c1c1e; }
    .top-left .sep { width: 1px; height: 16px; background: rgba(20, 20, 19, 0.12); }
    .top-left .dot { width: 8px; height: 8px; border-radius: 50%; background: #22a055; }
    .top-right { right: 16px; padding: 0 6px; gap: 2px; }
    .icon-btn { width: 32px; height: 30px; border-radius: 999px; display: grid; place-items: center; color: #3a3a3c; }
    .icon-btn.is-active { background: rgba(20, 20, 19, 0.10); color: #141413; }
    .world { position: absolute; left: 50px; top: 112px; width: 2066px; height: 900px; transform: scale(0.436); transform-origin: top left; z-index: 5; }
    .board-slot { position: absolute; will-change: transform, opacity; }
    .slot-phone { left: 16px; top: 24px; width: 393px; height: 852px; }
    .slot-watch { left: 492px; top: 316px; width: 205px; height: 251px; }
    .slot-slide { left: 780px; top: 90px; width: 1280px; height: 720px; }
    .probe-ring {
      position: absolute; inset: -14px; border-radius: 36px; border: 4px solid #16a34a;
      box-shadow: 0 0 0 8px rgba(22, 163, 74, 0.14); opacity: 0; pointer-events: none; z-index: 12;
    }
    .slot-phone .probe-ring { inset: -34px -30px; border-radius: 82px; }
    .slot-watch .probe-ring { inset: -32px -36px; border-radius: 74px; }
    .slot-slide .probe-ring { inset: -14px; border-radius: 26px; }
    .ocean-stage {
      width: 393px; height: 852px; display: flex; flex-direction: column; padding: 64px 22px 104px; gap: 16px;
      background: linear-gradient(175deg, var(--ocean-top) 0%, var(--ocean-mid) 54%, var(--ocean-bot) 100%);
      color: #f6fafd; position: relative; overflow: hidden;
    }
    .ocean-hdr { display: flex; justify-content: space-between; align-items: center; }
    .ocean-loc { font-size: 13px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: rgba(246, 250, 253, 0.74); }
    .ocean-sun { display: inline-flex; align-items: center; gap: 5px; font-size: 13px; font-weight: 600; color: var(--peak-dot); font-variant-numeric: tabular-nums; }
    .ocean-hero { display: flex; flex-direction: column; gap: 6px; margin-top: 2px; }
    .ocean-val { margin: 0; font-size: 64px; line-height: 1.02; font-weight: 700; letter-spacing: -0.04em; font-variant-numeric: tabular-nums; color: #ffffff; }
    .ocean-sub { margin: 0; font-size: 15px; line-height: 1.5; color: rgba(246, 250, 253, 0.84); font-weight: 500; }
    .tide-svg { width: 100%; height: 184px; display: block; margin: 4px 0; }
    .ocean-metrics {
      display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; padding: 18px 0;
      border-top: 1px solid rgba(255, 255, 255, 0.14); border-bottom: 1px solid rgba(255, 255, 255, 0.14);
    }
    .om { display: flex; flex-direction: column; gap: 4px; }
    .om b { font-size: 20px; font-weight: 700; color: #fff; font-variant-numeric: tabular-nums; }
    .om span { font-size: 13px; color: rgba(246, 250, 253, 0.72); }
    .sched { display: flex; flex-direction: column; gap: 14px; margin-top: 4px; }
    .srow { display: flex; justify-content: space-between; align-items: center; font-size: 15px; }
    .srow .k { color: rgba(246, 250, 253, 0.86); font-weight: 500; }
    .srow .t { color: rgba(246, 250, 253, 0.68); font-variant-numeric: tabular-nums; }
    .srow .v { color: var(--accent); font-weight: 700; font-variant-numeric: tabular-nums; }
    .phone-dock {
      position: absolute; left: 52px; right: 52px; bottom: 30px; height: 54px; border-radius: 999px;
      background: rgba(255, 255, 255, 0.12); border: 1px solid rgba(255, 255, 255, 0.18);
      display: grid; grid-template-columns: repeat(3, 1fr); padding: 5px;
    }
    .ptab { display: flex; align-items: center; justify-content: center; border-radius: 999px; font-size: 13px; font-weight: 600; color: rgba(246, 250, 253, 0.76); }
    .ptab.on { background: rgba(255, 255, 255, 0.22); color: #ffffff; }
    .w-stage {
      width: 205px; height: 251px; background: linear-gradient(165deg, var(--ocean-top) 0%, var(--ocean-mid) 100%);
      color: #fff; display: flex; flex-direction: column; justify-content: space-between; padding: 20px 18px 18px;
    }
    .w-top { display: flex; justify-content: space-between; font-size: 13px; font-weight: 600; color: var(--accent); letter-spacing: 0.04em; }
    .w-val { font-size: 37px; font-weight: 700; letter-spacing: -0.04em; line-height: 1.04; font-variant-numeric: tabular-nums; }
    .w-sub { font-size: 13px; color: rgba(246, 250, 253, 0.78); margin-top: 5px; }
    .w-svg { width: 100%; height: 54px; display: block; }
    .slide {
      width: 1280px; height: 720px; background: #faf9f5; color: #141413; padding: 46px 56px 42px;
      border-radius: 16px; border: 1px solid rgba(20, 20, 19, 0.08); box-shadow: 0 26px 64px rgba(20, 20, 19, 0.11);
      display: grid; grid-template-rows: auto 1fr auto; row-gap: 34px;
    }
    .s-top {
      display: flex; justify-content: space-between; align-items: center; padding-bottom: 18px;
      border-bottom: 1.5px solid #e4e0d5; font-size: 17px; font-weight: 600; letter-spacing: 0.06em; color: #545149;
    }
    .s-top b { color: #141413; }
    .s-main { display: grid; grid-template-columns: 1.05fr 0.95fr; gap: 54px; align-items: center; }
    .s-left { display: flex; flex-direction: column; gap: 22px; }
    .kicker { display: inline-flex; align-items: center; gap: 10px; font-size: 16px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--kicker-ink); }
    .kicker i { width: 10px; height: 10px; border-radius: 50%; background: var(--kicker-dot); display: inline-block; }
    .s-title {
      margin: 0;
      font-family: ${zh ? '-apple-system, "PingFang SC", sans-serif' : 'Georgia, "Iowan Old Style", "Times New Roman", serif'};
      font-size: ${zh ? '66px' : '74px'};
      line-height: ${zh ? '1.18' : '1.04'};
      font-weight: ${zh ? '700' : '600'};
      letter-spacing: ${zh ? '-0.02em' : '-0.03em'};
      color: #141413;
    }
    .s-desc { margin: 0; font-size: 24px; line-height: ${zh ? '1.62' : '1.5'}; color: #4a4841; max-width: 540px; }
    .s-stats { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; margin-top: 10px; padding-top: 24px; border-top: 1.5px solid #e4e0d5; }
    .st strong { display: block; font-size: 46px; font-weight: 700; line-height: 1.1; letter-spacing: -0.03em; color: #141413; font-variant-numeric: tabular-nums; }
    .st span { display: block; margin-top: 6px; font-size: 18px; color: #59564e; font-weight: 500; }
    .s-art {
      height: 100%; border-radius: var(--card-radius);
      background: linear-gradient(155deg, var(--ocean-top) 0%, var(--ocean-mid) 58%, var(--ocean-bot) 100%);
      position: relative; overflow: hidden; padding: 34px; display: flex; flex-direction: column; justify-content: space-between;
      color: #f6fafd; box-shadow: 0 18px 40px rgba(11, 38, 61, 0.16);
    }
    .art-top { display: flex; justify-content: space-between; align-items: center; font-size: 16px; font-weight: 600; letter-spacing: 0.05em; color: rgba(246, 250, 253, 0.78); }
    .art-pill { display: inline-flex; align-items: center; gap: 6px; background: var(--accent-pill-bg); color: var(--accent-pill-ink); border: 1px solid var(--accent-pill-border); padding: 6px 14px; border-radius: 999px; font-size: 15px; font-weight: 600; }
    .art-svg { width: 100%; height: 290px; display: block; }
    .art-foot { display: flex; justify-content: space-between; align-items: baseline; border-top: 1px solid rgba(255, 255, 255, 0.14); padding-top: 18px; }
    .art-foot strong { font-size: 32px; font-weight: 700; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
    .art-foot span { font-size: 17px; color: rgba(246, 250, 253, 0.78); }
    .s-foot { display: flex; justify-content: space-between; align-items: center; font-size: 16px; color: #5b5850; font-weight: 500; }
    .chips { display: flex; gap: 10px; }
    .chips span { padding: 4px 12px; border-radius: 999px; background: #efece3; color: #36342f; font-size: 14px; font-weight: 600; font-family: ui-monospace, "SF Mono", Menlo, monospace; }
    .scan-beam {
      position: absolute; top: 76px; bottom: 78px; width: 110px;
      background: linear-gradient(90deg, rgba(22, 163, 74, 0) 0%, rgba(22, 163, 74, 0.18) 65%, rgba(22, 163, 74, 0.55) 100%);
      border-right: 2px solid #16a34a; z-index: 16; pointer-events: none;
    }
    .probe-banner {
      position: absolute; top: 18px; left: 50%; transform: translateX(-50%); height: 36px; padding: 0 16px;
      border-radius: 999px; background: rgba(232, 247, 237, 0.96); border: 1px solid rgba(22, 163, 74, 0.34);
      color: #146c38; font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; gap: 7px;
      box-shadow: 0 8px 24px rgba(20, 108, 56, 0.14); z-index: 25; white-space: nowrap;
    }
    .tweaks-card {
      position: absolute; top: 66px; right: 16px; width: 252px; padding: 14px 16px; border-radius: 16px;
      background: rgba(255, 255, 255, 0.95); border: 1px solid rgba(20, 20, 19, 0.10);
      box-shadow: 0 18px 44px rgba(20, 20, 19, 0.15); backdrop-filter: blur(18px); z-index: 26; transform-origin: top right;
    }
    .tw-hdr { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
    .tw-hdr b { font-size: 13px; font-weight: 600; color: #141413; }
    .tw-badge { font: 600 12px ui-monospace, "SF Mono", Menlo, monospace; padding: 2px 8px; border-radius: 999px; background: #eef6f0; color: #146c38; }
    .tw-label { display: flex; justify-content: space-between; font-size: 12px; color: #525049; margin-bottom: 7px; font-weight: 500; }
    .tw-label span { font-family: ui-monospace, "SF Mono", Menlo, monospace; color: #141413; font-weight: 600; }
    .swatches { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 14px; }
    .swatch { height: 30px; border-radius: 9px; border: 2px solid transparent; display: flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 600; color: #fff; }
    .sw-ocean { background: linear-gradient(135deg, #0b263d, #1b5c7a); }
    .sw-sunset { background: linear-gradient(135deg, #271512, #c45732); }
    .sw-forest { background: linear-gradient(135deg, #0f2920, #2c6e55); }
    .swatch.is-on { border-color: #141413; box-shadow: 0 0 0 2px #fff inset; }
    .tw-track { position: relative; height: 6px; border-radius: 999px; background: #e5e2d8; margin: 8px 0 2px; }
    .tw-fill { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 999px; background: #141413; }
    .tw-thumb { position: absolute; top: 50%; width: 14px; height: 14px; border-radius: 50%; background: #fff; border: 2.5px solid #141413; transform: translate(-50%, -50%); box-shadow: 0 2px 6px rgba(0, 0, 0, 0.18); }
    .export-card {
      position: absolute; top: 66px; right: 16px; width: 256px; padding: 14px 16px; border-radius: 16px;
      background: rgba(20, 20, 19, 0.95); color: #faf9f5; border: 1px solid rgba(255, 255, 255, 0.12);
      box-shadow: 0 20px 48px rgba(20, 20, 19, 0.24); z-index: 26; transform-origin: top right;
    }
    .ex-hdr { font-size: 13px; font-weight: 600; margin-bottom: 10px; color: #e8e5dc; }
    .ex-list { display: flex; flex-direction: column; gap: 6px; }
    .ex-row { display: flex; justify-content: space-between; align-items: center; padding: 7px 10px; border-radius: 9px; background: rgba(255, 255, 255, 0.06); font-size: 12px; color: #e8e5dc; }
    .ex-row.is-hi { background: rgba(217, 119, 87, 0.24); border: 1px solid rgba(217, 119, 87, 0.5); color: #fff; }
    .ex-row code { font: 600 12px ui-monospace, "SF Mono", Menlo, monospace; color: #d7d3c7; }
    .ex-status { display: flex; align-items: center; justify-content: center; gap: 6px; margin-top: 10px; padding: 7px 10px; border-radius: 9px; background: rgba(34, 197, 94, 0.18); color: #86efac; font-size: 12px; font-weight: 600; }
    .ask-popover {
      position: absolute; left: 50%; bottom: 72px; transform: translateX(-50%); padding: 10px 18px; border-radius: 999px;
      background: rgba(255, 255, 255, 0.96); border: 1px solid rgba(20, 20, 19, 0.10); box-shadow: 0 12px 32px rgba(20, 20, 19, 0.12);
      display: inline-flex; align-items: center; gap: 9px; font-size: 13.5px; font-weight: 600; color: #141413; z-index: 24; white-space: nowrap;
    }
    .bottom-dock {
      position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%); height: 44px; padding: 4px 6px;
      border-radius: 999px; background: rgba(255, 255, 255, 0.90); border: 1px solid rgba(20, 20, 19, 0.09);
      box-shadow: 0 10px 28px rgba(20, 20, 19, 0.10); backdrop-filter: blur(18px); display: inline-flex; align-items: center; gap: 4px; z-index: 22;
    }
    .dock-tool { width: 34px; height: 34px; border-radius: 999px; display: grid; place-items: center; color: #3a3a3c; }
    .dock-tool.on { background: rgba(20, 20, 19, 0.08); color: #141413; }
    .dock-sep { width: 1px; height: 20px; background: rgba(20, 20, 19, 0.12); margin: 0 4px; }
    .dock-ask { height: 34px; padding: 0 16px; border-radius: 999px; background: #141413; color: #fff; font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; }
    .cursor-wrap { position: absolute; left: 0; top: 0; z-index: 40; pointer-events: none; }
    .click-ripple { position: absolute; left: -12px; top: -12px; width: 24px; height: 24px; border-radius: 50%; border: 2px solid #d97757; }
    .cursor-svg { width: 22px; height: 26px; filter: drop-shadow(0 3px 6px rgba(0, 0, 0, 0.28)); display: block; }
  </style>
</head>
<body>
${bodyHtml}
<script>${starterScripts}</script>
<script>
(function() {
  const zh = ${JSON.stringify(zh)};
  const stage = document.getElementById('stage');
  const scene = document.getElementById('scene');
  const askPopover = document.getElementById('ask-popover');
  const tweaksCard = document.getElementById('tweaks-card');
  const exportCard = document.getElementById('export-card');
  const exStatus = document.getElementById('ex-status');
  const probeBanner = document.getElementById('probe-banner');
  const scanBeam = document.getElementById('scan-beam');
  const btnTweaks = document.getElementById('btn-tweaks');
  const btnExport = document.getElementById('btn-export');
  const swOcean = document.getElementById('sw-ocean');
  const swSunset = document.getElementById('sw-sunset');
  const twThemeVal = document.getElementById('tw-theme-val');
  const twRadiusVal = document.getElementById('tw-radius-val');
  const twFill = document.getElementById('tw-fill');
  const twThumb = document.getElementById('tw-thumb');
  const cursor = document.getElementById('cursor');
  const ripple = document.getElementById('click-ripple');
  const rings = [
    document.getElementById('ring-phone'),
    document.getElementById('ring-watch'),
    document.getElementById('ring-slide'),
  ];

  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const seg = (t, a, b) => clamp01((t - a) / (b - a));
  const easeOut = (p) => 1 - Math.pow(1 - p, 3);
  const easeInOut = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
  const mixHex = (a, b, p) => {
    const pa = parseInt(a.slice(1), 16);
    const pb = parseInt(b.slice(1), 16);
    const r = Math.round(((pa >> 16) & 255) + (((pb >> 16) & 255) - ((pa >> 16) & 255)) * p);
    const g = Math.round(((pa >> 8) & 255) + (((pb >> 8) & 255) - ((pa >> 8) & 255)) * p);
    const bl = Math.round((pa & 255) + ((pb & 255) - (pa & 255)) * p);
    return '#' + ((1 << 24) | (r << 16) | (g << 8) | bl).toString(16).slice(1);
  };
  const showVis = (el, op) => {
    if (op <= 0.01) {
      el.style.display = 'none';
    } else {
      el.style.display = '';
      el.style.opacity = op.toFixed(3);
    }
  };

  function renderAt(t) {
    const askIn = easeOut(seg(t, 180, 420));
    const askOut = 1 - easeOut(seg(t, 1020, 1280));
    const askOp = askIn * askOut;
    showVis(askPopover, askOp);
    if (askOp > 0.01) askPopover.style.transform = 'translate(-50%, ' + ((1 - askIn) * 12).toFixed(1) + 'px)';

    const twOpen = easeOut(seg(t, 1780, 2040));
    const twClose = 1 - easeOut(seg(t, 3620, 3900));
    const twVis = twOpen * twClose;
    showVis(tweaksCard, twVis);
    if (twVis > 0.01) tweaksCard.style.transform = 'translateY(' + ((1 - twOpen) * -10).toFixed(1) + 'px) scale(' + (0.95 + 0.05 * twVis).toFixed(4) + ')';
    btnTweaks.classList.toggle('is-active', twVis > 0.25);

    const palUp = easeInOut(seg(t, 2420, 2820));
    const palDown = easeInOut(seg(t, 7550, 8150));
    const palP = clamp01(palUp - palDown);

    scene.style.setProperty('--ocean-top', mixHex('#092238', '#241411', palP));
    scene.style.setProperty('--ocean-mid', mixHex('#113e60', '#4a2118', palP));
    scene.style.setProperty('--ocean-bot', mixHex('#09243a', '#1d110f', palP));
    scene.style.setProperty('--accent', mixHex('#7ae5d3', '#f59f72', palP));
    scene.style.setProperty('--accent-soft', palP > 0.5 ? 'rgba(245, 159, 114, 0.34)' : 'rgba(122, 229, 211, 0.36)');
    scene.style.setProperty('--accent-pill-bg', palP > 0.5 ? 'rgba(245, 159, 114, 0.18)' : 'rgba(122, 229, 211, 0.16)');
    scene.style.setProperty('--accent-pill-border', palP > 0.5 ? 'rgba(245, 159, 114, 0.40)' : 'rgba(122, 229, 211, 0.36)');
    scene.style.setProperty('--accent-pill-ink', mixHex('#8af0df', '#ffd0b5', palP));
    scene.style.setProperty('--peak-dot', mixHex('#f6d58e', '#fde09e', palP));
    swOcean.classList.toggle('is-on', palP < 0.5);
    swSunset.classList.toggle('is-on', palP >= 0.5);
    twThemeVal.textContent = palP >= 0.5 ? (zh ? '暖陶日落' : 'Terracotta') : (zh ? '深海青' : 'Pacific');

    const radUp = easeInOut(seg(t, 2940, 3480));
    const radP = clamp01(radUp - palDown);
    const radPx = Math.round(22 + 16 * radP);
    const sliderPct = 36 + 48 * radP;
    scene.style.setProperty('--card-radius', radPx + 'px');
    twRadiusVal.textContent = radPx + 'px';
    twFill.style.width = sliderPct.toFixed(1) + '%';
    twThumb.style.left = sliderPct.toFixed(1) + '%';

    const scanP = seg(t, 3980, 4680);
    const scanOp = scanP > 0 && scanP < 1 ? Math.sin(scanP * Math.PI) : 0;
    showVis(scanBeam, scanOp);
    if (scanOp > 0.01) scanBeam.style.left = (-120 + scanP * 1160).toFixed(1) + 'px';

    const probeIn = easeOut(seg(t, 4300, 4580));
    const probeOut = 1 - easeOut(seg(t, 5380, 5650));
    const probeOp = probeIn * probeOut;
    showVis(probeBanner, probeOp);
    if (probeOp > 0.01) probeBanner.style.transform = 'translate(-50%, ' + ((1 - probeIn) * -12).toFixed(1) + 'px)';

    const ringOp = easeOut(seg(t, 4360, 4600)) * (1 - easeOut(seg(t, 5140, 5480)));
    for (const r of rings) r.style.opacity = (ringOp * 0.85).toFixed(3);

    const exIn = easeOut(seg(t, 6040, 6320));
    const exOut = 1 - easeOut(seg(t, 7250, 7520));
    const exVis = exIn * exOut;
    showVis(exportCard, exVis);
    if (exVis > 0.01) exportCard.style.transform = 'translateY(' + ((1 - exIn) * -10).toFixed(1) + 'px) scale(' + (0.95 + 0.05 * exVis).toFixed(4) + ')';
    btnExport.classList.toggle('is-active', exVis > 0.25);

    const stIn = easeOut(seg(t, 6540, 6780));
    exStatus.style.opacity = (stIn * exOut).toFixed(3);

    let cx = 740, cy = 220, cop = 0, rip = 0;
    if (t >= 1340 && t <= 3850) {
      cop = easeOut(seg(t, 1340, 1500)) * (1 - easeOut(seg(t, 3620, 3850)));
      if (t < 1800) {
        const p = easeInOut(seg(t, 1340, 1760));
        cx = 740 + (908 - 740) * p; cy = 220 + (36 - 220) * p;
      } else if (t < 2460) {
        const p = easeInOut(seg(t, 2020, 2400));
        cx = 908 + (860 - 908) * p; cy = 36 + (146 - 36) * p;
      } else if (t < 2940) {
        const p = easeInOut(seg(t, 2600, 2920));
        cx = 860 + (836 - 860) * p; cy = 146 + (204 - 146) * p;
      } else {
        const p = easeInOut(seg(t, 2940, 3480));
        cx = 836 + (942 - 836) * p; cy = 204;
      }
      if (t >= 1760 && t <= 2020) rip = seg(t, 1760, 2020);
      else if (t >= 2400 && t <= 2660) rip = seg(t, 2400, 2660);
    } else if (t >= 5660 && t <= 7020) {
      cop = easeOut(seg(t, 5660, 5820)) * (1 - easeOut(seg(t, 6760, 7020)));
      if (t < 6080) {
        const p = easeInOut(seg(t, 5660, 6020));
        cx = 800 + (942 - 800) * p; cy = 180 + (36 - 180) * p;
      } else {
        const p = easeInOut(seg(t, 6220, 6500));
        cx = 942 + (864 - 942) * p; cy = 36 + (116 - 36) * p;
      }
      if (t >= 6010 && t <= 6270) rip = seg(t, 6010, 6270);
      else if (t >= 6500 && t <= 6760) rip = seg(t, 6500, 6760);
    }
    showVis(cursor, cop);
    if (cop > 0.01) {
      cursor.style.transform = 'translate3d(' + cx.toFixed(1) + 'px, ' + cy.toFixed(1) + 'px, 0)';
      if (rip > 0 && rip < 1) {
        ripple.style.opacity = (1 - rip).toFixed(3);
        ripple.style.transform = 'scale(' + (0.4 + rip * 1.4).toFixed(3) + ')';
      } else {
        ripple.style.opacity = '0';
      }
    }
  }

  stage.addEventListener('ag-motion-seek', (ev) => renderAt(ev.detail ? ev.detail.timeMs : 0));
  window.__SEEK__ = (ms) => stage.seek(ms);
  renderAt(0);
})();
</script>
</body>
</html>`;
}

class SimpleCdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
      this.ws.send(JSON.stringify(payload));
    });
  }
  close() {
    this.ws.close();
  }
}

async function launchChromeCdp(userDataDir) {
  const proc = spawn(
    CHROME,
    [
      '--headless=new',
      `--user-data-dir=${userDataDir}`,
      '--remote-debugging-port=0',
      '--hide-scrollbars',
      '--allow-file-access-from-files',
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome DevTools startup timeout')), 15000);
    proc.stderr.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}): ${buf}`));
    });
  });

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  return { proc, cdp: new SimpleCdp(ws) };
}

async function renderLanguage(cdp, tmp, lang, schedule) {
  const htmlPath = join(tmp, `agy-design.${lang}.html`);
  writeFileSync(htmlPath, buildMotionDocument(lang), 'utf8');

  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);

  // 1) Render static poster at 1200x750 (1000x625 @ 1.2x)
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    { width: 1000, height: 625, deviceScaleFactor: 1.2, mobile: false },
    sessionId
  );
  await cdp.send('Page.navigate', { url: pathToFileURL(htmlPath).href }, sessionId);
  await new Promise((r) => setTimeout(r, 900));
  await cdp.send(
    'Runtime.evaluate',
    { expression: 'window.__SEEK__(0); new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))', awaitPromise: true },
    sessionId
  );
  const poster = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
  const posterPath = join(HERE, `agy-design.${lang}.png`);
  writeFileSync(posterPath, Buffer.from(poster.data, 'base64'));

  // 2) Render animation frames at 800x500 (1000x625 @ 0.8x = 2x Retina for width="400")
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    { width: 1000, height: 625, deviceScaleFactor: 0.8, mobile: false },
    sessionId
  );
  const img2webpArgs = ['-loop', '0', '-mixed', '-q', '82', '-m', '4'];
  for (let i = 0; i < schedule.length; i++) {
    const { timeMs, durationMs } = schedule[i];
    await cdp.send(
      'Runtime.evaluate',
      {
        expression: `window.__SEEK__(${timeMs}); new Promise(r => requestAnimationFrame(r))`,
        awaitPromise: true,
      },
      sessionId
    );
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
    const frameFile = join(tmp, `${lang}-f${String(i).padStart(3, '0')}.png`);
    writeFileSync(frameFile, Buffer.from(shot.data, 'base64'));
    img2webpArgs.push('-d', String(durationMs), frameFile);
  }

  const webpPath = join(HERE, `agy-design.${lang}.webp`);
  img2webpArgs.push('-o', webpPath);
  execFileSync(IMG2WEBP, img2webpArgs, { stdio: 'pipe' });

  await cdp.send('Target.closeTarget', { targetId });
  if (statSync(posterPath).size === 0 || statSync(webpPath).size === 0) {
    throw new Error(`render failed for ${lang}`);
  }
  console.log(
    `Rendered ${lang}: ${posterPath} (${(statSync(posterPath).size / 1024).toFixed(1)} KB), ` +
      `${webpPath} (${(statSync(webpPath).size / 1024).toFixed(1)} KB, ${schedule.length} frames)`
  );
}

const tmp = mkdtempSync(join(tmpdir(), 'agy-design-anim-'));
let proc;
let cdp;
try {
  const schedule = buildFrameSchedule();
  ({ proc, cdp } = await launchChromeCdp(join(tmp, 'profile')));
  for (const lang of ['en', 'zh']) {
    await renderLanguage(cdp, tmp, lang, schedule);
  }
} finally {
  if (cdp) cdp.close();
  if (proc) proc.kill();
  rmSync(tmp, { recursive: true, force: true });
}
