import { loadProjectConfig } from '../config/project.ts';
import type { Platform } from '../drivers/types.ts';
import { pageUrl } from '../hub/access.ts';

export const appIdInput = { type: 'string', description: 'Target bundle ID or Android package. Defaults to project config.' };

export function previewAddress(baseUrl: string, platform: Platform, device: string, windowId: string,
  projectRoot: string | undefined, appId: unknown) {
  const url = pageUrl(baseUrl, { platform, device, window: windowId });
  let app = typeof appId === 'string' ? appId.trim() : '';
  if (!app) {
    try {
      const config = loadProjectConfig(projectRoot).config.apps?.[platform];
      app = (platform === 'android' ? config?.packageName : config?.bundleId)?.trim() || '';
    } catch {
      // An invalid optional project file must not prevent opening the device preview.
    }
  }
  if (app) url.searchParams.set('app', app);
  return url;
}

// Only the browser host knows which tabs belong to the requesting window.
// Never infer that scope from the MCP process ID or a shared Hub registry.
export function planPreview(target: URL, currentWindowTabs: unknown, limit = process.env.MOBILE_USE_MAX_TABS) {
  const n = Number(limit);
  const maxTabs = Number.isSafeInteger(n) && n > 0 ? n : 5;
  if (!Array.isArray(currentWindowTabs)) return { action: 'inspect', maxTabs };
  const seen = new Set<string>();
  const tabs = [];
  for (const tab of currentWindowTabs) {
    if (typeof tab?.id !== 'string' || !tab.id || seen.has(tab.id) || typeof tab.url !== 'string') continue;
    let url: URL;
    try { url = new URL(tab.url); } catch { continue; }
    if (!url || url.origin !== target.origin || url.pathname !== '/' || url.username || url.password) continue;
    const params = url.searchParams;
    if (!params.has('platform') || !params.has('device')) continue;
    seen.add(tab.id);
    const used = Number(params.get('used'));
    const providerTabId = typeof tab.providerTabId === 'string' ? tab.providerTabId.trim() : '';
    tabs.push({ id: tab.id as string, providerTabId, params, hash: url.hash, used: Number.isSafeInteger(used) && used > 0 ? used : 0 });
  }
  // Inherit a preview group only from the browser's current-window inventory.
  const scopes = new Set(tabs.map(t => t.params.get('scope')).filter(s => s && /^[a-f0-9-]{36}$/.test(s)));
  if (scopes.size === 1) target.searchParams.set('joinScope', [...scopes][0]!);
  tabs.sort((a, b) => b.used - a.used);
  const wanted = target.searchParams;
  const same = tabs.find(({ params }) => params.get('platform') === wanted.get('platform')
    && params.get('app') === wanted.get('app')
    && (wanted.has('app') || params.get('device') === wanted.get('device')));
  const chosen = same ?? (tabs.length >= maxTabs ? tabs.at(-1) : undefined);
  if (!chosen) return { action: 'open', maxTabs };
  // A tab without the current page key shows nothing of the device, so it needs the new link.
  const isCurrent = same && same.params.get('device') === wanted.get('device') && same.hash === target.hash;
  const action = isCurrent ? 'focus' : 'navigate';
  // The browser handle selects a page. The desktop host uses a separate ID
  // to reveal that same page in the calling conversation's panel.
  return {
    action, tabId: chosen.id, maxTabs, reason: same ? 'same-target' : 'lru',
    ...(chosen.providerTabId ? { providerTabId: chosen.providerTabId } : {}),
  };
}
