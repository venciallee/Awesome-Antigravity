function updateWebRtcStatusUi(state, detail) {
  if (transportMjpegBtn) transportMjpegBtn.classList.toggle('active', activeTransport === 'mjpeg');
  if (transportWebrtcBtn) transportWebrtcBtn.classList.toggle('active', activeTransport === 'webrtc');
  if (!webrtcStatusPill) return;
  if (activeTransport !== 'webrtc' && state === 'idle') {
    webrtcStatusPill.className = 'webrtc-status-pill';
    webrtcStatusPill.textContent = '';
    webrtcStatusPill.title = '';
    return;
  }
  const labelMap = {
    connecting: activeLang === 'en' ? 'WebRTC · Connecting' : 'WebRTC · 连接中',
    live: activeLang === 'en' ? 'WebRTC · Live' : 'WebRTC · 实时',
    fallback: activeLang === 'en' ? 'MJPEG · Fallback' : 'MJPEG · 自动回退',
    idle: 'MJPEG',
  };
  const cls = state === 'live' ? 'live' : state === 'connecting' ? 'connecting' : state === 'fallback' ? 'fallback' : '';
  webrtcStatusPill.className = `webrtc-status-pill visible ${cls}`.trim();
  webrtcStatusPill.textContent = labelMap[state] || state;
  webrtcStatusPill.title = detail || '';
}

function notifyWebRtcClose(sessionId, isUnloading) {
  if (!sessionId) return;
  hubFetch('/api/webrtc/close', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId }),
    // Lets the request finish after the page is gone. sendBeacon cannot send the page's key.
    keepalive: Boolean(isUnloading),
  }).catch(() => {});
}

function cleanupWebRtc(reason, isUnloading) {
  webrtcConnectToken += 1;
  if (webrtcNegotiationTimer) {
    clearTimeout(webrtcNegotiationTimer);
    webrtcNegotiationTimer = null;
  }
  if (webrtcNegotiationAbort) {
    try { webrtcNegotiationAbort.abort(); } catch {}
    webrtcNegotiationAbort = null;
  }
  if (webrtcFirstFrameTimer) {
    clearTimeout(webrtcFirstFrameTimer);
    webrtcFirstFrameTimer = null;
  }
  const sid = webrtcSessionId;
  webrtcSessionId = null;
  const pc = webrtcPeer;
  webrtcPeer = null;
  if (pc) {
    try { pc.ontrack = null; pc.onconnectionstatechange = null; pc.oniceconnectionstatechange = null; } catch {}
    try { pc.close(); } catch {}
  }
  const prevVideo = phoneScreen ? phoneScreen.querySelector('video') : null;
  if (prevVideo) {
    try { prevVideo.srcObject = null; } catch {}
  }
  if (sid) notifyWebRtcClose(sid, isUnloading);
  if (reason === 'switch' || reason === 'mjpeg' || reason === 'restart' || reason === 'disconnect') {
    updateWebRtcStatusUi('idle', '');
  }
}

function setPreviewTransport(mode) {
  const next = mode === 'webrtc' ? 'webrtc' : 'mjpeg';
  if (next === activeTransport) return;
  activeTransport = next;
  try { localStorage.setItem('mobile-use-transport', next); } catch {}
  updateWebRtcStatusUi(next === 'webrtc' ? 'connecting' : 'idle', '');
  renderScreen();
}
if (transportMjpegBtn) transportMjpegBtn.addEventListener('click', () => setPreviewTransport('mjpeg'));
if (transportWebrtcBtn) transportWebrtcBtn.addEventListener('click', () => setPreviewTransport('webrtc'));
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('beforeunload', () => cleanupWebRtc('unload', true));
}

let lastAdaptedFrameKey = '';

function getActiveDeviceName() {
  const found = (latestDevices || []).find((d) => d.id === activeDevice && d.platform === activePlatform);
  return found ? found.name : '';
}

let duoPosture = 'folded';

function triggerDuoTransition(nextPosture) {
  phoneFrame.classList.remove('duo-anim-unfold', 'duo-anim-fold');
  void phoneFrame.offsetWidth;
  phoneFrame.classList.add(nextPosture === 'unfolded' ? 'duo-anim-unfold' : 'duo-anim-fold');
}

function inferDevicePreset(name, platform) {
  const n = String(name || '');
  if (/\bapple\s*watch\b|\bwatch\b/i.test(n)) {
    if (/ultra/i.test(n)) return { formFactor: 'watch-ultra', aspectRatio: '410 / 502' };
    return { formFactor: 'watch', aspectRatio: '416 / 496' };
  }
  if (/\bipad\b|tablet/i.test(n)) {
    if (/mini/i.test(n)) return { formFactor: 'tablet', aspectRatio: '1488 / 2266' };
    if (/11-inch|11\b|air/i.test(n)) return { formFactor: 'tablet', aspectRatio: '1668 / 2420' };
    return { formFactor: 'tablet', aspectRatio: '3 / 4' };
  }
  if (/\bduo\b/i.test(n)) {
    return {
      formFactor: 'duo',
      aspectRatio: duoPosture === 'unfolded' ? '136 / 100' : '73 / 100',
    };
  }
  if (/fold/i.test(n)) {
    return { formFactor: 'foldable', aspectRatio: '84 / 100' };
  }
  return {
    formFactor: 'phone',
    aspectRatio: platform === 'android' ? '9 / 20' : '9 / 19.5',
  };
}

let lastStateViewKey = '';

function adaptFrameToDevice(naturalW, naturalH) {
  const name = getActiveDeviceName();
  const preset = inferDevicePreset(name, activePlatform);
  let formFactor = preset.formFactor;
  let aspectRatio = preset.aspectRatio;
  let orientation = formFactor === 'duo' && duoPosture === 'unfolded' ? 'landscape' : 'portrait';

  if (naturalW > 0 && naturalH > 0) {
    aspectRatio = `${naturalW} / ${naturalH}`;
    orientation = naturalW > naturalH ? 'landscape' : 'portrait';
    if (formFactor === 'duo') {
      const detectedPosture = naturalW >= naturalH ? 'unfolded' : 'folded';
      if (detectedPosture !== duoPosture) {
        duoPosture = detectedPosture;
        triggerDuoTransition(duoPosture);
      }
    } else {
      const shortRatio = Math.min(naturalW, naturalH) / Math.max(naturalW, naturalH);
      if (formFactor === 'phone' && shortRatio >= 0.62) {
        formFactor = 'tablet';
      }
    }
  }

  if (duoFoldBtn) {
    duoFoldBtn.style.display = formFactor === 'duo' && Boolean(activeDevice) ? 'inline-flex' : 'none';
    duoFoldBtn.classList.toggle('active', formFactor === 'duo' && duoPosture === 'unfolded');
    const lbl = document.getElementById('btn-duo-fold-label');
    if (lbl) {
      lbl.textContent = activeLang === 'en'
        ? (duoPosture === 'unfolded' ? 'Fold' : 'Unfold')
        : (duoPosture === 'unfolded' ? '折叠' : '展开');
    }
    duoFoldBtn.title = activeLang === 'en'
      ? (duoPosture === 'unfolded' ? 'Fold iPhone Duo in Simulator' : 'Unfold iPhone Duo in Simulator')
      : (duoPosture === 'unfolded' ? '在模拟器中折叠 iPhone Duo' : '在模拟器中展开 iPhone Duo');
  }

  const duoState = formFactor === 'duo' ? duoPosture : '';
  const key = `${formFactor}|${duoState}|${orientation}|${aspectRatio}`;
  if (key === lastAdaptedFrameKey) return;
  lastAdaptedFrameKey = key;
  phoneFrame.dataset.formFactor = formFactor;
  if (duoState) phoneFrame.dataset.duoState = duoState;
  else delete phoneFrame.dataset.duoState;
  phoneFrame.dataset.orientation = orientation;
  phoneScreen.style.aspectRatio = aspectRatio;
}

function renderScreen() {
  if (document.hidden) return;
  if (locked) activeDevice = '';
  renderSetupBanner();
  if (!activeDevice) {
    cleanupWebRtc('disconnect', false);
    const prevImg = phoneScreen.querySelector('img');
    if (prevImg) prevImg.src = '';
    if (snapshotTimer) { clearTimeout(snapshotTimer); snapshotTimer = null; }
    if (streamWatchdog) { clearInterval(streamWatchdog); streamWatchdog = null; }
    triggerScreenTick = null;
    adaptFrameToDevice(0, 0);
    phoneFrame.classList.remove('has-live');
    const platJobs = latestJobs.filter((j) => j.platform === activePlatform);
    const stateKey = JSON.stringify({
      p: activePlatform,
      l: activeLang,
      k: locked,
      c: isConnecting,
      e: doctorError || '',
      r: Boolean(latestDoctor && latestDoctor.ready && latestDoctor.ready[activePlatform]),
      d: latestDevices.filter((x) => x.platform === activePlatform).length,
      j: platJobs.map((x) => [x.id, x.status, x.lastLine, x.error, x.steps]),
    });
    if (stateKey === lastStateViewKey && phoneScreen.querySelector('.state-view')) {
      return;
    }
    lastStateViewKey = stateKey;
    const prevScroll = phoneScreen.querySelector('.state-view')?.scrollTop || 0;
    const nextView = renderDisconnectedOrInstallView();
    phoneScreen.replaceChildren(nextView);
    if (prevScroll > 0) nextView.scrollTop = prevScroll;
    return;
  }

  lastStateViewKey = '';
  lastAdaptedFrameKey = '';
  adaptFrameToDevice(0, 0);
  cleanupWebRtc('switch', false);
  const prevImg = phoneScreen.querySelector('img');
  if (prevImg) prevImg.src = '';
  if (snapshotTimer) {
    clearTimeout(snapshotTimer);
    snapshotTimer = null;
  }
  if (streamWatchdog) {
    clearInterval(streamWatchdog);
    streamWatchdog = null;
  }
  triggerScreenTick = null;

  const upstreams = latestStatus && latestStatus.upstreams;
  if (upstreams && upstreams[devicePlatform()] && activeDevice) {
    phoneFrame.classList.add('has-live');
    const frame = document.createElement('iframe');
    frame.src = activePlatform === 'ios' && upstreams.iosUrl
      ? upstreams.iosUrl
      : `/${activePlatform}/?device=${encodeURIComponent(activeDevice)}`;
    frame.allow = 'clipboard-read; clipboard-write';
    frame.title = `${activePlatform} live stream`;
    phoneScreen.replaceChildren(frame);
    return;
  }

  // State 4: Connected Live Preview
  phoneFrame.classList.add('has-live');
  const androidEmulator = activePlatform === 'android' && /^emulator-\d+$/.test(activeDevice);
  const canStreamLive = activePlatform === 'ios' || androidEmulator;

  const bindPreviewInteractions = (mediaEl, getDims, afterAction) => {
    let dragStart = null;
    let liveTouchActive = false;
    let gesture = { ok: true, id: '' };
    let pendingMove = null;
    let lastMoveSentAt = 0;
    let touchChain = Promise.resolve();
    const sendLiveTouch = (phase, x, y) => {
      const dev = activeDevice;
      const platform = devicePlatform();
      const current = gesture;
      if (phase === 'move' && pendingMove && pendingMove.gesture === current) {
        pendingMove.x = x;
        pendingMove.y = y;
        return touchChain;
      }
      const event = { gesture: current, x, y };
      pendingMove = phase === 'move' ? event : null;
      touchChain = touchChain.then(async () => {
        if (pendingMove === event) pendingMove = null;
        if (!current.ok && phase === 'move') return;
        try {
          const r = await hubFetch('/api/touch', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ platform, deviceId: dev, gestureId: current.id, phase, x: event.x, y: event.y }),
          });
          if (!r.ok) {
            current.ok = false;
            if (phase === 'down') current.canFallback = r.status === 503;
          }
          if (androidEmulator && phase === 'move' && afterAction) afterAction(0);
        } catch {
          current.ok = false;
        }
      });
      return touchChain;
    };

    const getContentPoint = (clientX, clientY) => {
      const rect = mediaEl.getBoundingClientRect();
      let contentLeft = rect.left;
      let contentTop = rect.top;
      let contentW = rect.width;
      let contentH = rect.height;
      const dims = getDims();
      if (dims.width > 0 && dims.height > 0 && rect.width > 0 && rect.height > 0) {
        const mediaAspect = dims.width / dims.height;
        const boxAspect = rect.width / rect.height;
        if (boxAspect > mediaAspect) {
          contentW = rect.height * mediaAspect;
          contentLeft = rect.left + (rect.width - contentW) / 2;
        } else if (boxAspect < mediaAspect) {
          contentH = rect.width / mediaAspect;
          contentTop = rect.top + (rect.height - contentH) / 2;
        }
      }
      return {
        x: Math.max(0, Math.min(1, (clientX - contentLeft) / Math.max(1, contentW))),
        y: Math.max(0, Math.min(1, (clientY - contentTop) / Math.max(1, contentH))),
        rippleLeftPct: ((clientX - rect.left) / Math.max(1, rect.width)) * 100,
        rippleTopPct: ((clientY - rect.top) / Math.max(1, rect.height)) * 100,
        contentW: Math.max(1, contentW),
        contentH: Math.max(1, contentH),
      };
    };

    mediaEl.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      if (typeof pauseSkyDiveOnTakeover === 'function') pauseSkyDiveOnTakeover();
      const pt = getContentPoint(ev.clientX, ev.clientY);
      const { x, y } = pt;
      dragStart = { clientX: ev.clientX, clientY: ev.clientY, x, y, ts: Date.now() };
      liveTouchActive = false;
      gesture = { ok: true, id: `${Date.now()}-${Math.random()}` };
      try { mediaEl.setPointerCapture(ev.pointerId); } catch {}
    });
    mediaEl.addEventListener('pointermove', (ev) => {
      if (!dragStart || !gesture.ok) return;
      const pt = getContentPoint(ev.clientX, ev.clientY);
      if (!liveTouchActive) {
        if (!androidEmulator && (activePlatform !== 'ios' || dragStart.y >= 0.94)) return;
        if (Math.hypot(ev.clientX - dragStart.clientX, ev.clientY - dragStart.clientY) < 6) return;
        liveTouchActive = true;
        lastMoveSentAt = Date.now();
        sendLiveTouch('down', dragStart.x, dragStart.y);
        sendLiveTouch('move', pt.x, pt.y);
        return;
      }
      const now = Date.now();
      if (now - lastMoveSentAt < 16) return;
      lastMoveSentAt = now;
      sendLiveTouch('move', pt.x, pt.y);
    });
    mediaEl.addEventListener('pointercancel', () => {
      if (dragStart && liveTouchActive) {
        sendLiveTouch('cancel', dragStart.x, dragStart.y);
      }
      dragStart = null;
      liveTouchActive = false;
    });
    mediaEl.addEventListener('pointerup', async (ev) => {
      if (!dragStart) return;
      const start = dragStart;
      const wasLiveTouch = liveTouchActive;
      dragStart = null;
      liveTouchActive = false;
      try { mediaEl.releasePointerCapture(ev.pointerId); } catch {}
      const pt = getContentPoint(ev.clientX, ev.clientY);
      const endX = pt.x;
      const endY = pt.y;
      const distPx = Math.hypot(ev.clientX - start.clientX, ev.clientY - start.clientY);

      const ripple = document.createElement('span');
      ripple.className = 'tap-ripple';
      ripple.style.left = `${pt.rippleLeftPct}%`;
      ripple.style.top = `${pt.rippleTopPct}%`;
      phoneScreen.appendChild(ripple);
      setTimeout(() => ripple.remove(), 450);

      if (wasLiveTouch) {
        const current = gesture;
        await sendLiveTouch('up', endX, endY);
        if (!current.ok && !current.canFallback) {
          showToast(t().swipeFailed);
          return;
        }
        if (current.ok) {
          if (afterAction) afterAction(androidEmulator ? 0 : 90);
          return;
        }
      }

      if (distPx >= 12) {
        const durationMs = Math.max(80, Math.min(240, Math.round((Date.now() - start.ts) * 0.5)));
        const res = await hubFetch('/api/swipe', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            platform: devicePlatform(),
            deviceId: activeDevice,
            from: { x: start.x, y: start.y },
            to: { x: endX, y: endY },
            durationMs,
          }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          showToast(err.error || t().swipeFailed);
        } else if (afterAction) {
          afterAction(androidEmulator ? 0 : 120);
        }
        return;
      }

      const res = await hubFetch('/api/tap', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ platform: devicePlatform(), deviceId: activeDevice, x: endX, y: endY }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || t().tapFailed);
      } else if (afterAction) {
        afterAction(androidEmulator ? 0 : 90);
      }
    });

    // Mac trackpad / mouse wheel two-finger scroll support (coalesced while a swipe is in flight)
    let wheelAccY = 0;
    let wheelAccX = 0;
    let wheelPt = { x: 0.5, y: 0.5, contentW: 1, contentH: 1 };
    let wheelTimer = null;
    let wheelInFlight = false;
    const flushWheel = () => {
      wheelTimer = null;
      if (wheelInFlight || !activeDevice) return;
      const dy = Math.max(-0.42, Math.min(0.42, -(wheelAccY / Math.max(1, wheelPt.contentH)) * 1.4));
      const dx = Math.max(-0.35, Math.min(0.35, -(wheelAccX / Math.max(1, wheelPt.contentW)) * 1.4));
      wheelAccY = 0;
      wheelAccX = 0;
      if (Math.hypot(dx, dy) < 0.02) return;
      wheelInFlight = true;
      hubFetch('/api/swipe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          platform: devicePlatform(),
          deviceId: activeDevice,
          from: { x: wheelPt.x, y: wheelPt.y },
          to: {
            x: Math.max(0.05, Math.min(0.95, wheelPt.x + dx)),
            y: Math.max(0.08, Math.min(0.92, wheelPt.y + dy)),
          },
          durationMs: 120,
        }),
      })
        .catch(() => {})
        .finally(() => {
          wheelInFlight = false;
          if ((wheelAccX || wheelAccY) && !wheelTimer) {
            wheelTimer = setTimeout(flushWheel, 16);
          }
        });
    };
    mediaEl.addEventListener('wheel', (ev) => {
      if (!activeDevice) return;
      ev.preventDefault();
      const pt = getContentPoint(ev.clientX, ev.clientY);
      wheelPt = {
        x: Math.max(0.1, Math.min(0.9, pt.x)),
        y: Math.max(0.15, Math.min(0.85, pt.y)),
        contentW: pt.contentW,
        contentH: pt.contentH,
      };
      wheelAccY += ev.deltaY;
      wheelAccX += ev.deltaX;
      if (!wheelInFlight && !wheelTimer) {
        wheelTimer = setTimeout(flushWheel, 45);
      }
    }, { passive: false });
  };

  const mountMjpegOrSnapshot = (fallbackReason) => {
    const loader = document.createElement('div');
    loader.className = 'screen-loader';
    loader.innerHTML = `<div class="spinner"></div><span>${t().loadingStream}</span>`;

    const img = document.createElement('img');
    img.alt = 'Live device preview';
    img.addEventListener('load', () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        adaptFrameToDevice(img.naturalWidth, img.naturalHeight);
      }
      img.classList.add('loaded');
      loader.classList.add('hidden');
    });
    let tickSeq = 0;
    let inFlight = false;
    let refreshPending = false;
    let usingMjpeg = false;
    const scheduleNext = (delayMs) => {
      if (snapshotTimer) clearTimeout(snapshotTimer);
      snapshotTimer = setTimeout(() => { if (!document.hidden) tick(); else scheduleNext(600); }, delayMs);
    };
    const tick = async () => {
      if (!activeDevice || !img.isConnected || usingMjpeg) return;
      if (inFlight) { refreshPending = true; return; }
      inFlight = true;
      const mySeq = ++tickSeq;
      const fmt = activePlatform === 'ios' ? '&format=jpeg&preview=1' : '';
      const finish = (delayMs) => {
        if (mySeq !== tickSeq || !img.isConnected) return;
        inFlight = false;
        scheduleNext(refreshPending ? 0 : delayMs);
        refreshPending = false;
      };
      img.onload = () => {
        img.classList.add('loaded');
        loader.classList.add('hidden');
        finish(activePlatform === 'ios' || androidEmulator ? 80 : 260);
      };
      img.onerror = () => finish(800);
      const url = await signedUrl(`/api/snapshot?platform=${encodeURIComponent(devicePlatform())}&device=${encodeURIComponent(activeDevice)}${fmt}`);
      if (img.isConnected) img.src = url;
    };
    bindPreviewInteractions(img, () => ({ width: img.naturalWidth, height: img.naturalHeight }), (delayMs) => {
      if (!usingMjpeg) setTimeout(tick, delayMs);
    });
    phoneScreen.replaceChildren(img, loader);
    triggerScreenTick = () => {
      if (usingMjpeg) return;
      if (snapshotTimer) clearTimeout(snapshotTimer);
      tick();
    };
    if (fallbackReason) {
      updateWebRtcStatusUi('fallback', fallbackReason);
    } else {
      updateWebRtcStatusUi('idle', '');
    }
    if (canStreamLive) {
      usingMjpeg = true;
    let fallbackDone = false;
    let mjpegReconnects = 0;
    let lastHealthyAt = Date.now();
    let lastSeenFrameAt = (latestStatus && latestStatus.diagnostics && latestStatus.diagnostics.stream && latestStatus.diagnostics.stream.lastFrameAt) || '';

    const fallbackToSnapshots = (reason) => {
      if (fallbackDone || !img.isConnected) return;
      fallbackDone = true;
      usingMjpeg = false;
      if (streamWatchdog) {
        clearInterval(streamWatchdog);
        streamWatchdog = null;
      }
      console.warn('[mobile-use] MJPEG stream fallback -> snapshot polling:', reason);
      tick();
    };

    let statusAtConnect;
    const connectMjpeg = async () => {
      if (!activeDevice || !usingMjpeg || img.isConnected === false) return;
      lastHealthyAt = Date.now();
      statusAtConnect = latestStatus;
      const url = await signedUrl(`/api/stream?platform=${devicePlatform()}&device=${encodeURIComponent(activeDevice)}`);
      if (usingMjpeg && img.isConnected !== false) img.src = url;
    };

    const streamTimeout = setTimeout(() => {
      if (!img.classList.contains('loaded')) fallbackToSnapshots('timeout 4200ms waiting for first frame');
    }, 4200);

    img.onload = () => {
      clearTimeout(streamTimeout);
      lastHealthyAt = Date.now();
      mjpegReconnects = 0;
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        adaptFrameToDevice(img.naturalWidth, img.naturalHeight);
      }
      if (!img.classList.contains('loaded')) {
        console.info('[mobile-use] MJPEG live stream connected');
      }
      img.classList.add('loaded');
      loader.classList.add('hidden');
    };
    img.onerror = () => {
      clearTimeout(streamTimeout);
      if (androidEmulator && !img.classList.contains('loaded')) return fallbackToSnapshots('encoder unavailable');
      if (mjpegReconnects < 2 && usingMjpeg && activeDevice) {
        mjpegReconnects += 1;
        setTimeout(connectMjpeg, 450);
      } else {
        fallbackToSnapshots('img onerror');
      }
    };

    // Watchdog: detect silent EOF / killed encoder / long-idle stall and auto-reconnect
    streamWatchdog = setInterval(() => {
      if (!usingMjpeg || !activeDevice || document.hidden) return;
      const diag = latestStatus && latestStatus.diagnostics && latestStatus.diagnostics.stream;
      if (diag && diag.lastFrameAt && diag.lastFrameAt !== lastSeenFrameAt) {
        lastSeenFrameAt = diag.lastFrameAt;
        lastHealthyAt = Date.now();
        return;
      }
      const serverDropped = Boolean(diag && latestStatus !== statusAtConnect && diag.activeStreams === 0 && img.classList.contains('loaded'));
      const stalledMs = Date.now() - lastHealthyAt;
      if (serverDropped || (!androidEmulator && stalledMs >= 7500)) {
        if (mjpegReconnects < 2) {
          mjpegReconnects += 1;
          console.warn('[mobile-use] MJPEG watchdog reconnecting (' + (serverDropped ? 'server closed' : `stalled ${stalledMs}ms`) + ')');
          connectMjpeg();
        } else {
          fallbackToSnapshots(serverDropped ? 'stream closed by server' : `stalled ${stalledMs}ms`);
        }
      }
    }, 2000);

      connectMjpeg();
    } else {
      tick();
    }
  };

  const startWebRtcPreview = () => {
    const token = ++webrtcConnectToken;
    const dev = activeDevice;
    const plat = devicePlatform();
    const loader = document.createElement('div');
    loader.className = 'screen-loader';
    loader.innerHTML = `<div class="spinner"></div><span>${t().loadingStream}</span>`;
    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    video.setAttribute('aria-label', 'Live WebRTC device preview');
    bindPreviewInteractions(video, () => ({ width: video.videoWidth, height: video.videoHeight }), null);
    phoneScreen.replaceChildren(video, loader);
    updateWebRtcStatusUi('connecting', 'Establishing loopback WebRTC preview...');

    const fallbackToMjpeg = (reason, toastMessage) => {
      if (token !== webrtcConnectToken) return;
      cleanupWebRtc('fallback', false);
      if (toastMessage) showToast(toastMessage);
      mountMjpegOrSnapshot(reason);
    };

    if (typeof RTCPeerConnection !== 'function') {
      fallbackToMjpeg('Browser does not support RTCPeerConnection');
      return;
    }

    const pc = new RTCPeerConnection({ iceServers: [] });
    webrtcPeer = pc;
    const clearNegotiationState = () => {
      if (webrtcNegotiationTimer) {
        clearTimeout(webrtcNegotiationTimer);
        webrtcNegotiationTimer = null;
      }
      webrtcNegotiationAbort = null;
    };
    const markLive = () => {
      if (token !== webrtcConnectToken) return;
      clearNegotiationState();
      if (webrtcFirstFrameTimer) {
        clearTimeout(webrtcFirstFrameTimer);
        webrtcFirstFrameTimer = null;
      }
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        adaptFrameToDevice(video.videoWidth, video.videoHeight);
      }
      video.classList.add('loaded');
      loader.classList.add('hidden');
      updateWebRtcStatusUi('live', 'Loopback WebRTC video track active');
    };
    video.addEventListener('loadedmetadata', markLive);
    video.addEventListener('playing', markLive);
    pc.ontrack = (ev) => {
      if (token !== webrtcConnectToken) return;
      const stream = (ev.streams && ev.streams[0]) || (typeof MediaStream === 'function' ? new MediaStream([ev.track]) : null);
      if (stream) {
        video.srcObject = stream;
        try { const p = video.play(); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch {}
      }
    };
    const onStateDrop = () => {
      if (token !== webrtcConnectToken) return;
      const state = pc.connectionState || pc.iceConnectionState || '';
      if (state === 'failed' || state === 'disconnected' || state === 'closed') {
        fallbackToMjpeg(`WebRTC ${state}`);
      }
    };
    pc.onconnectionstatechange = onStateDrop;
    pc.oniceconnectionstatechange = onStateDrop;

    const negotiationCtrl = typeof AbortController === 'function' ? new AbortController() : null;
    webrtcNegotiationAbort = negotiationCtrl;
    webrtcNegotiationTimer = setTimeout(() => {
      if (token !== webrtcConnectToken) return;
      if (negotiationCtrl) {
        try { negotiationCtrl.abort(); } catch {}
      }
      fallbackToMjpeg('WebRTC negotiation timeout (30000ms)');
    }, 30000);

    (async () => {
      try {
        pc.addTransceiver('video', { direction: 'recvonly' });
        const offer = await pc.createOffer();
        const rawOfferSdp = offer && offer.sdp;
        await pc.setLocalDescription(offer);
        if (token !== webrtcConnectToken) return;
        if (!rawOfferSdp) throw new Error('Missing local WebRTC SDP');
        const offerFetchOpts = {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            platform: plat,
            deviceId: dev,
            sdp: rawOfferSdp,
            type: 'offer',
            clientId: webrtcClientId,
          }),
        };
        if (negotiationCtrl) offerFetchOpts.signal = negotiationCtrl.signal;
        const res = await hubFetch('/api/webrtc/offer', offerFetchOpts);
        const data = await res.json().catch(() => ({}));
        if (token !== webrtcConnectToken) {
          if (data && data.sessionId) notifyWebRtcClose(data.sessionId, false);
          return;
        }
        if (!res.ok || !data.sdp) {
          const hint = data && data.installCommand
            ? `WebRTC unavailable (${data.installCommand}) — using MJPEG`
            : (data && data.error) || 'WebRTC unavailable — using MJPEG';
          fallbackToMjpeg(data.error || 'WebRTC unavailable', hint);
          return;
        }
        webrtcSessionId = data.sessionId || null;
        await pc.setRemoteDescription({ type: data.type || 'answer', sdp: data.sdp });
        clearNegotiationState();
        if (token !== webrtcConnectToken) return;
        if (!video.classList.contains('loaded')) {
          webrtcFirstFrameTimer = setTimeout(() => {
            if (token !== webrtcConnectToken) return;
            if (!video.classList.contains('loaded')) {
              fallbackToMjpeg('WebRTC first-frame timeout (15000ms)');
            }
          }, 15000);
        }
      } catch (err) {
        clearNegotiationState();
        fallbackToMjpeg((err && err.message) || 'WebRTC negotiation failed');
      }
    })();
  };

  if (activeTransport === 'webrtc' && canStreamLive) {
    startWebRtcPreview();
  } else {
    mountMjpegOrSnapshot('');
  }
}
