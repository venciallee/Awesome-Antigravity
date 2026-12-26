/**
 * UE Artboard Presets & Theme Preference Helpers.
 * Pure data + view-theme helpers decoupled from canvas rendering math.
 */

export type EmptyArtboardPresetKey = 'desktop' | 'phone' | 'slide' | 'doc';

export interface EmptyArtboardPreset {
  preset: EmptyArtboardPresetKey;
  label: string;
  platform: 'web' | 'ios' | 'deck' | 'doc';
  width: number;
  height: number;
  dominantBg: string;
  html: string;
}

export const EMPTY_ARTBOARD_PRESETS: Readonly<Record<EmptyArtboardPresetKey, EmptyArtboardPreset>> = {
  desktop: {
    preset: 'desktop',
    label: '01 Desktop',
    platform: 'web',
    width: 1440,
    height: 900,
    dominantBg: '#FFFFFF',
    html: `<div data-ue-id="root-desktop" data-screen-label="01 Desktop" style="position:relative;overflow:hidden;box-sizing:border-box;width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Noto Sans CJK SC',system-ui,sans-serif;display:flex;flex-direction:column;">
  <header data-ue-id="desktop-nav" style="height:56px;padding:0 32px;border-bottom:1px solid #E4E4E7;background:rgba(255,255,255,0.92);display:flex;align-items:center;justify-content:space-between;flex-shrink:0;">
    <div data-ue-id="desktop-brand-group" style="display:flex;align-items:center;gap:12px;">
      <span data-ue-id="desktop-brand-dot" style="width:10px;height:10px;border-radius:999px;background:#18181B;display:inline-block;"></span>
      <span data-ue-id="desktop-brand" style="font-weight:600;font-size:14px;letter-spacing:-0.015em;color:#18181B;">Studio Workspace</span>
      <span data-ue-id="desktop-env-pill" style="font-size:11px;font-weight:500;color:#52525B;background:#F4F4F5;border:1px solid #E4E4E7;border-radius:999px;padding:2px 9px;">Production</span>
    </div>
    <div data-ue-id="desktop-nav-actions" style="display:flex;align-items:center;gap:14px;">
      <span data-ue-id="desktop-nav-meta" style="font-size:12px;color:#71717A;font-variant-numeric:tabular-nums;">1440 × 900</span>
      <button data-ue-id="desktop-cta" style="height:32px;padding:0 14px;border:none;border-radius:8px;background:#18181B;color:#FFFFFF;font-size:12px;font-weight:500;letter-spacing:-0.01em;">New Release</button>
    </div>
  </header>
  <main data-ue-id="desktop-main" style="flex:1;padding:40px 48px;display:flex;flex-direction:column;gap:28px;background:#FAFAFA;">
    <div data-ue-id="desktop-hero" style="display:flex;flex-direction:column;gap:8px;max-width:660px;">
      <span data-ue-id="desktop-kicker" style="font-size:11px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:#71717A;">Overview</span>
      <h1 data-ue-id="desktop-title" style="margin:0;font-size:30px;line-height:1.15;font-weight:600;letter-spacing:-0.03em;color:#09090B;">System Performance</h1>
      <p data-ue-id="desktop-subtitle" style="margin:0;font-size:14px;line-height:1.55;color:#52525B;">Select any element to adjust spacing, tokens, or copy — or describe changes in Ask Antigravity.</p>
    </div>
    <div data-ue-id="desktop-grid" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;">
      <section data-ue-id="desktop-card-1" style="border:1px solid #E4E4E7;border-radius:12px;padding:20px 22px;background:#FFFFFF;display:flex;flex-direction:column;gap:6px;">
        <span data-ue-id="desktop-card-1-label" style="font-size:12px;font-weight:500;color:#71717A;">Availability</span>
        <span data-ue-id="desktop-card-1-val" style="font-size:28px;font-weight:600;letter-spacing:-0.03em;font-variant-numeric:tabular-nums;color:#09090B;">99.98%</span>
        <span data-ue-id="desktop-card-1-delta" style="font-size:12px;color:#15803D;">+0.04% vs last 30d</span>
      </section>
      <section data-ue-id="desktop-card-2" style="border:1px solid #E4E4E7;border-radius:12px;padding:20px 22px;background:#FFFFFF;display:flex;flex-direction:column;gap:6px;">
        <span data-ue-id="desktop-card-2-label" style="font-size:12px;font-weight:500;color:#71717A;">Median Latency</span>
        <span data-ue-id="desktop-card-2-val" style="font-size:28px;font-weight:600;letter-spacing:-0.03em;font-variant-numeric:tabular-nums;color:#09090B;">14.2 ms</span>
        <span data-ue-id="desktop-card-2-delta" style="font-size:12px;color:#52525B;">p95 within 32 ms SLO</span>
      </section>
      <section data-ue-id="desktop-card-3" style="border:1px solid #E4E4E7;border-radius:12px;padding:20px 22px;background:#FFFFFF;display:flex;flex-direction:column;gap:6px;">
        <span data-ue-id="desktop-card-3-label" style="font-size:12px;font-weight:500;color:#71717A;">Active Workspaces</span>
        <span data-ue-id="desktop-card-3-val" style="font-size:28px;font-weight:600;letter-spacing:-0.03em;font-variant-numeric:tabular-nums;color:#09090B;">1,284</span>
        <span data-ue-id="desktop-card-3-delta" style="font-size:12px;color:#52525B;">Synced across 4 regions</span>
      </section>
    </div>
    <section data-ue-id="desktop-panel" style="flex:1;border:1px solid #E4E4E7;border-radius:14px;padding:24px;background:#FFFFFF;display:flex;flex-direction:column;justify-content:space-between;">
      <div data-ue-id="desktop-panel-head" style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #F4F4F5;padding-bottom:14px;">
        <span data-ue-id="desktop-panel-title" style="font-size:14px;font-weight:600;letter-spacing:-0.01em;color:#18181B;">Recent Deployments</span>
        <span data-ue-id="desktop-panel-meta" style="font-size:12px;color:#71717A;">Updated just now</span>
      </div>
      <div data-ue-id="desktop-panel-rows" style="display:flex;flex-direction:column;gap:12px;padding-top:16px;flex:1;">
        <div data-ue-id="desktop-row-1" style="display:flex;justify-content:space-between;align-items:center;padding:12px 14px;border-radius:10px;background:#FAFAFA;border:1px solid #F4F4F5;font-size:13px;">
          <span style="font-weight:500;color:#18181B;">v2.4.0 · Core Runtime</span>
          <span style="color:#71717A;font-variant-numeric:tabular-nums;">2m ago</span>
        </div>
        <div data-ue-id="desktop-row-2" style="display:flex;justify-content:space-between;align-items:center;padding:12px 14px;border-radius:10px;background:#FAFAFA;border:1px solid #F4F4F5;font-size:13px;">
          <span style="font-weight:500;color:#18181B;">v2.3.9 · Mobile Shell Parity</span>
          <span style="color:#71717A;font-variant-numeric:tabular-nums;">1h ago</span>
        </div>
      </div>
    </section>
  </main>
</div>`,
  },
  phone: {
    preset: 'phone',
    label: '01 Phone',
    platform: 'ios',
    width: 390,
    height: 844,
    dominantBg: '#FFFFFF',
    html: `<div data-ue-id="root-phone" data-screen-label="01 Phone" style="position:relative;overflow:hidden;box-sizing:border-box;width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Noto Sans CJK SC',system-ui,sans-serif;display:flex;flex-direction:column;padding:59px 20px 34px;gap:20px;">
  <header data-ue-id="phone-header" style="display:flex;flex-direction:column;gap:6px;">
    <span data-ue-id="phone-kicker" style="font-size:11px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:#71717A;">Today · Mobile</span>
    <h1 data-ue-id="phone-title" style="margin:0;font-size:30px;line-height:1.12;font-weight:700;letter-spacing:-0.03em;color:#09090B;">Overview</h1>
  </header>
  <section data-ue-id="phone-hero-card" style="border:1px solid #E4E4E7;border-radius:20px;padding:20px;background:#F5F5F7;min-height:164px;display:flex;flex-direction:column;justify-content:space-between;gap:16px;">
    <div data-ue-id="phone-hero-top" style="display:flex;justify-content:space-between;align-items:center;">
      <span data-ue-id="phone-badge" style="font-size:11px;font-weight:600;color:#18181B;background:#FFFFFF;border:1px solid #E4E4E7;border-radius:999px;padding:4px 10px;">Active Sprint</span>
      <span data-ue-id="phone-metric" style="font-size:13px;font-weight:600;font-variant-numeric:tabular-nums;color:#52525B;">84%</span>
    </div>
    <div data-ue-id="phone-hero-copy" style="display:flex;flex-direction:column;gap:4px;">
      <span data-ue-id="phone-card-title" style="font-size:17px;font-weight:600;letter-spacing:-0.015em;color:#09090B;">Design Review Ready</span>
      <span data-ue-id="phone-card-sub" style="font-size:13px;line-height:1.45;color:#52525B;">Tap any module to edit copy, tokens, or spacing live.</span>
    </div>
  </section>
  <div data-ue-id="phone-list" style="display:flex;flex-direction:column;gap:10px;flex:1;">
    <div data-ue-id="phone-row-1" style="min-height:60px;border:1px solid #E4E4E7;border-radius:14px;padding:12px 16px;background:#FFFFFF;display:flex;align-items:center;justify-content:space-between;">
      <div style="display:flex;flex-direction:column;gap:2px;">
        <span style="font-size:14px;font-weight:600;color:#18181B;">Design System Tokens</span>
        <span style="font-size:12px;color:#71717A;">Synced · 0 drift warnings</span>
      </div>
      <span style="font-size:14px;color:#A1A1AA;">›</span>
    </div>
    <div data-ue-id="phone-row-2" style="min-height:60px;border:1px solid #E4E4E7;border-radius:14px;padding:12px 16px;background:#FFFFFF;display:flex;align-items:center;justify-content:space-between;">
      <div style="display:flex;flex-direction:column;gap:2px;">
        <span style="font-size:14px;font-weight:600;color:#18181B;">Interactive Flow</span>
        <span style="font-size:12px;color:#71717A;">4 linked screens</span>
      </div>
      <span style="font-size:14px;color:#A1A1AA;">›</span>
    </div>
  </div>
  <button data-ue-id="phone-cta" style="height:48px;border:none;border-radius:14px;background:#18181B;color:#FFFFFF;font-size:15px;font-weight:600;letter-spacing:-0.01em;">Continue</button>
</div>`,
  },
  slide: {
    preset: 'slide',
    label: '01 Slide 16:9',
    platform: 'deck',
    width: 1280,
    height: 720,
    dominantBg: '#FFFFFF',
    html: `<div data-ue-id="root-slide" data-screen-label="01 Slide 16:9" style="position:relative;overflow:hidden;box-sizing:border-box;width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Noto Sans CJK SC',system-ui,sans-serif;padding:64px 76px 52px;display:flex;flex-direction:column;justify-content:space-between;">
  <header data-ue-id="slide-header" style="display:flex;justify-content:space-between;align-items:center;">
    <span data-ue-id="slide-kicker" style="font-size:13px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#71717A;">01 · Product Architecture</span>
    <span data-ue-id="slide-badge" style="font-size:12px;font-weight:500;color:#52525B;background:#F4F4F5;border:1px solid #E4E4E7;border-radius:999px;padding:5px 12px;">16:9 Keynote · PPTX Ready</span>
  </header>
  <div data-ue-id="slide-body" style="display:flex;flex-direction:column;gap:20px;max-width:940px;">
    <h1 data-ue-id="slide-title" style="margin:0;font-size:56px;line-height:1.06;font-weight:600;letter-spacing:-0.035em;color:#09090B;">Design Once, Ship Everywhere.</h1>
    <p data-ue-id="slide-subtitle" style="margin:0;font-size:21px;line-height:1.48;color:#52525B;max-width:760px;">Deterministic multi-platform artboards with live design tokens, automated craft probes, and native PPTX / Handoff compilation.</p>
  </div>
  <div data-ue-id="slide-pillars" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:28px;border-top:1px solid #E4E4E7;padding-top:24px;">
    <div data-ue-id="slide-pillar-1" style="display:flex;flex-direction:column;gap:6px;">
      <span style="font-size:12px;font-weight:600;color:#71717A;font-variant-numeric:tabular-nums;">01</span>
      <span style="font-size:16px;font-weight:600;letter-spacing:-0.015em;color:#18181B;">Local-First Canvas</span>
      <span style="font-size:13px;line-height:1.45;color:#52525B;">Zero cloud lock-in with Git-tracked semantic HTML and CSS tokens.</span>
    </div>
    <div data-ue-id="slide-pillar-2" style="display:flex;flex-direction:column;gap:6px;">
      <span style="font-size:12px;font-weight:600;color:#71717A;font-variant-numeric:tabular-nums;">02</span>
      <span style="font-size:16px;font-weight:600;letter-spacing:-0.015em;color:#18181B;">Live Craft Probes</span>
      <span style="font-size:13px;line-height:1.45;color:#52525B;">WCAG contrast, safe-area guards, and visual parity checked automatically.</span>
    </div>
    <div data-ue-id="slide-pillar-3" style="display:flex;flex-direction:column;gap:6px;">
      <span style="font-size:12px;font-weight:600;color:#71717A;font-variant-numeric:tabular-nums;">03</span>
      <span style="font-size:16px;font-weight:600;letter-spacing:-0.015em;color:#18181B;">Deterministic Export</span>
      <span style="font-size:13px;line-height:1.45;color:#52525B;">Compile directly to editable PPTX, print PDF, and modular code bundles.</span>
    </div>
  </div>
  <footer data-ue-id="slide-footer" style="display:flex;justify-content:space-between;font-size:13px;color:#71717A;">
    <span data-ue-id="slide-footer-left">AGY Design</span>
    <span data-ue-id="slide-footer-right" style="font-variant-numeric:tabular-nums;">01 / 01</span>
  </footer>
</div>`,
  },
  doc: {
    preset: 'doc',
    label: '01 Document',
    platform: 'doc',
    width: 816,
    height: 1056,
    dominantBg: '#FFFFFF',
    html: `<div data-ue-id="root-doc" data-screen-label="01 Document" style="position:relative;overflow:hidden;box-sizing:border-box;width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Noto Sans CJK SC',system-ui,sans-serif;padding:72px 68px;display:flex;flex-direction:column;gap:28px;">
  <header data-ue-id="doc-header" style="border-bottom:1px solid #E4E4E7;padding-bottom:22px;display:flex;flex-direction:column;gap:10px;">
    <div data-ue-id="doc-meta-row" style="display:flex;justify-content:space-between;align-items:center;">
      <span data-ue-id="doc-meta" style="font-size:11px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#71717A;">Specification · v1.0</span>
      <span data-ue-id="doc-size" style="font-size:11px;color:#71717A;font-variant-numeric:tabular-nums;">US Letter · 816×1056</span>
    </div>
    <h1 data-ue-id="doc-title" style="margin:0;font-size:32px;line-height:1.15;font-weight:600;letter-spacing:-0.03em;color:#09090B;">Design Architecture Brief</h1>
    <p data-ue-id="doc-lead" style="margin:0;font-size:15px;line-height:1.65;color:#3F3F46;">Structured product specification with clean print margins, semantic tokens, and scannable decision tables.</p>
  </header>
  <section data-ue-id="doc-summary-grid" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;">
    <div data-ue-id="doc-summary-1" style="border:1px solid #E4E4E7;border-radius:10px;padding:16px 18px;background:#FAFAFA;display:flex;flex-direction:column;gap:4px;">
      <span style="font-size:11px;font-weight:600;letter-spacing:0.05em;text-transform:uppercase;color:#71717A;">Scope</span>
      <span style="font-size:14px;font-weight:600;color:#18181B;">Core Surface &amp; Interaction System</span>
    </div>
    <div data-ue-id="doc-summary-2" style="border:1px solid #E4E4E7;border-radius:10px;padding:16px 18px;background:#FAFAFA;display:flex;flex-direction:column;gap:4px;">
      <span style="font-size:11px;font-weight:600;letter-spacing:0.05em;text-transform:uppercase;color:#71717A;">Targets</span>
      <span style="font-size:14px;font-weight:600;color:#18181B;">Desktop, iOS, Android &amp; Print PDF</span>
    </div>
  </section>
  <section data-ue-id="doc-block" style="border:1px solid #E4E4E7;border-radius:12px;padding:22px 24px;background:#FFFFFF;display:flex;flex-direction:column;gap:12px;flex:1;">
    <h2 data-ue-id="doc-sec-title" style="margin:0;font-size:16px;font-weight:600;letter-spacing:-0.015em;color:#18181B;">1. Key Principles</h2>
    <p data-ue-id="doc-sec-body" style="margin:0;font-size:14px;line-height:1.65;color:#52525B;">Keep presentation tokens decoupled from behavior, maintain >= 4.5:1 text contrast across light and dark surfaces, and verify layout bounds across all supported viewports.</p>
  </section>
</div>`,
  },
};

/** Resolve initial theme from Antigravity host context, falling back to OS prefers-color-scheme. */
export function detectPreferredTheme(
  hostTheme?: 'light' | 'dark',
  prefersDarkFallback?: boolean,
): 'light' | 'dark' {
  if (hostTheme === 'dark' || hostTheme === 'light') return hostTheme;
  if (typeof prefersDarkFallback === 'boolean') return prefersDarkFallback ? 'dark' : 'light';
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'dark';
}

/** Target theme toggle icon: show Sun when currently dark (switch to light), Moon when currently light (switch to dark). */
export function getThemeToggleIcon(currentTheme: 'light' | 'dark'): '☀' | '☾' {
  return currentTheme === 'dark' ? '☀' : '☾';
}
