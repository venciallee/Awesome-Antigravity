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
    html: `<div data-ue-id="root-desktop" data-screen-label="01 Desktop" data-modality="blank" style="position:relative;overflow:hidden;box-sizing:border-box;width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','PingFang SC','Noto Sans CJK SC',system-ui,sans-serif;display:flex;flex-direction:column;">
  <div data-ue-id="desktop-chrome" data-ue-chrome="true" style="height:40px;padding:0 16px;border-bottom:1px solid #ECECEF;background:#FAFAFA;display:flex;align-items:center;justify-content:space-between;flex-shrink:0;pointer-events:none;user-select:none;">
    <div style="display:inline-flex;align-items:center;gap:8px;">
      <span style="width:11px;height:11px;border-radius:999px;background:#FF5F56;border:0.5px solid rgba(0,0,0,0.12);display:inline-block;"></span>
      <span style="width:11px;height:11px;border-radius:999px;background:#FFBD2E;border:0.5px solid rgba(0,0,0,0.12);display:inline-block;"></span>
      <span style="width:11px;height:11px;border-radius:999px;background:#27C93F;border:0.5px solid rgba(0,0,0,0.12);display:inline-block;"></span>
    </div>
    <span style="font-size:11px;font-weight:500;color:#A1A1AA;font-variant-numeric:tabular-nums;">1440 × 900</span>
  </div>
  <main data-ue-id="desktop-stage" style="position:relative;flex:1;width:100%;"></main>
</div>`,
  },
  phone: {
    preset: 'phone',
    label: '01 Phone',
    platform: 'ios',
    width: 393,
    height: 852,
    dominantBg: '#FFFFFF',
    html: `<div data-ue-id="root-phone" data-screen-label="01 Phone" data-modality="blank" style="position:relative;overflow:hidden;box-sizing:border-box;width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','PingFang SC','Noto Sans CJK SC',system-ui,sans-serif;display:flex;flex-direction:column;">
  <div data-ue-id="phone-status-bar" data-ue-chrome="true" style="position:relative;height:59px;padding:16px 26px 0;display:flex;align-items:center;justify-content:space-between;flex-shrink:0;pointer-events:none;user-select:none;">
    <span style="font-size:15px;font-weight:600;letter-spacing:-0.02em;color:#141413;font-variant-numeric:tabular-nums;">9:41</span>
    <span aria-hidden="true" style="position:absolute;left:50%;top:12px;transform:translateX(-50%);width:120px;height:34px;border-radius:999px;background:#141413;"></span>
    <span aria-hidden="true" style="display:inline-flex;align-items:center;gap:6px;color:#141413;">
      <svg width="17" height="12" viewBox="0 0 17 12" fill="currentColor"><rect x="0" y="7" width="3" height="5" rx="0.8"/><rect x="4.5" y="5" width="3" height="7" rx="0.8"/><rect x="9" y="2.5" width="3" height="9.5" rx="0.8"/><rect x="13.5" y="0" width="3" height="12" rx="0.8"/></svg>
      <svg width="25" height="12" viewBox="0 0 25 12" fill="none"><rect x="0.75" y="1" width="20.5" height="10" rx="2.8" stroke="currentColor" stroke-width="1.2" opacity="0.45"/><rect x="2.5" y="2.75" width="17" height="6.5" rx="1.4" fill="currentColor"/><path d="M23 4.2v3.6a1.4 1.4 0 0 0 0-3.6Z" fill="currentColor" opacity="0.45"/></svg>
    </span>
  </div>
  <main data-ue-id="phone-stage" style="position:relative;flex:1;width:100%;"></main>
  <div data-ue-id="phone-home-indicator" data-ue-chrome="true" style="height:34px;display:flex;align-items:flex-end;justify-content:center;padding-bottom:8px;flex-shrink:0;pointer-events:none;user-select:none;">
    <span aria-hidden="true" style="width:134px;height:5px;border-radius:999px;background:rgba(20,20,19,0.22);"></span>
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
    html: `<div data-ue-id="root-slide" data-screen-label="01 Slide 16:9" data-modality="blank" style="position:relative;overflow:hidden;box-sizing:border-box;width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','PingFang SC','Noto Sans CJK SC',system-ui,sans-serif;display:flex;flex-direction:column;">
  <main data-ue-id="slide-stage" style="position:relative;flex:1;width:100%;"></main>
  <div data-ue-id="slide-chrome" data-ue-chrome="true" style="position:absolute;right:24px;bottom:18px;font-size:11px;font-weight:500;color:#A1A1AA;font-variant-numeric:tabular-nums;pointer-events:none;user-select:none;">16:9 · 1280×720</div>
</div>`,
  },
  doc: {
    preset: 'doc',
    label: '01 Document',
    platform: 'doc',
    width: 816,
    height: 1056,
    dominantBg: '#FFFFFF',
    html: `<div data-ue-id="root-doc" data-screen-label="01 Document" data-modality="blank" style="position:relative;overflow:hidden;box-sizing:border-box;width:100%;height:100%;background:#FFFFFF;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','PingFang SC','Noto Sans CJK SC',system-ui,sans-serif;padding:64px;display:flex;flex-direction:column;">
  <main data-ue-id="doc-stage" style="position:relative;flex:1;width:100%;"></main>
  <div data-ue-id="doc-chrome" data-ue-chrome="true" style="position:absolute;right:28px;bottom:20px;font-size:11px;font-weight:500;color:#A1A1AA;font-variant-numeric:tabular-nums;pointer-events:none;user-select:none;">US Letter · 816×1056</div>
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
