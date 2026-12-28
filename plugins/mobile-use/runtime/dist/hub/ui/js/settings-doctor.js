function applyStaticTranslations() {
  const tr = t();
  document.documentElement.lang = tr.htmlLang;
  setMenuLabel(langBtn, tr.languageLabel);
  setMenuLabel(document.getElementById('btn-refresh'), tr.refreshLabel);
  setMenuLabel(document.getElementById('btn-restart'), tr.dockRestart);
  setMenuLabel(btnDrawer, tr.dockDrawer);
  perfChip.title = tr.perfChipTitle;
  setTip(document.getElementById('btn-home'), tr.dockHome);
  setTip(document.getElementById('btn-back'), tr.dockBack);
  setTip(document.getElementById('btn-shot'), tr.dockShot);
  setTip(document.getElementById('btn-keyboard'), tr.keyboardTip);
  setTip(watchCrownBtn, tr.dockHome);
  moreBtn.setAttribute('aria-label', tr.moreTip);
  document.getElementById('zoom-in').setAttribute('aria-label', tr.zoomIn);
  document.getElementById('zoom-out').setAttribute('aria-label', tr.zoomOut);
  document.getElementById('zoom-fit').title = tr.zoomFit;
  transportMjpegBtn.textContent = tr.transportAuto;
  updateMonitorBadge();
  sheet.setAttribute('aria-label', tr.sheetAria);
  document.getElementById('sheet-close').title = tr.sheetClose;
  document.querySelectorAll('[data-label]').forEach((el) => {
    if (tr[el.dataset.label]) el.setAttribute('aria-label', tr[el.dataset.label]);
  });
  const transportTitleEl = document.getElementById('transport-title');
  const transportHintEl = document.getElementById('transport-hint');
  if (transportTitleEl && tr.transportTitle) transportTitleEl.textContent = tr.transportTitle;
  if (transportHintEl && tr.transportHint) transportHintEl.textContent = tr.transportHint;

  const tabMap = { setup: tr.tabSetup, paths: tr.tabPaths, perf: tr.tabPerf, scenarios: tr.tabScenarios };
  document.querySelectorAll('.tab').forEach((el) => {
    if (tabMap[el.dataset.tab]) el.textContent = tabMap[el.dataset.tab];
  });

  const currentTheme = document.documentElement.dataset.theme || 'dark';
  setMenuLabel(themeBtn, currentTheme === 'dark' ? tr.themeLightLabel : tr.themeDarkLabel);
  updateAppearanceButton();
  updatePerfChip(latestStatus);
}

function applyLanguage(lang, persist = false) {
  activeLang = lang === 'en' ? 'en' : 'zh';
  if (persist) {
    try { localStorage.setItem('mobile-use-lang', activeLang); } catch {}
  }
  applyStaticTranslations();
  renderDevicePicker();
  renderSetupBanner();
  if (activeDevice) adaptFrameToDevice(frameSize.width, frameSize.height);
  else renderScreen();
  if (sheet.classList.contains('open')) renderSheet();
}

function applyShellTheme(theme, persist = false) {
  document.documentElement.dataset.theme = theme;
  setMenuLabel(themeBtn, theme === 'dark' ? t().themeLightLabel : t().themeDarkLabel);
  if (persist) {
    try { localStorage.setItem('mobile-use-shell-theme', theme); } catch {}
  }
}

function updateAppearanceButton() {
  appearanceBtn.innerHTML = deviceAppearance === 'dark' ? MOON_ICON : SUN_ICON;
  appearanceBtn.classList.toggle('active', deviceAppearance === 'dark');
  setTip(appearanceBtn, deviceAppearance === 'dark' ? t().deviceDarkTitle : t().deviceLightTitle);
}

function syncPlatformButtons() {
  platIosBtn.classList.toggle('active', activePlatform === 'ios');
  platAndroidBtn.classList.toggle('active', activePlatform === 'android');
  phoneFrame.dataset.platform = activePlatform;
}

function syncDynamicSheetTabs() {
  const hasPerf = Boolean(latestStatus && latestStatus.lastPerf && Object.keys(latestStatus.lastPerf).length > 0);
  const hasScenarios = Boolean(latestStatus && latestStatus.scenarios && latestStatus.scenarios.length > 0);
  const perfTab = document.querySelector('.tab[data-tab="perf"]');
  const scTab = document.querySelector('.tab[data-tab="scenarios"]');
  if (perfTab) perfTab.style.display = hasPerf ? '' : 'none';
  if (scTab) scTab.style.display = hasScenarios ? '' : 'none';
  if ((activeTab === 'perf' && !hasPerf) || (activeTab === 'scenarios' && !hasScenarios)) {
    activeTab = 'setup';
  }
}

function openSheet(tab) {
  closePicker();
  toggleMore(false);
  if (tab) activeTab = tab;
  syncDynamicSheetTabs();
  document.querySelectorAll('.tab').forEach((el) => {
    el.classList.toggle('active', el.dataset.tab === activeTab);
  });
  sheet.classList.add('open');
  sheetBackdrop.classList.add('open');
  btnDrawer.classList.add('active');
  renderSheet();
  if (activeTab === 'paths') loadConfig().then(renderSheet);
}

function closeSheet() {
  sheet.classList.remove('open');
  sheetBackdrop.classList.remove('open');
  btnDrawer.classList.remove('active');
}

async function triggerSetupAction(action, platform = activePlatform, deviceId) {
  closePicker();
  try {
    const res = await hubFetch('/api/setup/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, platform, deviceId, windowId: params.get('window') }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || t().opStartFail);
      return;
    }
    showToast(data.job.label);
    await pollSetupJobs();
  } catch {
    showToast(t().opTriggerFail);
  }
}

async function pollSetupJobs() {
  try {
    const res = await hubFetch('/api/setup/status');
    if (!res.ok) return;
    const data = await res.json();
    latestJobs = data.jobs || [];
  } catch {
    return;
  }

  const anyRunning = latestJobs.some((j) => j.status === 'running');
  renderDevicePicker();
  renderSetupBanner();
  if (!activeDevice) renderScreen();
  if (sheet.classList.contains('open') && activeTab === 'setup') renderSheet();

  if (anyRunning) {
    if (!jobPollTimer) jobPollTimer = setInterval(pollSetupJobs, 1200);
  } else if (jobPollTimer) {
    clearInterval(jobPollTimer);
    jobPollTimer = null;
    const latestJob = latestJobs[0];
    if (latestJob && latestJob.status === 'error') {
      showToast(latestJob.error || t().bootFailedToast);
    }
    if (activeDevice && (!latestJob || latestJob.action !== 'boot_device')) {
      await loadDoctor();
      if (latestJob && latestJob.action === 'install_ios_serve_sim' && latestJob.status === 'done') {
        await ensureServeSimForDevice(activeDevice);
        renderScreen();
      }
      renderSetupBanner();
      if (sheet.classList.contains('open')) renderSheet();
    } else {
      await bootstrapAll();
    }
  }
}

async function restartMobileUse() {
  showToast(t().restartingToast);
  let oldPid = null;
  try {
    const res = await fetchWithTimeout('/api/restart', { method: 'POST' }, 3000);
    if (!res.ok) {
      showToast(t().restartCantToast);
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (data && typeof data.pid === 'number') oldPid = data.pid;
  } catch {
    // Expected while server closes
  }
  cleanupWebRtc('restart', false);
  if (snapshotTimer) { clearTimeout(snapshotTimer); snapshotTimer = null; }
  if (streamWatchdog) { clearInterval(streamWatchdog); streamWatchdog = null; }
  const prevImg = phoneScreen.querySelector('img');
  if (prevImg) prevImg.src = '';
  isConnecting = true;
  phoneFrame.classList.remove('has-live');
  renderDevicePicker();
  phoneScreen.replaceChildren(renderConnectingView(t().restartingToast, t().connectingSub));
  await new Promise((r) => setTimeout(r, 450));
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      const h = await fetchWithTimeout('/api/health', { cache: 'no-store' }, 1500);
      if (h.ok) {
        const info = await h.json().catch(() => ({}));
        if (!oldPid || !info.pid || info.pid !== oldPid) {
          window.location.reload();
          return;
        }
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 350));
  }
  showToast(t().restartTimeoutToast);
  await bootstrapAll();
}

function updatePerfChip(status) {
  const key = `${activePlatform}:${activeDevice}`;
  const latest = (status && status.lastPerf && (status.lastPerf[key] || Object.values(status.lastPerf)[0])) || null;
  if (!latest) {
    perfChip.className = 'perf-chip';
    return;
  }
  perfChip.className = `perf-chip visible ${latest.passed ? 'pass' : 'fail'}`;
  perfChipText.textContent = latest.passed ? t().perfPass : t().perfFail;
}

function renderSheet() {
  const tr = t();
  if (activeTab === 'perf') {
    const key = `${activePlatform}:${activeDevice}`;
    const latest = (latestStatus && latestStatus.lastPerf && (latestStatus.lastPerf[key] || Object.values(latestStatus.lastPerf)[0])) || null;
    if (!latest) {
      sheetBody.innerHTML = `<div class="muted">${tr.noPerfMsg}</div>`;
      return;
    }
    const gfx = latest.metrics && latest.metrics.gfxinfo;
    const violations = (latest.metrics && latest.metrics.violations) || [];
    sheetBody.innerHTML = `
      <div style="font-weight:600;">${esc(latest.summary)}</div>
      <div class="muted" style="font-size:11px;">${esc(tr.updatedAt(latest.updatedAt))}</div>
      ${gfx ? `
        <div class="metric-grid">
          <div class="metric-tile"><div class="metric-label">${tr.metricJank}</div><div class="metric-val">${esc(gfx.jankyPercent)}% (${esc(gfx.jankyFrames)}/${esc(gfx.totalFrames)})</div></div>
          <div class="metric-tile"><div class="metric-label">${tr.metricP95}</div><div class="metric-val">${esc(gfx.p95Ms)} ms</div></div>
          <div class="metric-tile"><div class="metric-label">${tr.metricUi}</div><div class="metric-val">${esc(gfx.slowUiThreadCount)}</div></div>
          <div class="metric-tile"><div class="metric-label">${tr.metricDraw}</div><div class="metric-val">${esc(gfx.slowIssueDrawCommands)}</div></div>
        </div>
      ` : ''}
      ${violations.length ? `<div style="color:var(--fail);">${violations.map(esc).join('<br>')}</div>` : ''}
    `;
    return;
  }

  if (activeTab === 'scenarios') {
    const scenarios = (latestStatus && latestStatus.scenarios) || [];
    if (!scenarios.length) {
      sheetBody.innerHTML = `<div class="muted">${tr.noScenariosMsg}</div>`;
      return;
    }
    sheetBody.innerHTML = '';
    for (const sc of scenarios) {
      const btn = document.createElement('button');
      btn.className = 'scenario-item';
      btn.type = 'button';
      btn.disabled = !sc.deepLink;
      btn.innerHTML = `<span>${esc(sc.name)}</span><span class="scenario-tag">${esc(sc.category || 'flow')}</span>`;
      btn.onclick = async () => {
        if (!sc.deepLink || !activeDevice) return;
        const res = await hubFetch('/api/scenario', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ platform: devicePlatform(), deviceId: activeDevice, deepLink: sc.deepLink }),
        });
        showToast(res.ok ? tr.scenarioOpened(sc.name) : tr.scenarioFailed);
      };
      sheetBody.appendChild(btn);
    }
    return;
  }

  if (activeTab === 'setup') {
    const checks = (latestDoctor && latestDoctor.checks || []).filter((c) => c.platform === activePlatform);
    if (!checks.length) {
      sheetBody.innerHTML = `<div class="muted">${tr.doctorLoading}</div>`;
      return;
    }
    sheetBody.innerHTML = '';
    for (const item of checks) {
      const card = document.createElement('div');
      card.className = 'check-card';
      card.innerHTML = `
        <div class="check-row">
          <span class="check-left"><span class="badge ${item.available ? 'ok' : 'miss'}">${item.available ? '✓' : ''}</span><span>${esc(checkLabel(item.name))}</span></span>
          <span class="muted" style="font-size:10.5px;">${item.required ? tr.requiredTag : tr.optionalTag}</span>
        </div>
        ${item.available && item.version ? `<div class="muted" style="font-size:11px;">${esc(item.version)}</div>` : ''}
      `;
      if (!item.available) {
        if (item.name === 'serve-sim') {
          const ssJob = latestJobs.find((j) => j.platform === 'ios' && j.action === 'install_ios_serve_sim');
          const isRunning = Boolean(ssJob && ssJob.status === 'running');
          const isError = Boolean(ssJob && ssJob.status === 'error');
          if (isRunning) {
            const bar = document.createElement('div');
            bar.className = 'progress-bar';
            bar.innerHTML = '<div class="progress-fill"></div>';
            card.appendChild(bar);
            if (ssJob.lastLine) {
              const log = document.createElement('div');
              log.className = 'job-log';
              log.textContent = ssJob.lastLine;
              card.appendChild(log);
            }
          } else if (isError) {
            const errLog = document.createElement('div');
            errLog.className = 'job-log';
            errLog.style.color = 'var(--fail)';
            errLog.textContent = ssJob.error || tr.setupErrFallback;
            card.appendChild(errLog);
          }
          const btn = document.createElement('button');
          btn.className = 'btn-primary';
          btn.type = 'button';
          btn.disabled = isRunning;
          btn.textContent = isRunning
            ? tr.bannerBtnRunning
            : isError
              ? tr.bannerBtnRetry
              : tr.installServeSimBtn;
          btn.onclick = () => triggerSetupAction('install_ios_serve_sim', 'ios');
          card.appendChild(btn);
        } else if (item.name === 'idb') {
          const idbJob = latestJobs.find((j) => j.platform === 'ios' && (j.action === 'install_ios_idb' || j.action === 'setup_ios_all'));
          const isRunning = Boolean(idbJob && idbJob.status === 'running');
          const isError = Boolean(idbJob && idbJob.status === 'error');
          if (isRunning) {
            const bar = document.createElement('div');
            bar.className = 'progress-bar';
            bar.innerHTML = '<div class="progress-fill"></div>';
            card.appendChild(bar);
            if (idbJob.lastLine) {
              const log = document.createElement('div');
              log.className = 'job-log';
              log.textContent = idbJob.lastLine;
              card.appendChild(log);
            }
          } else if (isError) {
            const errLog = document.createElement('div');
            errLog.className = 'job-log';
            errLog.style.color = 'var(--fail)';
            errLog.textContent = idbJob.error || tr.setupErrFallback;
            card.appendChild(errLog);
          }
          const btn = document.createElement('button');
          btn.className = 'btn-secondary';
          btn.type = 'button';
          btn.disabled = isRunning;
          btn.textContent = isRunning
            ? tr.bannerBtnRunning
            : isError
              ? tr.bannerBtnRetry
              : tr.installIdbBtn;
          btn.onclick = () => triggerSetupAction('install_ios_idb', 'ios');
          card.appendChild(btn);
        } else if (item.fixCommand) {
          const box = document.createElement('div');
          box.className = 'cmd-box';
          box.innerHTML = `<span>${esc(item.fixCommand)}</span><button class="copy-pill" type="button">${tr.copyBtn}</button>`;
          box.querySelector('button').onclick = () => {
            navigator.clipboard?.writeText(item.fixCommand);
            showToast(tr.copiedToast);
          };
          card.appendChild(box);
        }
      }
      sheetBody.appendChild(card);
    }
    return;
  }

  if (activeTab === 'paths') {
    const cfg = (latestConfigData && latestConfigData.config) || { preferredPlatform: 'auto' };
    const eff = (latestConfigData && latestConfigData.effectiveEnv) || {};
    sheetBody.innerHTML = `
      <div class="muted" style="font-size:11.5px;">${tr.pathsDesc}</div>
      <div class="field">
        <label for="cfg-platform">${tr.fieldPlatform}</label>
        <select id="cfg-platform">
          <option value="auto" ${cfg.preferredPlatform === 'auto' ? 'selected' : ''}>${tr.optAuto}</option>
          <option value="ios" ${cfg.preferredPlatform === 'ios' ? 'selected' : ''}>${tr.optIos}</option>
          <option value="android" ${cfg.preferredPlatform === 'android' ? 'selected' : ''}>${tr.optAndroid}</option>
        </select>
      </div>
      <div class="field">
        <label for="cfg-sdk">${tr.fieldSdk}</label>
        <input id="cfg-sdk" type="text" placeholder="${esc(eff.ANDROID_HOME || '~/Library/Android/sdk')}" value="${esc(cfg.androidSdkRoot)}">
      </div>
      <div class="field">
        <label for="cfg-avd">${tr.fieldAvd}</label>
        <input id="cfg-avd" type="text" placeholder="${esc(eff.ANDROID_AVD_HOME || '~/.android/avd')}" value="${esc(cfg.androidAvdHome)}">
      </div>
      <div class="field">
        <label for="cfg-xcode">${tr.fieldXcode}</label>
        <input id="cfg-xcode" type="text" placeholder="${esc(eff.DEVELOPER_DIR || '/Applications/Xcode.app/Contents/Developer')}" value="${esc(cfg.xcodeDeveloperDir)}">
      </div>
      <button id="cfg-save" class="btn-primary" type="button">${tr.saveRescanBtn}</button>
    `;
    document.getElementById('cfg-save').onclick = async () => {
      const payload = {
        preferredPlatform: document.getElementById('cfg-platform').value,
        androidSdkRoot: document.getElementById('cfg-sdk').value.trim(),
        androidAvdHome: document.getElementById('cfg-avd').value.trim(),
        xcodeDeveloperDir: document.getElementById('cfg-xcode').value.trim(),
      };
      const res = await hubFetch('/api/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        showToast(t().savedRescanToast);
        userPickedPlatform = payload.preferredPlatform !== 'auto';
        closeSheet();
        await bootstrapAll();
      } else {
        showToast(t().saveFailToast);
      }
    };
  }
}

async function loadDoctor() {
  doctorError = null;
  try {
    const res = await hubFetch('/api/doctor');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    latestDoctor = data.report || null;
  } catch (err) {
    latestDoctor = null;
    doctorError = err && err.message ? err.message : 'Failed to load doctor report';
  }
}

async function loadConfig() {
  try {
    const res = await hubFetch('/api/config');
    if (res.ok) latestConfigData = await res.json();
  } catch {}
}

let receivedDeviceList = false;
async function loadDevices() {
  try {
    const res = await fetchWithTimeout('/api/devices', {}, 6000);
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data.devices)) {
      receivedDeviceList = true;
      // The Apple picker groups simulators, while requests use their actual driver.
      latestDevices = data.devices.map(d => d.platform === 'watchos'
        ? { ...d, runtime: 'watchos', platform: 'ios' } : d);
      if (typeof updateMonitorBadge === 'function') updateMonitorBadge();
    }
  } catch {
    // Keep existing device list on transient fetch errors
  }
}

function resolveDeviceForActivePlatform() {
  if (!receivedDeviceList) return;
  const booted = latestDevices.filter((d) => d.state === 'booted' && d.platform === activePlatform);
  if (booted.length === 0) activeDevice = '';
  else if (!activeDevice || !booted.some((d) => d.id === activeDevice)) activeDevice = booted[0].id;
}

/** After the picture of a device ended: when it was shut down elsewhere, say so instead of waiting for it. */
async function leaveIfGone(deviceId) {
  await loadDevices();
  const running = latestDevices.some((device) => device.id === deviceId && device.state === 'booted');
  if (running || activeDevice !== deviceId) return;
  activeDevice = '';
  renderDevicePicker();
  updateUrl();
  renderScreen();
}

function resolveAutoPlatform() {
  if (userPickedPlatform) return;
  const pref = latestStatus && latestStatus.localConfig && latestStatus.localConfig.preferredPlatform;
  if (pref === 'ios' || pref === 'android') { activePlatform = pref; return; }
  const bootedIos = latestDevices.some((d) => d.state === 'booted' && d.platform === 'ios');
  const bootedAndroid = latestDevices.some((d) => d.state === 'booted' && d.platform === 'android');
  if (bootedIos && !bootedAndroid) { activePlatform = 'ios'; return; }
  if (bootedAndroid && !bootedIos) { activePlatform = 'android'; return; }
  if (latestDoctor && latestDoctor.recommendedPlatform) { activePlatform = latestDoctor.recommendedPlatform; return; }
  // This one comes from the project file, which can hold any value.
  const projectDefault = latestStatus && latestStatus.defaultPlatform;
  if (projectDefault === 'ios' || projectDefault === 'android') activePlatform = projectDefault;
}

async function loadStatus() {
  try {
    // Each window has its own project settings.
    const windowId = params.get('window');
    const res = await fetchWithTimeout('/api/status' + (windowId ? `?window=${encodeURIComponent(windowId)}` : ''), {}, 4000);
    latestStatus = await res.json();
    updatePerfChip(latestStatus);
    if (latestStatus && latestStatus.diagnostics) {
      const d = latestStatus.diagnostics;
      console.info('[mobile-use] diag', {
        mode: d.stream && d.stream.mode,
        activeStreams: d.stream && d.stream.activeStreams,
        fps: d.stream && d.stream.fps,
        frames: d.stream && d.stream.framesTotal,
        dropped: d.stream && d.stream.droppedFrames,
        frameKB: d.stream ? Math.round((d.stream.lastFrameBytes || 0) / 1024) : 0,
        lastControl: d.ios && d.ios.lastControl,
        streamErr: (d.stream && d.stream.lastError) || (d.ios && d.ios.lastStreamError) || null,
        bridgeErr: d.ios && d.ios.lastBridgeError || null,
      });
    }
  } catch {}
}

async function ensureServeSimForDevice(deviceId) {
  if (!deviceId || devicePlatform() !== 'ios') return false;
  try {
    const res = await fetchWithTimeout('/api/serve-sim/ensure', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId }),
    }, 4000);
    if (!res.ok) return false;
    const data = await res.json();
    if (data && data.available && data.url) {
      latestStatus = latestStatus || {};
      latestStatus.upstreams = { ...(latestStatus.upstreams || {}), ios: true, iosUrl: data.url };
      console.info('[mobile-use] serve-sim active (60 FPS + WebSocket):', data.url);
      return true;
    }
  } catch {}
  return false;
}

langBtn.addEventListener('click', () => {
  const next = activeLang === 'zh' ? 'en' : 'zh';
  applyLanguage(next, true);
  showToast(t().langSwitchedToast);
});

themeBtn.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyShellTheme(next, true);
  showToast(next === 'light' ? t().themeSwitchedLight : t().themeSwitchedDark);
});

perfChip.addEventListener('click', () => openSheet('perf'));
btnDrawer.addEventListener('click', () => (sheet.classList.contains('open') ? closeSheet() : openSheet(activeTab)));
document.getElementById('sheet-close').addEventListener('click', closeSheet);
sheetBackdrop.addEventListener('click', closeSheet);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closePicker(); closeSheet(); } });

document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => openSheet(btn.dataset.tab));
});
