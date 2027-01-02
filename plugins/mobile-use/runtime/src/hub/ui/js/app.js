async function bootstrapAll() {
  if (locked) {
    isConnecting = false;
    renderDevicePicker();
    renderScreen();
    return;
  }
  const startedAt = Date.now();
  isConnecting = true;
  renderDevicePicker();
  // The address names the device, so its picture need not wait for the device list.
  if (activeDevice && canPlayNativeVideo() && activeTransport !== 'webrtc') {
    renderScreen();
  } else if (!activeDevice || phoneScreen.children.length === 0) {
    phoneFrame.classList.remove('has-live');
    phoneScreen.replaceChildren(renderConnectingView(t().connectingTitle(t().platSimName(activePlatform)), t().connectingSub));
  }

  const doctorPromise = loadDoctor();
  await Promise.all([loadDevices(), loadStatus()]);
  resolveAutoPlatform();
  resolveDeviceForActivePlatform();
  syncPlatformButtons();
  updateUrl();

  if (activeDevice) {
    if (activePlatform === 'ios' && !isPlayingNativeVideo()) {
      await ensureServeSimForDevice(activeDevice);
    }
    isConnecting = false;
    renderDevicePicker();
    renderScreen();
    await doctorPromise;
    renderSetupBanner();
    if (sheet.classList.contains('open')) renderSheet();
    return;
  }

  await doctorPromise;
  const remaining = 320 - (Date.now() - startedAt);
  if (remaining > 0) await new Promise((r) => setTimeout(r, remaining));
  isConnecting = false;
  resolveAutoPlatform();
  resolveDeviceForActivePlatform();
  syncPlatformButtons();
  renderDevicePicker();
  updateUrl();
  renderScreen();
  if (sheet.classList.contains('open')) renderSheet();
}

updateWebRtcStatusUi('idle', '');

const savedTheme = (() => { try { return localStorage.getItem('mobile-use-shell-theme'); } catch { return null; } })();
const prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
applyShellTheme(savedTheme || (prefersLight ? 'light' : 'dark'), false);
applyStaticTranslations();
syncPlatformButtons();
renderSetupBanner();

if (window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', (e) => {
    const stored = (() => { try { return localStorage.getItem('mobile-use-shell-theme'); } catch { return null; } })();
    if (!stored) applyShellTheme(e.matches ? 'light' : 'dark', false);
  });
}

window.addEventListener('focus', markPreviewUsed);
document.addEventListener('visibilitychange', markPreviewUsed);
markPreviewUsed();

applySkyDiveI18n();
setActiveMode(activeMode, false, false);
if (!explicitUrlMode) {
  hubFetch('/api/config').then((r) => r.json()).then((d) => {
    if (d && d.config && d.config.executionMode) {
      setActiveMode(d.config.executionMode, false, false);
    }
  }).catch(() => {});
}

setInterval(() => { if (!document.hidden && monitor.open) sample(); }, 5000);

bootstrapAll();
if (!pageKey) checkOutdatedHub();
setInterval(() => {
  if (document.hidden || locked) return;
  loadStatus();
  if (activeMode !== 'mobile-use' && !sdEventSource) loadSkyDiveStatus(true);
}, 3000);
setInterval(() => {
  const liveImg = phoneScreen.querySelector('img');
  if (liveImg && liveImg.naturalWidth > 0 && liveImg.naturalHeight > 0) {
    adaptToLivePicture(liveImg.naturalWidth, liveImg.naturalHeight);
    return;
  }
  const liveVideo = phoneScreen.querySelector('video');
  if (liveVideo && liveVideo.videoWidth > 0 && liveVideo.videoHeight > 0) {
    adaptToLivePicture(liveVideo.videoWidth, liveVideo.videoHeight);
  }
}, 600);
