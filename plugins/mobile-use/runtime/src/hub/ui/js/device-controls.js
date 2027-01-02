function closePicker() {
  pickerPop.classList.remove('open');
  pickerTrigger.classList.remove('open');
  pickerTrigger.setAttribute('aria-expanded', 'false');
}

function togglePicker() {
  const next = !pickerPop.classList.contains('open');
  if (next) toggleMore(false);
  pickerPop.classList.toggle('open', next);
  pickerTrigger.classList.toggle('open', next);
  pickerTrigger.setAttribute('aria-expanded', String(next));
}

function renderDevicePicker() {
  const tr = t();
  const platDevices = latestDevices.filter((d) => d.platform === activePlatform);
  const booted = platDevices.filter((d) => d.state === 'booted');
  const available = platDevices
    .filter((d) => d.state !== 'booted')
    .sort((a, b) => Number(b.name.includes('iPhone')) - Number(a.name.includes('iPhone')));
  const runningBoot = latestJobs.find((j) => (j.platform === activePlatform || (activePlatform === 'ios' && j.platform === 'watchos')) && j.action === 'boot_device' && j.status === 'running');
  const activeObj = booted.find((d) => d.id === activeDevice);
  const hasVm = Boolean((latestDoctor && latestDoctor.ready && latestDoctor.ready[activePlatform]) || platDevices.length > 0);

  if (locked) {
    statusDot.className = 'status-dot offline';
    pickerLabel.textContent = lockedText().title;
    pickerOs.textContent = '';
    pickerMenu.replaceChildren();
    return;
  }
  pickerOs.textContent = activeObj && !isConnecting && !runningBoot ? activeObj.osVersion : '';
  if (isConnecting || runningBoot) {
    statusDot.className = 'status-dot booting';
    pickerLabel.textContent = runningBoot ? tr.bootingSim : tr.connecting;
  } else if (activeObj) {
    statusDot.className = 'status-dot';
    pickerLabel.textContent = activeObj.name;
  } else if (available.length > 0 || hasVm) {
    statusDot.className = 'status-dot offline';
    pickerLabel.textContent = tr.disconnectedSim;
  } else {
    statusDot.className = 'status-dot offline';
    pickerLabel.textContent = tr.notInstalledPlat(activePlatform);
  }

  pickerMenu.replaceChildren();
  if (booted.length > 0) {
    const sec = document.createElement('div');
    sec.className = 'picker-section';
    sec.textContent = tr.sectionRunning;
    pickerMenu.appendChild(sec);
    for (const dev of booted) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = `picker-item${dev.id === activeDevice ? ' selected' : ''}`;
      const row = document.createElement('div');
      row.className = 'picker-running';
      item.title = dev.name + ' · ' + dev.id.slice(-6);
      item.innerHTML = `
        <span class="picker-item-left">
          <span class="status-dot"></span>
          <span class="picker-description">
            <span class="picker-item-name"></span>
            <span class="picker-item-meta"></span>
          </span>
        </span>
        ${dev.id === activeDevice ? CHECK_SVG : ''}
      `;
      item.querySelector('.picker-item-name').textContent = dev.name;
      item.querySelector('.picker-item-meta').textContent = dev.osVersion;
      item.onclick = () => {
        activeDevice = dev.id;
        closePicker();
        renderDevicePicker();
        updateUrl();
        renderScreen();
      };
      row.appendChild(item);
      if (dev.isSimulator) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'shutdown-one';
        button.textContent = sdText('关闭', 'Shut down');
        button.title = button.textContent + ' ' + item.title;
        button.setAttribute('aria-label', button.title);
        button.disabled = busy;
        button.onclick = () => shutdownDevices({ ...dev, platform: dev.runtime || dev.platform });
        row.appendChild(button);
      }
      pickerMenu.appendChild(row);
    }
  }

  if (available.length > 0) {
    const sec = document.createElement('div');
    sec.className = 'picker-section';
    sec.textContent = tr.sectionAvailable;
    pickerMenu.appendChild(sec);
    for (const dev of available.slice(0, 12)) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'picker-item';
      item.innerHTML = `
        <span class="picker-item-left">
          <span class="status-dot offline"></span>
          <span class="picker-item-name">${esc(dev.name)}</span>
        </span>
        <span class="picker-boot-pill">${tr.bootBtn}</span>
      `;
      item.onclick = () => triggerSetupAction('boot_device', dev.runtime || activePlatform, dev.id);
      pickerMenu.appendChild(item);
    }
  }

  if (booted.length === 0 && available.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'picker-empty';
    empty.innerHTML = `
      <div>${tr.noDeviceFound(activePlatform)}</div>
      <button class="copy-pill" type="button" style="margin-top:8px;">${tr.openEnvPaths}</button>
    `;
    empty.querySelector('button').onclick = () => openSheet('paths');
    pickerMenu.appendChild(empty);
  }
}

function renderConnectingView(titleText, subText) {
  const wrap = document.createElement('div');
  wrap.className = 'state-view';
  wrap.innerHTML = `
    <div class="state-center">
      <div class="spinner"></div>
      <div class="state-title">${esc(titleText)}</div>
      <div class="state-sub">${esc(subText)}</div>
    </div>
  `;
  return wrap;
}

function renderDisconnectedOrInstallView() {
  const tr = t();
  if (locked) {
    const { title, sub } = lockedText();
    const wrap = document.createElement('div');
    wrap.className = 'state-view';
    wrap.innerHTML = `
      <div class="state-center">
        <div class="state-icon">
          <svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
        </div>
        <div class="state-title">${title}</div>
        <div class="state-sub">${sub}</div>
      </div>
    `;
    return wrap;
  }
  const platName = tr.platSimName(activePlatform);
  const runningBoot = latestJobs.find((j) => (j.platform === activePlatform || (activePlatform === 'ios' && j.platform === 'watchos')) && j.action === 'boot_device' && j.status === 'running');
  if (runningBoot) {
    return renderConnectingView(tr.bootingTitle(platName), runningBoot.lastLine || tr.bootingSubDefault);
  }

  if (isConnecting) {
    return renderConnectingView(tr.connectingTitle(platName), tr.connectingSub);
  }

  // Unreachable or outdated backend fallback
  if (!latestDoctor && doctorError) {
    const isOldServer = doctorError.includes('404');
    const wrap = document.createElement('div');
    wrap.className = 'state-view';
    wrap.innerHTML = `
      <div class="state-center">
        <div class="state-icon">
          <svg viewBox="0 0 24 24"><rect x="5" y="2" width="14" height="20" rx="3"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>
        </div>
        <div class="state-title">${isOldServer ? tr.oldServerTitle : tr.unreachableTitle}</div>
        <div class="state-sub">${isOldServer ? tr.oldServerSub : tr.unreachableSub}</div>
      </div>
      <div class="footer-actions">
        <button class="btn-primary" id="btn-retry-old" type="button">${tr.retryConnect}</button>
        <button class="btn-secondary" id="btn-restart-old" type="button">${tr.restartApp}</button>
      </div>
    `;
    wrap.querySelector('#btn-retry-old').onclick = () => bootstrapAll();
    wrap.querySelector('#btn-restart-old').onclick = () => restartMobileUse();
    return wrap;
  }

  const platDevices = latestDevices.filter((d) => d.platform === activePlatform);
  const hasVm = Boolean(
    (latestDoctor && latestDoctor.ready && latestDoctor.ready[activePlatform]) || platDevices.length > 0,
  );

  // State 2: Has simulator/AVD installed, but not connected / not booted
  if (hasVm) {
    const firstSim = platDevices.find((d) => d.name.includes('iPhone')) || platDevices[0];
    const wrap = document.createElement('div');
    wrap.className = 'state-view';
    wrap.innerHTML = `
      <div class="state-center">
        <div class="state-icon">
          <svg viewBox="0 0 24 24"><rect x="5" y="2" width="14" height="20" rx="3"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>
        </div>
        <div class="state-title">${tr.disconnectTitle(platName)}</div>
        <div class="state-sub">${platDevices.length > 0 ? tr.disconnectCountSub(platDevices.length) : tr.disconnectReadySub}</div>
        ${firstSim ? `
          <div class="check-card" style="margin-top:4px;">
            <div class="check-row">
              <span class="check-left"><span class="badge ok">✓</span><span>${esc(firstSim.name)} · ${esc(firstSim.osVersion)}</span></span>
              <span class="muted" style="font-size:11px;white-space:nowrap;">${tr.readyTag}</span>
            </div>
          </div>
        ` : ''}
      </div>
      <div class="footer-actions">
        <button class="btn-primary" id="btn-retry-connect" type="button">${tr.retryConnect}</button>
        <button class="btn-secondary" id="btn-restart-vm" type="button">${tr.restartApp}</button>
      </div>
    `;
    wrap.querySelector('#btn-retry-connect').onclick = async () => {
      await loadDevices();
      resolveDeviceForActivePlatform();
      if (activeDevice) {
        renderDevicePicker();
        updateUrl();
        renderScreen();
        return;
      }
      const freshPlat = latestDevices.filter((d) => d.platform === activePlatform);
      const target = freshPlat.find((d) => d.name.includes('iPhone')) || freshPlat[0];
      triggerSetupAction('boot_device', target?.runtime || activePlatform, target && target.id);
    };
    wrap.querySelector('#btn-restart-vm').onclick = () => restartMobileUse();
    return wrap;
  }

  // State 3: No simulator / missing VM toolchain — unified One-Click Setup with step progress & exception fallback
  const checks = (latestDoctor && latestDoctor.checks || []).filter((c) => c.platform === activePlatform && c.required);
  const platJob = latestJobs.find((j) => j.platform === activePlatform && j.action !== 'boot_device');
  const runningJob = platJob && platJob.status === 'running' ? platJob : null;
  const errorJob = platJob && platJob.status === 'error' ? platJob : null;
  const wrap = document.createElement('div');
  wrap.className = 'state-view';

  const head = document.createElement('div');
  head.style.cssText = 'text-align:center;display:flex;flex-direction:column;align-items:center;gap:6px;margin-bottom:2px;';
  head.innerHTML = `
    <div class="state-title">${errorJob ? tr.setupErrTitle : tr.setupMissTitle(platName)}</div>
    <div class="state-sub">${errorJob ? tr.setupErrSub : tr.setupMissSub}</div>
  `;
  wrap.appendChild(head);

  if (platJob && Array.isArray(platJob.steps) && platJob.steps.length > 0) {
    const stepsCard = document.createElement('div');
    stepsCard.className = 'check-card';
    for (const st of platJob.steps) {
      const badgeClass = st.status === 'done' ? 'ok' : st.status === 'error' ? 'err' : st.status === 'running' ? 'spin' : 'miss';
      const badgeText = st.status === 'done' ? '✓' : st.status === 'error' ? '!' : '';
      const statusLabel = st.status === 'done' ? tr.stepDone : st.status === 'error' ? tr.stepError : st.status === 'running' ? tr.stepRunning : tr.stepPending;
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;flex-direction:column;gap:3px;padding:3px 0;';
      row.innerHTML = `
        <div class="check-row">
          <span class="check-left"><span class="badge ${badgeClass}">${badgeText}</span><span>${esc(st.label)}</span></span>
          <span class="muted" style="font-size:10.5px;white-space:nowrap;${st.status === 'error' ? 'color:var(--fail);' : ''}">${statusLabel}</span>
        </div>
        ${st.detail ? `<div class="job-log" style="padding-left:24px;${st.status === 'error' ? 'color:var(--fail);' : ''}">${esc(st.detail)}</div>` : ''}
      `;
      stepsCard.appendChild(row);
    }
    if (runningJob) {
      const bar = document.createElement('div');
      bar.className = 'progress-bar';
      bar.style.marginTop = '4px';
      bar.innerHTML = '<div class="progress-fill"></div>';
      stepsCard.appendChild(bar);
    }
    wrap.appendChild(stepsCard);
  } else {
    for (const item of checks) {
      const card = document.createElement('div');
      card.className = 'check-card';
      card.innerHTML = `
        <div class="check-row">
          <span class="check-left"><span class="badge ${item.available ? 'ok' : 'miss'}">${item.available ? '✓' : ''}</span><span>${esc(checkLabel(item.name))}</span></span>
          <span class="muted" style="font-size:11px;white-space:nowrap;">${item.available ? tr.readyTag : tr.notInstalledTag}</span>
        </div>
        ${item.available && item.version ? `<div class="muted" style="font-size:11px;">${esc(item.version)}</div>` : ''}
      `;
      wrap.appendChild(card);
    }

    if (runningJob) {
      const prog = document.createElement('div');
      prog.className = 'check-card';
      prog.innerHTML = `
        <div style="font-weight:600;font-size:11.5px;">${esc(runningJob.label)}</div>
        <div class="progress-bar"><div class="progress-fill"></div></div>
        <div class="job-log">${esc(runningJob.lastLine)}</div>
      `;
      wrap.appendChild(prog);
    } else if (errorJob) {
      const errCard = document.createElement('div');
      errCard.className = 'check-card';
      errCard.innerHTML = `<div style="color:var(--fail);font-size:11.5px;line-height:1.45;">${esc(errorJob.error || tr.setupErrFallback)}</div>`;
      wrap.appendChild(errCard);
    }
  }

  const footer = document.createElement('div');
  footer.className = 'footer-actions';

  const setupAction = activePlatform === 'ios' ? 'setup_ios_all' : 'setup_android_all';
  const installBtn = document.createElement('button');
  installBtn.className = 'btn-primary';
  installBtn.type = 'button';
  installBtn.disabled = Boolean(runningJob);
  installBtn.textContent = runningJob
    ? tr.setupRunningBtn
    : errorJob
      ? tr.setupRetryBtn
      : tr.setupOneClickBtn;
  installBtn.onclick = () => triggerSetupAction(setupAction, activePlatform);

  const restartBtn = document.createElement('button');
  restartBtn.className = 'btn-secondary';
  restartBtn.type = 'button';
  restartBtn.textContent = tr.restartApp;
  restartBtn.onclick = () => restartMobileUse();

  const pathsLink = document.createElement('button');
  pathsLink.className = 'link-btn';
  pathsLink.type = 'button';
  pathsLink.textContent = tr.pathsLink;
  pathsLink.onclick = () => openSheet('paths');

  footer.append(installBtn, restartBtn, pathsLink);
  wrap.appendChild(footer);
  return wrap;
}

function renderSetupBanner() {
  if (!setupBanner) return;
  if (!activeDevice || activePlatform !== 'ios' || !latestDoctor) {
    setupBanner.className = 'setup-banner';
    setupBanner.innerHTML = '';
    return;
  }
  const hasTouch = (latestDoctor.checks || []).some(
    (c) => (c.name === 'idb' || c.name === 'serve-sim') && c.available,
  );
  if (hasTouch) {
    setupBanner.className = 'setup-banner';
    setupBanner.innerHTML = '';
    return;
  }
  const tr = t();
  const idbJob = latestJobs.find((j) => j.platform === 'ios' && (j.action === 'install_ios_idb' || j.action === 'setup_ios_all'));
  const isRunning = Boolean(idbJob && idbJob.status === 'running');
  const isError = Boolean(idbJob && idbJob.status === 'error');
  setupBanner.className = `setup-banner visible${isError ? ' error' : ''}`;
  setupBanner.innerHTML = `
    <span class="setup-banner-msg" style="${isError ? 'cursor:pointer;text-decoration:underline;text-underline-offset:2px;' : ''}" title="${isError && idbJob ? esc(idbJob.error) : ''}">${isRunning ? tr.bannerIdbRunning : isError ? tr.bannerIdbErr : tr.bannerIdbMiss}</span>
    <button class="setup-banner-btn" type="button" ${isRunning ? 'disabled' : ''}>${isRunning ? tr.bannerBtnRunning : isError ? tr.bannerBtnRetry : tr.bannerBtnSetup}</button>
  `;
  const msgEl = setupBanner.querySelector('.setup-banner-msg');
  if (msgEl && isError) {
    msgEl.onclick = () => openSheet('setup');
  }
  const btn = setupBanner.querySelector('button');
  if (btn) {
    btn.onclick = () => triggerSetupAction('install_ios_idb', 'ios');
  }
}

function switchPlatform(nextPlatform) {
  if (activePlatform === nextPlatform) return;
  userPickedPlatform = true;
  activePlatform = nextPlatform;
  activeDevice = '';
  resolveDeviceForActivePlatform();
  syncPlatformButtons();
  renderDevicePicker();
  updateUrl();
  renderScreen();
  if (sheet.classList.contains('open')) renderSheet();
}

async function sendKey(payload, label) {
  if (!activeDevice) return showToast(t().noDeviceToast);
  const res = await hubFetch('/api/key', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ platform: devicePlatform(), deviceId: activeDevice, ...payload }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    showToast(err.error || t().keyFailedToast(label));
  } else {
    if (triggerScreenTick) setTimeout(triggerScreenTick, activePlatform === 'android' ? 0 : 90);
  }
}

platIosBtn.addEventListener('click', () => switchPlatform('ios'));
platAndroidBtn.addEventListener('click', () => switchPlatform('android'));
pickerTrigger.addEventListener('click', (e) => { e.stopPropagation(); togglePicker(); });
document.addEventListener('click', (e) => {
  if (!pickerPop.contains(e.target) && !pickerTrigger.contains(e.target)) closePicker();
});

document.getElementById('btn-home').addEventListener('click', () => sendKey({ key: 'home' }, t().dockHome));
document.getElementById('btn-back').addEventListener('click', () => sendKey({ key: 'back' }, t().dockBack));
appearanceBtn.addEventListener('click', async () => {
  deviceAppearance = deviceAppearance === 'light' ? 'dark' : 'light';
  updateAppearanceButton();
  await sendKey({ appearance: deviceAppearance }, t().deviceAppearanceToast(deviceAppearance));
  // Live video shows the change by itself.
  if (!nativeVideo) setTimeout(() => renderScreen(), 350);
});
duoFoldBtn?.addEventListener('click', () => void toggleDuoFold());
document.getElementById('btn-shot').addEventListener('click', async () => {
  if (!activeDevice) return showToast(t().noDeviceToast);
  const a = document.createElement('a');
  a.href = await signedUrl(`/api/snapshot?platform=${encodeURIComponent(devicePlatform())}&device=${encodeURIComponent(activeDevice)}`);
  a.download = `mobile-use-${activePlatform}-${Date.now()}.png`;
  a.click();
  showToast(t().savedShotToast);
});
if (watchCrownBtn) {
  watchCrownBtn.addEventListener('click', () => sendKey({ key: 'home' }, t().dockHome));
}
// Hidden tabs must release long-lived HTTP connections so another preview can load.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    endPreviewTouch();
    cleanupWebRtc('switch', false);
    disconnectSkyDiveEvents();
    stopNativeVideo();
    clearTimeout(snapshotTimer);
    clearInterval(streamWatchdog);
    snapshotTimer = streamWatchdog = triggerScreenTick = null;
    const image = phoneScreen.querySelector('img');
    if (image) {
      image.onload = image.onerror = null;
      image.removeAttribute('src');
    }
    phoneScreen.replaceChildren();
    return;
  }
  if (activeMode !== 'mobile-use') {
    connectSkyDiveEvents();
    loadSkyDiveStatus();
  }
  if (!isConnecting) renderScreen();
});
document.getElementById('btn-refresh').addEventListener('click', () => {
  toggleMore(false);
  stopNativeVideo();
  bootstrapAll();
  showToast(t().refreshingToast);
});
document.getElementById('btn-restart').addEventListener('click', () => restartMobileUse());

function lifecycleText(state, now = Date.now()) {
  const reasons = {
    held: sdText('已保留', 'Kept on'), preview: sdText('预览中', 'Previewing'),
    recording: sdText('录屏中', 'Recording'), test: sdText('测试中', 'Testing'),
    setup: sdText('正在设置', 'Setting up'), agent: sdText('任务进行中', 'In use'),
    unknown: sdText('无法核实状态', 'Status unknown'), stopping: sdText('正在关机', 'Stopping'),
    failed: sdText('关机未确认', 'Shutdown unconfirmed'),
  };
  const duration = ms => {
    const minutes = Math.max(0, Math.floor(ms / 60000));
    if (minutes < 1) return sdText('不足 1 分钟', '<1 min');
    const hours = Math.floor(minutes / 60);
    return (hours ? hours + sdText(' 小时 ', 'h ') : '') + minutes % 60 + sdText(' 分钟', ' min');
  };
  const clock = time => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const source = state.source;
  const owner = source ? [source.agent, source.project, source.task, source.windowId && '#' + source.windowId].filter(Boolean).join(' · ')
    : sdText('外部或来源未确认', 'External or unverified');
  const timing = [
    sdText('已运行 ', 'Uptime ') + (state.startedAt ? duration(now - state.startedAt) : '—'),
    sdText('最近活动 ', 'Last active ') + (state.lastActiveAt ? clock(state.lastActiveAt) : '—'),
  ].join(' · ');
  const plan = !state.managed || !state.idleMs ? sdText('不自动关机', 'No auto shutdown')
    : state.shutdownAt ? (state.shutdownAt > now
      ? sdText('预计关机 ', 'Shutdown around ') + clock(state.shutdownAt)
      : sdText('等待空闲复查', 'Rechecking idle state'))
    : sdText('暂停计时', 'Timer paused');
  return { owner, timing, plan: [reasons[state.reason], plan].filter(Boolean).join(' · ') };
}

async function retainSimulator(device, button) {
  button.disabled = true;
  try {
    const response = await fetchWithTimeout('/api/simulators/retain', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mobile-Use': 'retain' },
      body: JSON.stringify({ platform: device.platform, id: device.id, held: !device.lifecycle.held }),
    });
    if (!response.ok) throw new Error('Device changed');
    message.textContent = '';
  } catch {
    message.textContent = sdText('未能更改保留状态，请刷新后重试。', 'Could not update this device. Refresh and try again.');
  } finally {
    button.disabled = false;
    await sample();
  }
}

async function sample() {
  if (sampling || busy || !monitor.open) return;
  sampling = true;
  try {
    const response = await fetchWithTimeout('/api/simulators', {}, 12000);
    const { devices, unavailable } = await response.json();
    const { own, other } = await windowDevices();
    if (busy || !monitor.open) return;
    targets = devices.filter(d => {
      const state = d.lifecycle;
      const allowed = state?.managed && !state.held && (!state.reason || state.reason === 'preview');
      return allowed && own.has(resourceKey(d)) && !other.has(resourceKey(d));
    });
    const expanded = new Set([...report.querySelectorAll('details[open]')].map(el => el.dataset.key));
    report.replaceChildren();
    const add = (parent, tag, text) => {
      const el = document.createElement(tag);
      el.textContent = text;
      parent.append(el);
      return el;
    };
    const metrics = u => u ? u.cpu.toFixed(1) + '% · ' + (u.rssKiB / 1048576).toFixed(2) + ' GiB · ' + u.processes.length : '—';
    const known = devices.filter(d => d.usage);
    const totals = known.reduce((sum, d) => ({
      cpu: sum.cpu + d.usage.cpu, rssKiB: sum.rssKiB + d.usage.rssKiB,
      processes: { length: sum.processes.length + d.usage.processes.length }
    }), { cpu: 0, rssKiB: 0, processes: { length: 0 } });
    add(report, 'h3', sdText('本机运行中 ', 'Running locally · ') + devices.length + sdText(' 台 · 当前窗口 ', ' · This window · ') + devices.filter(d => own.has(resourceKey(d))).length);
    add(report, 'p', sdText('CPU · 内存 RSS · 进程数', 'CPU · Memory RSS · Processes') + '   /   ' + metrics(known.length ? totals : null));
    if (unavailable.length) add(report, 'p', sdText('未能枚举 ', 'Unavailable · ') + unavailable.join(', '));
    if (known.length < devices.length) add(report, 'p', sdText('合计仅含成功采样的设备。', 'Totals include sampled devices only.'));
    for (const d of devices.sort((a,b) => (b.usage?.rssKiB || 0) - (a.usage?.rssKiB || 0))) {
      const key = resourceKey(d);
      const row = add(report, 'div', '');
      row.className = 'resource-row';
      const item = add(row, 'details', '');
      const button = add(row, 'button', sdText('关闭', 'Shut down'));
      button.type = 'button';
      button.className = 'shutdown-one';
      button.setAttribute('aria-label', button.textContent + ' ' + d.name + ' · ' + d.id.slice(-6));
      button.onclick = () => shutdownDevices(d);
      item.dataset.key = key;
      item.open = expanded.has(key);
      const label = own.has(key) ? other.has(key) ? sdText('共享', 'Shared') : sdText('本窗口', 'This window') : other.has(key) ? sdText('其他窗口', 'Other window') : '';
      const suffix = d.platform === 'android' ? d.id.replace(/^emulator-/, '') : d.id.slice(-6);
      const summary = add(item, 'summary', d.name + ' · ' + suffix + ' ' + label);
      add(summary, 'strong', metrics(d.usage));
      if (d.lifecycle) {
        const { owner, timing, plan } = lifecycleText(d.lifecycle);
        add(summary, 'span', owner).className = 'resource-origin';
        add(summary, 'span', timing).className = 'resource-time';
        add(summary, 'span', plan).className = 'resource-plan';
        if (d.lifecycle.managed && d.lifecycle.idleMs) {
          const keep = add(item, 'button', d.lifecycle.held ? sdText('恢复自动关机', 'Resume auto shutdown') : sdText('保留开机', 'Keep running'));
          keep.type = 'button';
          keep.className = 'resource-keep';
          keep.onclick = () => retainSimulator(d, keep);
        }
      }
      if (d.usage) add(item, 'pre', 'PID     CPU       RSS       ' + sdText('进程', 'Process') + '\n' +
        d.usage.processes.map(p => String(p.pid).padEnd(8) + (p.cpu.toFixed(1) + '%').padEnd(10) +
          ((p.rssKiB / 1024).toFixed(1) + ' MiB').padEnd(12) + p.name).join('\n'));
      else add(item, 'p', sdText('进程数据不可用', 'Process data unavailable'));
    }
    add(report, 'small', sdText('展开设备可查看进程或保留开机。批量关闭跳过外部和已保留的设备。RSS 可能重复计算共享内存。',
      'Expand a device for processes and keep-on controls. Bulk shutdown skips external and kept devices. RSS may double-count shared memory.'));
    closeDevices.textContent = (navigator.locks ? sdText('关闭本窗口模拟器', 'Shut down window simulators') : sdText('关闭当前设备', 'Shut down this device')) + ' (' + targets.length + ')';
    closeDevices.disabled = !targets.length;
  } catch {
    closeDevices.disabled = true;
    report.textContent = locked ? lockedText().sub : sdText('采样失败，正在重试…', 'Sampling failed. Retrying…');
  } finally { sampling = false; }
}
function updateMonitorBadge() {
  if (!monitorBtn) return;
  const booted = latestDevices.filter(d => d.isSimulator && d.state === 'booted').length;
  setMenuLabel(monitorBtn, t().monitorLabel);
  monitorCount.textContent = booted ? String(booted) : '';
  monitorCount.classList.toggle('warn', booted >= 2 && booted < 4);
  monitorCount.classList.toggle('alert', booted >= 4);
  monitorBtn.title = booted >= 2
    ? sdText(`当前同时运行 ${booted} 台模拟器，点击查看 CPU/内存占用并关闭闲置设备`, `${booted} simulators currently booted — click to inspect CPU/RAM and shut down idle devices`)
    : sdText('模拟器资源 / Simulator resources', 'Simulator resources');
}
monitorBtn.onclick = () => {
  toggleMore(false);
  monitor.showModal();
  message.textContent = '';
  closeDevices.disabled = true;
  sample();
};

closeDevices.onclick = () => shutdownDevices();
async function shutdownDevices(single) {
  const selected = single ? [single] : targets;
  if (busy || !selected.length) return;
  busy = true;
  for (const button of pickerMenu.querySelectorAll('.shutdown-one')) button.disabled = true;
  if (!monitor.open) showToast(sdText('正在关闭 ', 'Shutting down ') + single.name);
  for (const button of report.querySelectorAll('.shutdown-one')) button.disabled = true;
  closeDevices.disabled = true;
  message.textContent = sdText('正在关闭并检查设备状态…', 'Shutting down and checking devices…');
  const unverified = [];
  const results = await Promise.allSettled(selected.map(async ({ platform, id, name }) => {
    const key = platform + ':' + id;
    const { own, other } = await windowDevices();
    const state = single?.lifecycle;
    // The compact picker has no process snapshot. Confirm there even for the selected device.
    const needsConfirmation = single && (!state?.managed || state.held || (state.reason && state.reason !== 'preview'));
    if (!own.has(key) || other.has(key) || needsConfirmation) {
      if (!single) throw new Error('Scope changed');
      const device = name + ' · ' + id.slice(-6);
      const warning = other.has(key)
        ? sdText('其他窗口正在使用这台模拟器。', 'Another window is using this simulator. ')
        : own.has(key) ? sdText('关机会中断设备上的任务。', 'Shutdown will interrupt work on this device. ')
          : sdText('这台模拟器不在当前窗口中。', 'This simulator is outside this window. ');
      if (!window.confirm(warning + sdText('确认关闭 ', 'Shut down ') + device + '?')) return false;
    }
    const response = await fetchWithTimeout('/api/simulators/shutdown', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mobile-Use': 'shutdown' },
      body: JSON.stringify({ platform, id, bulk: !single })
    }, 45000);
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error('Shutdown failed');
    if (!result.processesVerified) unverified.push(id.slice(-6));
    stopped(key);
    changes?.postMessage(key);
    return true;
  }));
  const failed = selected.filter((_, i) => results[i].status === 'rejected');
  if (failed.length) message.textContent = sdText('未确认关闭 ', 'Shutdown unconfirmed · ') + failed.map(d => d.name).join(', ');
  else if (single && !results[0].value) message.textContent = sdText('已取消关闭', 'Shutdown cancelled');
  else message.textContent = sdText('已关闭 ', 'Shut down · ') + (single ? single.name : results.length);
  if (unverified.length) message.textContent += sdText(' · 未能核对进程 ', ' · Processes unverified ') + unverified.join(', ');
  busy = false;
  for (const button of pickerMenu.querySelectorAll('.shutdown-one')) button.disabled = false;
  if (!monitor.open) showToast(message.textContent);
  await loadDevices();
  await sample();
}
