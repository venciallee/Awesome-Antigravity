// ================= SkyDive Mode =================
const modeAutoBtn = document.getElementById('mode-auto');
const modeMobileBtn = document.getElementById('mode-mobile');
const sdModeHintEl = document.getElementById('sd-mode-hint');
const modeSkyDiveBtn = document.getElementById('mode-skydive');
const sdTabDot = document.getElementById('sd-tab-dot');
const sdStatusPill = document.getElementById('sd-status-pill');
const sdTransportPill = document.getElementById('sd-transport-pill');
const sdCfgToggle = document.getElementById('sd-cfg-toggle');
const sdCfgCard = document.getElementById('sd-cfg-card');
const sdProviderEl = document.getElementById('sd-provider');
const routerModels = document.getElementById('sd-router-models');
const sdModelEl = document.getElementById('sd-model');
const sdBaseUrlWrap = document.getElementById('sd-baseurl-wrap');
const sdBaseUrlEl = document.getElementById('sd-baseurl');
const sdApiKeyEl = document.getElementById('sd-apikey');
const sdKeyBadgeEl = document.getElementById('sd-key-badge');
const sdFpsEl = document.getElementById('sd-fps');
const sdBatchEl = document.getElementById('sd-batch');
const sdProbeBtn = document.getElementById('sd-probe');
const sdSaveCfgBtn = document.getElementById('sd-save-cfg');
const sdGoalEl = document.getElementById('sd-goal');
const sdStartBtn = document.getElementById('sd-start');
const sdPauseBtn = document.getElementById('sd-pause');
const sdStopBtn = document.getElementById('sd-stop');
const sdSteerInput = document.getElementById('sd-steer-input');
const sdSteerSend = document.getElementById('sd-steer-send');
const sdKpiFps = document.getElementById('sd-kpi-fps');
const sdKpiTtft = document.getElementById('sd-kpi-ttft');
const sdKpiFirstAct = document.getElementById('sd-kpi-first-act');
const sdKpiRtt = document.getElementById('sd-kpi-rtt');
const sdKpiExec = document.getElementById('sd-kpi-exec');
const sdKpiActions = document.getElementById('sd-kpi-actions');
const sdThoughtEl = document.getElementById('sd-thought');
const sdTimelineEl = document.getElementById('sd-timeline');
const sdHudEl = document.getElementById('skydive-hud');
const sdOverlayEl = document.getElementById('skydive-overlay');

const SD_PRESETS = {
  'gemini-fast': {
    provider: 'gemini-live',
    model: 'gemini-3.1-flash-lite',
    baseUrl: '',
  },
  'gemini-live': {
    provider: 'gemini-live',
    model: 'gemini-live-1',
    baseUrl: '',
  },
  deepseek: {
    provider: 'openai-compatible',
    model: 'deepseek-flash',
    baseUrl: ['https:', '', 'api.deepseek.com', 'v1'].join('/'),
  },
  'gemini-http': {
    provider: 'openai-compatible',
    model: 'gemini-3.8-flash',
    baseUrl: ['https:', '', 'generativelanguage.googleapis.com', 'v1beta', 'openai'].join('/'),
  },
  openrouter: {
    provider: 'openrouter',
    model: 'openai/gpt-6.1-terra',
    baseUrl: 'https://openrouter.ai/api/v1',
  },
  custom: { provider: 'openai-compatible', model: '', baseUrl: '' },
  openai: {
    provider: 'openai-compatible',
    model: 'gpt-4o-mini',
    baseUrl: 'https://api.openai.com/v1',
  },
};

const explicitUrlMode = params.get('mode');
const savedMode = (() => { try { return localStorage.getItem('mobile-use-mode'); } catch { return null; } })();
function normalizeHubMode(val) {
  if (val === 'skydive') return 'skydive';
  if (val === 'mobile-use' || val === 'mobile') return 'mobile-use';
  return 'auto';
}
let activeMode = explicitUrlMode
  ? normalizeHubMode(explicitUrlMode)
  : (savedMode ? normalizeHubMode(savedMode) : 'auto');
let sdEventSource = null;
let sdEventAttempt = 0;
let sdConfigLoaded = false;
let editingModel = false;
let lastRouterModel = SD_PRESETS.openrouter.model;
const sessionOnly = document.getElementById('sd-session-only');
const clearSession = document.getElementById('sd-clear-session');
const clearSaved = document.getElementById('sd-clear-saved');
let credentialVersion = 0;
let currentScope = '';
let sdState = {
  status: 'idle',
  transportMode: 'fast-stream',
  lastThought: null,
  lastError: null,
  stats: { effectiveFps: 0, ttftMs: null, firstActionMs: null, lastRttMs: null, lastExecMs: null, actionsExecuted: 0 },
  recentEvents: [],
};

function resolveTransportModeForUi(provider, model) {
  const m = String(model || '').trim().replace(/^models\//i, '');
  if (/^gemini-live-(?:duplex|1)(?:$|-)/i.test(m)) return 'live-webrtc';
  if (!/(?:^|-)live(?:$|-)|native-audio|realtime/i.test(m) && /^gemini-[\w.-]*flash[\w.-]*$/i.test(m)) return 'fast-stream';
  if (provider === 'gemini-live') return 'live-ws';
  return 'fast-stream';
}

function renderTransportBadge(modeOverride) {
  if (!sdTransportPill) return;
  const mode = modeOverride || resolveTransportModeForUi(sdProviderEl?.value, sdModelEl?.value);
  const labels = {
    'fast-stream': 'Fast Stream',
    'live-webrtc': 'Live WebRTC',
    'live-ws': 'Live WS',
  };
  sdTransportPill.className = `sd-status-pill sd-transport-pill ${mode}`;
  sdTransportPill.textContent = labels[mode] || mode;
}

function syncSkyDiveCfgToggleUi() {
  const isOpen = sdCfgCard.style.display !== 'none';
  sdCfgToggle.classList.toggle('active', isOpen);
  sdCfgToggle.setAttribute('aria-expanded', String(isOpen));
  sdCfgToggle.textContent = `${sdText('模型配置', 'Model Config')} ${isOpen ? '▴' : '▾'}`;
}

function applySkyDiveI18n() {
  syncSkyDiveCfgToggleUi();
  document.getElementById('sd-lbl-provider').textContent = sdText('协议 / Provider', 'Provider');
  document.getElementById('sd-lbl-model').textContent = sdText('模型名称', 'Model');
  document.getElementById('sd-lbl-fps').textContent = sdText('观察帧率 (FPS)', 'Observe FPS');
  document.getElementById('sd-lbl-batch').textContent = sdText('单轮批量动作', 'Batch Size');
  const advSum = document.getElementById('sd-adv-summary');
  if (advSum) advSum.textContent = sdText('高级设置（模型 / Base URL / 帧率）', 'Advanced (Model / Base URL / FPS)');
  sdProbeBtn.textContent = sdText('测试连接', 'Test connection');
  sdProbeBtn.title = sdText('只用合成图片或 Live 握手，可能消耗模型额度', 'Uses a synthetic image or Live handshake. May use model credits.');
  sdSaveCfgBtn.textContent = sdText('保存', 'Save');
  sdGoalEl.placeholder = sdText(
    '输入移动端任务目标，例如：打开设置并开启深色模式，或搜索某个商品...',
    'Describe your mobile task, e.g. Open Settings and enable Dark Mode...',
  );
  sdSteerInput.placeholder = sdText(
    '运行中实时插话（例如：先点右上角跳过）',
    'Live steer while running (e.g. Tap Skip at top-right first)',
  );
  sdSteerSend.textContent = sdText('插话', 'Steer');
  syncSkyDiveProviderVisibility();
  updateModeHint();
  renderSkyDiveUi();
}

function updateModeHint() {
  if (!sdModeHintEl) return;
  if (activeMode === 'auto') {
    sdModeHintEl.textContent = sdText(
      'Auto 模式：Agent 自动决策（3 步及以上连续操作走 Mobile SkyDive，精确断言/日志走 Mobile Use）',
      'Auto mode: Agent routes 3+ step UI flows to Mobile SkyDive and deterministic checks to Mobile Use',
    );
  } else if (activeMode === 'skydive') {
    sdModeHintEl.textContent = sdText(
      'Mobile SkyDive 模式：页面启动需要模型密钥。免密钥测试请用 MCP 的 agent 模式。',
      'Mobile SkyDive mode: Start requires a model key. Use MCP agent mode for keyless tests.',
    );
  } else {
    sdModeHintEl.textContent = '';
  }
}

function setActiveMode(mode, persist = true, syncBackend = false) {
  activeMode = normalizeHubMode(mode);
  document.body.dataset.mode = activeMode;
  modeAutoBtn.classList.toggle('active', activeMode === 'auto');
  modeAutoBtn.setAttribute('aria-selected', String(activeMode === 'auto'));
  modeMobileBtn.classList.toggle('active', activeMode === 'mobile-use');
  modeMobileBtn.setAttribute('aria-selected', String(activeMode === 'mobile-use'));
  modeSkyDiveBtn.classList.toggle('active', activeMode === 'skydive');
  modeSkyDiveBtn.setAttribute('aria-selected', String(activeMode === 'skydive'));
  updateModeHint();
  if (persist) {
    try { localStorage.setItem('mobile-use-mode', activeMode); } catch {}
    const next = new URL(window.location.href);
    next.searchParams.set('mode', activeMode);
    window.history.replaceState({}, '', next.toString());
  }
  if (syncBackend) {
    hubFetch('/api/config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ executionMode: activeMode }),
    }).catch(() => {});
  }
  if (activeMode === 'skydive' || activeMode === 'auto') {
    loadSkyDiveStatus();
    connectSkyDiveEvents();
  } else {
    disconnectSkyDiveEvents();
  }
}

function syncSkyDiveProviderVisibility() {
  const isLive = sdProviderEl.value === 'gemini-live';
  const router = sdProviderEl.value === 'openrouter';
  sdBaseUrlWrap.style.display = isLive || router ? 'none' : '';
  document.getElementById('sd-router-info').hidden = !router;
  document.getElementById('sd-router-note').textContent = sdText(
    '逐轮看图 · HTTP。截图经 OpenRouter 发送给模型服务商。全双工选项暂不支持工具调用，无法操作手机。',
    'Vision over HTTP, one turn at a time. OpenRouter forwards screenshots to the provider. Duplex options lack tool calls for phone control.');
  sdApiKeyEl.placeholder = sdText('粘贴当前厂商的 API Key', 'Enter a key for this provider');
  document.getElementById('sd-storage-note').textContent = sdText(
    '仅本次使用（不存入钥匙串）',
    "Session only (don't save to Keychain)");
  const storageLabel = document.getElementById('sd-storage-label');
  if (storageLabel) {
    storageLabel.title = sdText(
      '默认保存到 macOS 钥匙串；勾选后仅暂存于当前 Hub 进程，重启后失效。',
      'Keys are saved in macOS Keychain by default. Check to keep in memory only until Hub restarts.');
  }
  clearSession.textContent = sdText('清除本次密钥', 'Clear session key');
  clearSaved.textContent = sdText('删除钥匙串密钥', 'Delete saved key');
  sdSaveCfgBtn.textContent = sessionOnly.checked ? sdText('本次使用', 'Use for session') : sdText('保存', 'Save');
  routerModels.hidden = !router;
  if (router) {
    const known = Array.from(routerModels.options || []).some(o => !o.disabled && o.value === sdModelEl.value);
    routerModels.value = known ? sdModelEl.value : '';
  }
  sdModelEl.hidden = router && Boolean(routerModels.value);
  document.getElementById('sd-lbl-model').setAttribute('for', router ? 'sd-router-models' : 'sd-model');
  document.getElementById('sd-router-other').textContent = sdText('其他模型 ID…', 'Other model ID…');
  document.getElementById('sd-chat-group').label = sdText('视觉操作 · HTTP', 'Vision · HTTP');
  document.getElementById('sd-live-group').label = sdText('全双工 · 无工具调用', 'Full duplex · no tools');
  if (router) {
    sdModelEl.placeholder = 'provider/model';
    renderTransportBadge();
    return;
  }
  sdModelEl.placeholder = isLive ? 'gemini-live-1' : 'deepseek-flash';
  renderTransportBadge();
}

function hydrateSkyDiveConfig(cfg) {
  if (!cfg) return;
  credentialVersion++;
  editingModel = false;
  sdApiKeyEl.value = '';
  sdProviderEl.value = cfg.provider;
  if (cfg.provider === 'openrouter') lastRouterModel = cfg.model || SD_PRESETS.openrouter.model;
  sdModelEl.value = cfg.model || (cfg.provider === 'openrouter' ? lastRouterModel : cfg.provider === 'gemini-live' ? 'gemini-live-1' : 'deepseek-flash');
  sdBaseUrlEl.value = cfg.baseUrl || '';
  document.querySelectorAll('.sd-preset-btn').forEach((b) => {
    const p = SD_PRESETS[b.dataset.preset];
    b.classList.toggle('active', Boolean(p && (p.provider === 'openrouter' || p.model === cfg.model) && p.provider === cfg.provider && (!p.baseUrl || p.baseUrl === cfg.baseUrl)));
  });
  sdFpsEl.value = String(cfg.fps || 2);
  sdBatchEl.value = String(cfg.maxActionsPerBatch || 2);
  showCredential(cfg);
  syncSkyDiveProviderVisibility();
  if (!sdConfigLoaded) {
    sdConfigLoaded = true;
    sdCfgCard.style.display = cfg.hasApiKey ? 'none' : '';
  }
  syncSkyDiveCfgToggleUi();
}

function renderSkyDiveActionOverlay(cmd) {
  if (!sdOverlayEl || !cmd) return;
  if (cmd.type === 'tap' && Number.isFinite(cmd.x) && Number.isFinite(cmd.y)) {
    const dot = document.createElement('div');
    dot.className = 'sd-reticle';
    dot.style.left = `${cmd.x * 100}%`;
    dot.style.top = `${cmd.y * 100}%`;
    if (cmd.label) {
      const lbl = document.createElement('span');
      lbl.className = 'sd-reticle-label';
      lbl.textContent = cmd.label;
      dot.appendChild(lbl);
    }
    sdOverlayEl.appendChild(dot);
    setTimeout(() => dot.remove(), 750);
  } else if (cmd.type === 'swipe' && cmd.from && cmd.to) {
    for (const [pt, text] of [[cmd.from, 'Swipe'], [cmd.to, '']]) {
      const dot = document.createElement('div');
      dot.className = 'sd-reticle';
      dot.style.left = `${pt.x * 100}%`;
      dot.style.top = `${pt.y * 100}%`;
      if (text) {
        const lbl = document.createElement('span');
        lbl.className = 'sd-reticle-label';
        lbl.textContent = text;
        dot.appendChild(lbl);
      }
      sdOverlayEl.appendChild(dot);
      setTimeout(() => dot.remove(), 750);
    }
  }
}

function formatSkyDiveCmd(cmd) {
  if (!cmd) return '';
  if (cmd.type === 'tap') return `tap(${cmd.x.toFixed(2)}, ${cmd.y.toFixed(2)})${cmd.label ? ` · ${cmd.label}` : ''}`;
  if (cmd.type === 'swipe') return `swipe(${cmd.from.x.toFixed(2)},${cmd.from.y.toFixed(2)} -> ${cmd.to.x.toFixed(2)},${cmd.to.y.toFixed(2)})`;
  if (cmd.type === 'type') return `type("${cmd.text}")`;
  if (cmd.type === 'key') return `key(${cmd.key})`;
  if (cmd.type === 'wait') return `wait(${cmd.ms || 250}ms)`;
  if (cmd.type === 'done') return `done${cmd.reason ? `: ${cmd.reason}` : ''}`;
  return cmd.type || '';
}

function renderSkyDiveTimeline() {
  const visible = (sdState.recentEvents || []).filter((ev) => ev.kind !== 'frame').slice(-30).reverse();
  if (!visible.length) {
    sdTimelineEl.innerHTML = `<div class="muted" style="text-align:center;padding:18px 8px;">${sdText('启动后将实时展示边看边做的模型推理、批量动作与耗时。', 'Model updates, batched actions, and latencies will stream here.')}</div>`;
    return;
  }
  sdTimelineEl.innerHTML = '';
  for (const ev of visible) {
    const el = document.createElement('div');
    el.className = 'sd-ev';
    const time = ev.at ? ev.at.slice(11, 19) : '';
    let detail = '';
    let right = time;
    if (ev.kind === 'model') {
      right = `${ev.rttMs}ms · ${time}`;
      const cmds = (ev.commands || []).map(formatSkyDiveCmd).join(' -> ');
      detail = `${ev.thought ? ev.thought + (cmds ? '\n' : '') : ''}${cmds}`;
    } else if (ev.kind === 'exec') {
      right = `${ev.latencyMs}ms · ${ev.ok ? 'OK' : 'ERR'}`;
      detail = formatSkyDiveCmd(ev.command) + (ev.error ? ` (${ev.error})` : '');
    } else if (ev.kind === 'steer') {
      detail = ev.text || '';
    } else if (ev.kind === 'session') {
      detail = `${ev.status}${ev.error ? `: ${ev.error}` : ''}`;
    } else if (ev.kind === 'log') {
      detail = ev.message || '';
    }
    el.innerHTML = `
      <div class="sd-ev-head">
        <span class="sd-tag ${esc(ev.kind)}">${esc(ev.kind)}</span>
        <span class="muted">${esc(right)}</span>
      </div>
      <div style="white-space:pre-wrap;word-break:break-word;"></div>
    `;
    el.lastElementChild.textContent = detail;
    sdTimelineEl.appendChild(el);
  }
}

function renderSkyDiveUi() {
  const st = sdState.status || 'idle';
  const isRunning = st === 'running' || st === 'connecting';
  const isPaused = st === 'paused';
  const isActive = isRunning || isPaused;

  sdTabDot.className = `sd-live-dot${isRunning ? ' running' : isPaused ? ' paused' : ''}`;
  sdStatusPill.className = `sd-status-pill ${st}`;
  const statusLabels = {
    idle: sdText('空闲', 'Idle'),
    connecting: sdText('连接中', 'Connecting'),
    running: sdText('运行中', 'Running'),
    paused: sdText('已暂停', 'Paused'),
    completed: sdText('已完成', 'Completed'),
    error: sdText('异常', 'Error'),
  };
  sdStatusPill.textContent = statusLabels[st] || st;
  renderTransportBadge(isActive ? sdState.transportMode : undefined);

  sdStartBtn.style.display = isActive ? 'none' : '';
  sdStartBtn.textContent = sdText('启动 Mobile SkyDive', 'Start Mobile SkyDive');
  sdPauseBtn.style.display = isActive ? '' : 'none';
  sdPauseBtn.textContent = isPaused ? sdText('继续', 'Resume') : sdText('暂停', 'Pause');
  sdStopBtn.style.display = isActive ? '' : 'none';
  sdStopBtn.textContent = sdText('停止', 'Stop');
  sdSteerInput.disabled = !isActive;
  sdSteerSend.disabled = !isActive;

  const stats = sdState.stats || {};
  sdKpiFps.textContent = String(stats.effectiveFps ?? 0);
  if (sdKpiTtft) sdKpiTtft.textContent = stats.ttftMs != null ? `${stats.ttftMs}ms` : '—';
  if (sdKpiFirstAct) sdKpiFirstAct.textContent = stats.firstActionMs != null ? `${stats.firstActionMs}ms` : '—';
  sdKpiRtt.textContent = stats.lastRttMs != null ? `${stats.lastRttMs}ms` : '—';
  sdKpiExec.textContent = stats.lastExecMs != null ? `${stats.lastExecMs}ms` : '—';
  sdKpiActions.textContent = String(stats.actionsExecuted ?? 0);

  if (sdState.lastError && st === 'error') {
    sdThoughtEl.className = 'sd-thought visible';
    sdThoughtEl.style.borderColor = 'rgba(239, 68, 68, 0.45)';
    sdThoughtEl.style.background = 'rgba(239, 68, 68, 0.10)';
    sdThoughtEl.textContent = sdState.lastError;
  } else if (sdState.lastThought) {
    sdThoughtEl.className = 'sd-thought visible';
    sdThoughtEl.style.borderColor = '';
    sdThoughtEl.style.background = '';
    sdThoughtEl.textContent = sdState.lastThought;
  } else {
    sdThoughtEl.className = 'sd-thought';
  }

  if (isActive) {
    sdHudEl.className = 'skydive-hud visible';
    sdHudEl.textContent = isPaused
      ? sdText('Mobile SkyDive · 已暂停（可人工操作）', 'Mobile SkyDive · Paused (Manual Takeover)')
      : `Mobile SkyDive · ${stats.lastRttMs != null ? `${stats.lastRttMs}ms RTT` : sdText('观察中', 'Observing')}`;
  } else {
    sdHudEl.className = 'skydive-hud';
  }

  renderSkyDiveTimeline();
}

function applySkyDiveEvent(kind, payload) {
  if (kind === 'snapshot') {
    sdState = payload;
    renderSkyDiveUi();
    return;
  }
  sdState.recentEvents = [...(sdState.recentEvents || []), payload].slice(-60);
  if (kind === 'session') {
    sdState.status = payload.status;
    if (payload.error) sdState.lastError = payload.error;
    if (payload.status === 'running') sdState.lastError = null;
  } else if (kind === 'model') {
    sdState.lastThought = payload.thought || sdState.lastThought;
    sdState.stats = { ...(sdState.stats || {}), lastRttMs: payload.rttMs };
  } else if (kind === 'exec') {
    sdState.stats = {
      ...(sdState.stats || {}),
      lastExecMs: payload.latencyMs,
      actionsExecuted: (sdState.stats?.actionsExecuted || 0) + (payload.command?.type === 'wait' ? 0 : 1),
    };
    renderSkyDiveActionOverlay(payload.command);
    if (triggerScreenTick) setTimeout(() => triggerScreenTick?.(), 80);
  } else if (kind === 'frame') {
    sdState.stats = {
      ...(sdState.stats || {}),
      framesObserved: (sdState.stats?.framesObserved || 0) + 1,
    };
    if (sdState.stats.startedAt) {
      const sec = Math.max(0.5, (Date.now() - Date.parse(sdState.stats.startedAt)) / 1000);
      sdState.stats.effectiveFps = Math.round((sdState.stats.framesObserved / sec) * 10) / 10;
    }
    sdKpiFps.textContent = String(sdState.stats.effectiveFps ?? 0);
    return;
  }
  renderSkyDiveUi();
}

function disconnectSkyDiveEvents() {
  sdEventAttempt += 1;
  if (sdEventSource) {
    sdEventSource.onerror = null;
    sdEventSource.close();
    sdEventSource = null;
  }
}

async function connectSkyDiveEvents() {
  if (locked || document.hidden || sdEventSource) return;
  const attempt = ++sdEventAttempt;
  try {
    const url = await signedUrl('/api/skydive/events');
    if (attempt !== sdEventAttempt) return;
    sdEventSource = new EventSource(url);
    for (const kind of ['snapshot', 'session', 'frame', 'model', 'exec', 'steer', 'log']) {
      sdEventSource.addEventListener(kind, (e) => {
        try { applySkyDiveEvent(kind, JSON.parse(e.data)); } catch {}
      });
    }
    sdEventSource.onerror = disconnectSkyDiveEvents;
  } catch {}
}

async function loadSkyDiveStatus(sessionOnly = false) {
  const version = credentialVersion;
  try {
    const res = await hubFetch('/api/skydive/status');
    if (locked) return;
    if (!res.ok) throw new Error('SkyDive HTTP ' + res.status);
    const data = await res.json();
    if (data.session) sdState = data.session;
    if (!sessionOnly && data.config && !editingModel && version === credentialVersion) hydrateSkyDiveConfig(data.config);
    renderSkyDiveUi();
  } catch (err) {
    sdStatusPill.textContent = sdText('无法获取状态', 'Unavailable');
    showToast(err.message);
  }
}

function collectSkyDiveConfigPayload() {
  const payload = {
    provider: sdProviderEl.value,
    model: sdModelEl.value.trim(),
    baseUrl: sdBaseUrlEl.value.trim(),
    fps: Number(sdFpsEl.value) || 2,
    maxActionsPerBatch: Number(sdBatchEl.value) || 2,
  };
  const rawKey = sdApiKeyEl.value.trim();
  if (!payload.model) throw new Error(sdText('请填写模型名称', 'Enter a model name.'));
  if (payload.provider === 'openrouter') {
    payload.baseUrl = SD_PRESETS.openrouter.baseUrl;
    if (!payload.model.includes('/')) throw new Error(sdText('请输入完整的模型 ID', 'Use a provider/model ID'));
  }
  if (!payload.baseUrl && payload.provider === 'openai-compatible') {
    throw new Error(sdText('请填写模型服务地址', 'Enter a Base URL for this model.'));
  }
  if (rawKey) {
    payload.apiKey = rawKey;
    payload.persistence = sessionOnly.checked ? 'session' : 'keychain';
  }
  return payload;
}

async function pauseSkyDiveOnTakeover() {
  if (sdState.status !== 'running') return;
  try {
    await hubFetch('/api/skydive/pause', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'Human takeover on live screen' }),
    });
    showToast(sdText('已人工接管（Mobile SkyDive 已自动暂停）', 'Manual takeover (Mobile SkyDive paused)'));
  } catch {}
}

modeAutoBtn.addEventListener('click', () => setActiveMode('auto', true, true));
modeMobileBtn.addEventListener('click', () => setActiveMode('mobile-use', true, true));
modeSkyDiveBtn.addEventListener('click', () => setActiveMode('skydive', true, true));
sdCfgToggle.addEventListener('click', () => {
  const willOpen = sdCfgCard.style.display === 'none';
  sdCfgCard.style.display = willOpen ? '' : 'none';
  syncSkyDiveCfgToggleUi();
  if (willOpen) {
    sdCfgCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (!sdApiKeyEl.value) sdApiKeyEl.focus({ preventScroll: true });
  }
});
function showCredential(cfg) {
  currentScope = cfg.scope || '';
  clearSession.hidden = !cfg.inSession;
  clearSaved.hidden = !cfg.persisted;
  sdKeyBadgeEl.textContent = cfg.inSession
    ? sdText('（本次会话有效）', '(session key active)')
    : cfg.persisted ? sdText('（已存入钥匙串）', '(in Keychain)') : sdText('（未配置）', '(not set)');
}
function selectedEndpoint() {
  return { provider: sdProviderEl.value, baseUrl: sdBaseUrlEl.value.trim() };
}
function resetEndpointKey() {
  credentialVersion++;
  sdApiKeyEl.value = '';
  showCredential({});
}
async function refreshCredential() {
  const version = credentialVersion;
  const endpoint = selectedEndpoint();
  if (endpoint.provider === 'openai-compatible' && !endpoint.baseUrl) return;
  try {
    const res = await hubFetch('/api/skydive/credential-status', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(endpoint),
    });
    const data = await res.json();
    if (version !== credentialVersion) return;
    if (res.ok && data.config) showCredential(data.config);
    else sdKeyBadgeEl.textContent = sdText('（请检查地址或钥匙串）', '(check endpoint or Keychain)');
  } catch {
    if (version === credentialVersion) sdKeyBadgeEl.textContent = sdText('（读取失败）', '(unavailable)');
  }
}
// Ignore background hydration while a provider or key is being edited.
sdCfgCard.addEventListener('input', () => { editingModel = true; renderTransportBadge(); });
routerModels.addEventListener('change', () => {
  editingModel = true;
  sdModelEl.value = routerModels.value;
  sdModelEl.hidden = Boolean(routerModels.value);
  if (routerModels.value) lastRouterModel = routerModels.value;
  else sdModelEl.focus();
  renderTransportBadge();
});
sessionOnly.addEventListener('change', syncSkyDiveProviderVisibility);
sdBaseUrlEl.addEventListener('input', resetEndpointKey);
sdBaseUrlEl.addEventListener('change', refreshCredential);
sdProviderEl.addEventListener('change', () => {
  editingModel = true;
  document.querySelectorAll('.sd-preset-btn').forEach(b => b.classList.toggle('active', b.dataset.preset === sdProviderEl.value));
  resetEndpointKey();
  const preset = sdProviderEl.value === 'openrouter' ? SD_PRESETS.openrouter : null;
  sdBaseUrlEl.value = preset?.baseUrl || '';
  sdModelEl.value = preset ? lastRouterModel : (sdProviderEl.value === 'gemini-live' ? SD_PRESETS['gemini-live'].model : '');
  syncSkyDiveProviderVisibility();
  refreshCredential();
});
document.querySelectorAll('.sd-preset-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const preset = SD_PRESETS[btn.dataset.preset];
    if (!preset) return;
    resetEndpointKey();
    sdProviderEl.value = preset.provider;
    editingModel = true;
    sdModelEl.value = preset.provider === 'openrouter' ? lastRouterModel : preset.model;
    sdBaseUrlEl.value = preset.baseUrl;
    refreshCredential();
    syncSkyDiveProviderVisibility();
    const adv = document.getElementById('sd-advanced');
    if (adv) adv.open = ['custom', 'openrouter'].includes(btn.dataset.preset);
    document.querySelectorAll('.sd-preset-btn').forEach((b) => b.classList.toggle('active', b === btn));
  });
});

async function removeKey(storage) {
  if (!currentScope) return;
  const endpoint = selectedEndpoint();
  const target = currentScope.startsWith('vendor:') ? currentScope.slice(7) : endpoint.baseUrl;
  const button = storage === 'session' ? clearSession : clearSaved;
  if (!window.confirm(button.textContent + ' · ' + target + '?')) return;
  const version = credentialVersion;
  const res = await hubFetch('/api/skydive/config', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...endpoint, expectedScope: currentScope, storage, clearApiKey: true }),
  });
  const result = await res.json();
  if (!res.ok) return showToast(result.error);
  if (version === credentialVersion) {
    resetEndpointKey();
    showCredential(result.config);
  }
}
clearSession.addEventListener('click', () => removeKey('session'));
clearSaved.addEventListener('click', () => removeKey('keychain'));

sdProbeBtn.addEventListener('click', async () => {
  sdProbeBtn.disabled = true;
  try {
    const res = await hubFetch('/api/skydive/probe', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(collectSkyDiveConfigPayload()),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Connection failed');
    const label = data.check === 'duplex_webrtc_ready'
      ? sdText('Live WebRTC 就绪', 'Live WebRTC ready')
      : data.check === 'live_setup'
        ? sdText('Live 握手成功，未测试操作', 'Live handshake only')
        : sdText('合成图片定位通过', 'Synthetic image tap passed');
    showToast(label + ' · ' + data.elapsedMs + ' ms');
  } catch (err) {
    showToast(err.message);
  } finally {
    sdProbeBtn.disabled = false;
  }
});

sdSaveCfgBtn.addEventListener('click', async () => {
  let config;
  try { config = collectSkyDiveConfigPayload(); } catch (err) { return showToast(err.message); }
  const res = await hubFetch('/api/skydive/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(config),
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok && data.config) {
    sdApiKeyEl.value = '';
    hydrateSkyDiveConfig(data.config);
    sdCfgCard.style.display = 'none';
    syncSkyDiveCfgToggleUi();
    showToast(sdText('Mobile SkyDive 模型配置已保存', 'Mobile SkyDive model config saved'));
  } else {
    showToast(data.error || sdText('保存失败', 'Failed to save'));
  }
});

sdStartBtn.addEventListener('click', async () => {
  if (!activeDevice) return showToast(t().noDeviceToast);
  const goal = sdGoalEl.value.trim();
  if (!goal) return showToast(sdText('请先输入任务目标', 'Please enter a task goal'));
  connectSkyDiveEvents();
  let config;
  try { config = collectSkyDiveConfigPayload(); } catch (err) { return showToast(err.message); }
  const res = await hubFetch('/api/skydive/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      platform: devicePlatform(),
      deviceId: activeDevice,
      goal,
      config,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok) {
    sdApiKeyEl.value = '';
    if (data.config) hydrateSkyDiveConfig(data.config);
    if (data.session) sdState = data.session;
    sdCfgCard.style.display = 'none';
    syncSkyDiveCfgToggleUi();
    renderSkyDiveUi();
  } else {
    showToast(data.error || sdText('启动 Mobile SkyDive 失败', 'Failed to start Mobile SkyDive'));
  }
});

sdPauseBtn.addEventListener('click', async () => {
  const endpoint = sdState.status === 'paused' ? '/api/skydive/resume' : '/api/skydive/pause';
  const res = await hubFetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const data = await res.json().catch(() => ({}));
  if (res.ok && data.session) {
    sdState = data.session;
    renderSkyDiveUi();
  }
});

sdStopBtn.addEventListener('click', async () => {
  const res = await hubFetch('/api/skydive/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const data = await res.json().catch(() => ({}));
  if (res.ok && data.session) {
    sdState = data.session;
    renderSkyDiveUi();
  }
});

async function sendSkyDiveSteer() {
  const text = sdSteerInput.value.trim();
  if (!text) return;
  const res = await hubFetch('/api/skydive/steer', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (res.ok) {
    sdSteerInput.value = '';
  } else {
    const err = await res.json().catch(() => ({}));
    showToast(err.error || sdText('插话发送失败', 'Failed to send steering'));
  }
}
sdSteerSend.addEventListener('click', sendSkyDiveSteer);
sdSteerInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendSkyDiveSteer(); });
sdGoalEl.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') sdStartBtn.click(); });
langBtn.addEventListener('click', () => setTimeout(applySkyDiveI18n, 0));
