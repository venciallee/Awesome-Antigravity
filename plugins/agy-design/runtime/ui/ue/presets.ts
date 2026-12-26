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
    html: `<div data-ue-id="root-desktop" data-screen-label="01 Desktop" style="width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif;display:flex;flex-direction:column;">
  <header data-ue-id="desktop-nav" style="height:56px;padding:0 28px;border-bottom:1px solid #E4E4E7;display:flex;align-items:center;justify-content:space-between;">
    <span data-ue-id="desktop-brand" style="font-weight:600;font-size:14px;letter-spacing:-0.01em;">Workspace</span>
    <span data-ue-id="desktop-nav-meta" style="font-size:12px;color:#71717A;">Desktop 1440×900</span>
  </header>
  <main data-ue-id="desktop-main" style="flex:1;padding:40px 48px;display:flex;flex-direction:column;gap:24px;">
    <div data-ue-id="desktop-hero" style="display:flex;flex-direction:column;gap:8px;max-width:640px;">
      <h1 data-ue-id="desktop-title" style="margin:0;font-size:28px;font-weight:600;letter-spacing:-0.025em;">Untitled Desktop Frame</h1>
      <p data-ue-id="desktop-subtitle" style="margin:0;font-size:14px;line-height:1.5;color:#52525B;">Select any element to inspect Auto-Layout, or describe your layout in Ask Antigravity.</p>
    </div>
    <div data-ue-id="desktop-grid" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;flex:1;">
      <section data-ue-id="desktop-card-1" style="border:1px solid #E4E4E7;border-radius:12px;padding:20px;background:#FAFAFA;"></section>
      <section data-ue-id="desktop-card-2" style="border:1px solid #E4E4E7;border-radius:12px;padding:20px;background:#FAFAFA;"></section>
      <section data-ue-id="desktop-card-3" style="border:1px solid #E4E4E7;border-radius:12px;padding:20px;background:#FAFAFA;"></section>
    </div>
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
    html: `<div data-ue-id="root-phone" data-screen-label="01 Phone" style="width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif;display:flex;flex-direction:column;padding:54px 20px 34px;gap:16px;">
  <header data-ue-id="phone-header" style="display:flex;flex-direction:column;gap:6px;">
    <span data-ue-id="phone-kicker" style="font-size:11px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:#71717A;">Mobile · 390×844</span>
    <h1 data-ue-id="phone-title" style="margin:0;font-size:28px;font-weight:700;letter-spacing:-0.025em;">Untitled Screen</h1>
  </header>
  <section data-ue-id="phone-hero-card" style="border:1px solid #E4E4E7;border-radius:18px;padding:18px;background:#F4F4F5;min-height:160px;display:flex;flex-direction:column;justify-content:flex-end;gap:4px;">
    <span data-ue-id="phone-card-title" style="font-size:15px;font-weight:600;">Primary Module</span>
    <span data-ue-id="phone-card-sub" style="font-size:13px;color:#52525B;">Ready for content or AI iteration</span>
  </section>
  <div data-ue-id="phone-list" style="display:flex;flex-direction:column;gap:10px;flex:1;">
    <div data-ue-id="phone-row-1" style="height:56px;border:1px solid #E4E4E7;border-radius:14px;padding:0 16px;display:flex;align-items:center;font-size:14px;color:#52525B;">List Row 1</div>
    <div data-ue-id="phone-row-2" style="height:56px;border:1px solid #E4E4E7;border-radius:14px;padding:0 16px;display:flex;align-items:center;font-size:14px;color:#52525B;">List Row 2</div>
  </div>
</div>`,
  },
  slide: {
    preset: 'slide',
    label: '01 Slide 16:9',
    platform: 'deck',
    width: 1280,
    height: 720,
    dominantBg: '#FFFFFF',
    html: `<div data-ue-id="root-slide" data-screen-label="01 Slide 16:9" style="width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif;padding:64px 72px;display:flex;flex-direction:column;justify-content:space-between;">
  <span data-ue-id="slide-kicker" style="font-size:15px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:#71717A;">Slide 01 · 1280×720</span>
  <div data-ue-id="slide-body" style="display:flex;flex-direction:column;gap:16px;max-width:860px;">
    <h1 data-ue-id="slide-title" style="margin:0;font-size:52px;line-height:1.08;font-weight:600;letter-spacing:-0.03em;">Presentation Title</h1>
    <p data-ue-id="slide-subtitle" style="margin:0;font-size:22px;line-height:1.45;color:#52525B;">Concise thesis statement ready for editable PPTX export.</p>
  </div>
  <footer data-ue-id="slide-footer" style="display:flex;justify-content:space-between;font-size:14px;color:#71717A;border-top:1px solid #E4E4E7;padding-top:16px;">
    <span data-ue-id="slide-footer-left">AGY Design</span>
    <span data-ue-id="slide-footer-right">01 / 01</span>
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
    html: `<div data-ue-id="root-doc" data-screen-label="01 Document" style="width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif;padding:72px 68px;display:flex;flex-direction:column;gap:24px;">
  <header data-ue-id="doc-header" style="border-bottom:1px solid #E4E4E7;padding-bottom:20px;display:flex;flex-direction:column;gap:8px;">
    <span data-ue-id="doc-meta" style="font-size:12px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:#71717A;">Document · 816×1056</span>
    <h1 data-ue-id="doc-title" style="margin:0;font-size:32px;font-weight:600;letter-spacing:-0.025em;">Untitled Document</h1>
  </header>
  <p data-ue-id="doc-lead" style="margin:0;font-size:15px;line-height:1.65;color:#3F3F46;">Structured one-pager or specification layout with crisp print margins and clean hierarchy.</p>
  <section data-ue-id="doc-block" style="border:1px solid #E4E4E7;border-radius:10px;padding:20px;background:#FAFAFA;min-height:180px;"></section>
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
