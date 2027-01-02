const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Device names, logs and paths come from outside the page. Escape them before they join markup. */
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

const params = new URLSearchParams(window.location.search);
const explicitUrlPlatform = params.get('platform');
const explicitUrlLang = params.get('lang');
let activePlatform = explicitUrlPlatform === 'android' ? 'android' : 'ios';
let activeDevice = params.get('device') || '';
let userPickedPlatform = Boolean(explicitUrlPlatform);
let deviceAppearance = 'light';
let snapshotTimer = null;
let streamWatchdog = null;
let triggerScreenTick = null;
let jobPollTimer = null;
let activeTab = 'setup';
let isConnecting = true;
let latestStatus = null;
let latestDoctor = null;
let doctorError = null;
let latestDevices = [];
let latestJobs = [];
let latestConfigData = null;

const platIosBtn = document.getElementById('plat-ios');
const platAndroidBtn = document.getElementById('plat-android');
const pickerTrigger = document.getElementById('picker-trigger');
const pickerLabel = document.getElementById('picker-label');
const pickerOs = document.getElementById('picker-os');
const pickerPop = document.getElementById('picker-pop');
const pickerMenu = document.getElementById('picker-menu');
const statusDot = document.getElementById('status-dot');
const transportMjpegBtn = document.getElementById('transport-mjpeg');
const transportWebrtcBtn = document.getElementById('transport-webrtc');
const webrtcStatusPill = document.getElementById('webrtc-status-pill');
const perfChip = document.getElementById('perf-chip');
const perfChipText = document.getElementById('perf-chip-text');
const phoneFrame = document.getElementById('phone-frame');

const explicitUrlTransport = params.get('transport');
let savedTransport = null;
try { savedTransport = localStorage.getItem('mobile-use-transport'); } catch {}
let activeTransport = (explicitUrlTransport === 'webrtc' || explicitUrlTransport === 'mjpeg')
  ? explicitUrlTransport
  : (savedTransport === 'webrtc' ? 'webrtc' : 'mjpeg');
const webrtcClientId = 'hub-' + Math.random().toString(36).slice(2, 10);
let webrtcPeer = null;
let webrtcSessionId = null;
let webrtcConnectToken = 0;
let webrtcNegotiationTimer = null;
let webrtcNegotiationAbort = null;
let webrtcFirstFrameTimer = null;

const phoneScreen = document.getElementById('phone-screen');
const sheet = document.getElementById('sheet');
const sheetBackdrop = document.getElementById('sheet-backdrop');
const sheetBody = document.getElementById('sheet-body');
const toastEl = document.getElementById('toast');
const setupBanner = document.getElementById('setup-banner');
const btnDrawer = document.getElementById('btn-drawer');
const langBtn = document.getElementById('lang-btn');
const themeBtn = document.getElementById('theme-btn');
const appearanceBtn = document.getElementById('btn-appearance');
const duoFoldBtn = document.getElementById('btn-duo-fold');
const watchCrownBtn = document.getElementById('watch-crown');

const SUN_ICON = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
const MOON_ICON = '<svg viewBox="0 0 24 24"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';
const CHECK_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2400);
}

function markPreviewUsed() {
  if (document.hidden) return;
  const next = new URL(window.location.href);
  next.searchParams.set('used', String(Date.now()));
  window.history.replaceState({}, '', next);
}

function updateUrl() {
  const next = new URL(window.location.href);
  const query = next.searchParams;
  query.delete('joinScope');
  query.set('scope', scope);
  trackDevice();
  const platform = activePlatform === 'ios' && explicitUrlPlatform === 'watchos'
    && activeDevice === params.get('device') ? 'watchos' : activePlatform;
  if (query.get('platform') !== platform || query.get('device') !== activeDevice) query.delete('app');
  const label = query.get('app')?.split('.').pop() || activeDevice;
  document.title = label ? label + ' · Mobile Use' : 'Mobile Use — Live Preview Hub';
  query.set('platform', platform);
  if (activeDevice) next.searchParams.set('device', activeDevice);
  else next.searchParams.delete('device');
  window.history.replaceState({}, '', next.toString());
}

// The link from the MCP server has the page's key after the "#". Keep it only there. A stored key would also
// work when another website shows this page in a frame, and that website could then use the device.
const readPageKey = () => new URLSearchParams(new URL(window.location.href).hash.slice(1)).get('page');
const pageKey = readPageKey();
/** The Hub refuses this page, because it has no key or a wrong one. */
let locked = !pageKey;
/** The Hub runs inside a window from before an update. It reads this page from the disk, so the page is newer. */
let outdatedHub = false;
window.addEventListener('hashchange', () => {
  if (readPageKey() !== pageKey) window.location.reload();
});

function lockPage() {
  if (locked) return;
  locked = true;
  disconnectSkyDiveEvents();
  renderDevicePicker();
  renderScreen();
}

/** An outdated window never gives a link with a key, so its user must restart it instead of opening the preview again. */
async function checkOutdatedHub() {
  // Without an answer the page stays as it is: locked, with the usual advice.
  const health = await fetch('/api/health', { cache: 'no-store' }).then((res) => res.json()).catch(() => null);
  if (typeof health?.apiVersion !== 'number' || health.protocol) return;
  outdatedHub = true;
  renderDevicePicker();
  renderScreen();
}

/**
 * Signs the address of something to read. Images, event streams and downloads cannot send the key in a header, and
 * it must not be in an address. An open page also reads all the time. If the Hub has ended and another program has
 * its port, these reads give that program only signatures, which are no use to it.
 */
async function signedUrl(path) {
  const url = new URL(path, window.location.href);
  url.searchParams.set('at', String(Date.now()));
  const address = url.pathname + url.search;
  const text = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', text.encode(pageKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, text.encode(address)));
  return `${address}&sig=${Array.from(signature, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

async function isRefused(res) {
  return res.status === 403 && (await res.clone().json().catch(() => ({}))).code === 'PAGE_KEY_REQUIRED';
}

/** Use this for every request to the Hub. For an image, event stream or download, use signedUrl. */
async function hubFetch(path, options = {}) {
  if (locked) return new Response(JSON.stringify({ ok: false, error: lockedText().sub }), { status: 403 });
  const isRead = (options.method ?? 'GET') === 'GET';
  // A change is sent without waiting for anything, because the page may be closing.
  const send = async () => (isRead
    ? fetch(await signedUrl(path), options)
    : fetch(path, { ...options, headers: { ...options.headers, authorization: `Bearer ${pageKey}` } }));
  let res = await send();
  // A read can wait so long for a free connection that its signature is too old. The key is still good then.
  if (isRead && await isRefused(res)) res = await send();
  if (await isRefused(res)) lockPage();
  return res;
}

async function fetchWithTimeout(url, opts = {}, timeoutMs = 6000) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    return await hubFetch(url, ctrl ? { ...opts, signal: ctrl.signal } : opts);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function devicePlatform() {
  return latestDevices.find(d => d.id === activeDevice && d.platform === activePlatform)?.runtime || activePlatform;
}

// Each live tab holds a shared lock until it changes devices or unloads.
// The URL's window parameter identifies an MCP process, never a tab group.
// A link copied from a live page must not grant membership in its window.
const navigation = window.performance?.getEntriesByType('navigation')[0]?.type;
const invited = params.get('joinScope') || (navigation === 'reload' ? params.get('scope') : null);
const scope = /^[a-f0-9-]{36}$/.test(invited) ? invited : crypto.randomUUID();
const monitor = document.getElementById('monitor');
const monitorBtn = document.getElementById('monitor-btn');
const monitorCount = document.getElementById('monitor-count');
const closeDevices = document.getElementById('shutdown');
const report = document.getElementById('usage');
const message = document.getElementById('resource-message');
const changes = typeof BroadcastChannel === 'function' ? new BroadcastChannel('mobile-use-shutdown') : null;
let releaseDevice, heldDevice = '', targets = [], busy = false, sampling = false;
function trackDevice() {
  const key = activeDevice ? devicePlatform() + ':' + activeDevice : '';
  if (heldDevice === key) return;
  releaseDevice?.();
  heldDevice = key;
  if (!key || !navigator.locks) return;
  const lifetime = new Promise(resolve => { releaseDevice = resolve; });
  navigator.locks.request('mobile:' + scope + ':' + key, { mode: 'shared' }, () => lifetime).catch(() => {});
}
async function windowDevices() {
  const own = new Set(), other = new Set();
  if (!navigator.locks) {
    if (heldDevice) own.add(heldDevice);
    return { own, other };
  }
  for (const lock of (await navigator.locks.query()).held) {
    if (!lock.name.startsWith('mobile:')) continue;
    const [, group, ...parts] = lock.name.split(':');
    (group === scope ? own : other).add(parts.join(':'));
  }
  return { own, other };
}
const resourceKey = d => d.platform + ':' + d.id;
function stopped(key) {
  latestDevices = latestDevices.flatMap(d => {
    if ((d.runtime || d.platform) + ':' + d.id !== key) return [d];
    // Android serials disappear on shutdown. Apple UDIDs remain bootable.
    return d.platform === 'android' ? [] : [{ ...d, state: 'shutdown' }];
  });
  if (heldDevice === key) {
    activeDevice = '';
    updateUrl();
    renderScreen();
  }
  renderDevicePicker();
}
if (changes) changes.onmessage = e => stopped(e.data);
