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
    native: t().transportNative,
    idle: 'MJPEG',
  };
  const cls = state === 'live' || state === 'native' ? 'live' : state === 'connecting' ? 'connecting' : state === 'fallback' ? 'fallback' : '';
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

let lastStateViewKey = '';

function createScreenLoader() {
  const loader = document.createElement('div');
  loader.className = 'screen-loader';
  loader.innerHTML = `<div class="spinner"></div><span>${t().loadingStream}</span>`;
  return loader;
}

let presenceDevice = '';

function renderScreen() {
  if (document.hidden) return;
  // First, because a video that plays returns early below and would go on.
  if (locked) activeDevice = '';
  const hasUpstream = Boolean(latestStatus?.upstreams?.[devicePlatform()]);
  if (isPlayingNativeVideo() && canPlayNativeVideo() && activeTransport !== 'webrtc' && !hasUpstream) {
    adaptFrameToDevice(frameSize.width, frameSize.height);
    renderSetupBanner();
    return;
  }
  endPreviewTouch();
  stopNativeVideo();
  if (presenceDevice !== activeDevice) agentPresence.reset();
  presenceDevice = activeDevice;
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
      o: outdatedHub,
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

  const mountMjpegOrSnapshot = (fallbackReason) => {
    const loader = createScreenLoader();

    const img = document.createElement('img');
    img.alt = t().livePreview;
    img.addEventListener('load', () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        adaptToLivePicture(img.naturalWidth, img.naturalHeight);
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
        adaptToLivePicture(img.naturalWidth, img.naturalHeight);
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
    const loader = createScreenLoader();
    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    video.setAttribute('aria-label', t().livePreview);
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
        adaptToLivePicture(video.videoWidth, video.videoHeight);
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
  } else if (canPlayNativeVideo()) {
    updateWebRtcStatusUi('idle', '');
    startNativeVideo(() => mountMjpegOrSnapshot('Native H.264 unavailable'));
  } else {
    mountMjpegOrSnapshot('');
  }
}
