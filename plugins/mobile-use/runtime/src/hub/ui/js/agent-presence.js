// Shows what the agent is doing: a pointer on the screen, a line of text above
// the device, and a light around it. None of this appears for a person's own input.
const AGENT_LINGER_MS = 6500;
const AGENT_THINK_LIMIT_MS = 120000;
const AGENT_POLL_MS = 700;

const agentPresence = (() => {
  const pill = document.getElementById('agent-pill');
  const pillText = document.getElementById('agent-pill-text');
  const pillSource = document.getElementById('agent-pill-source');
  const layer = document.getElementById('agent-layer');
  const pointer = document.getElementById('agent-pointer');
  let lastSeq = -1;
  /** The action on show. Its end arrives without the details that its start had. */
  let started = null;
  let quietTimer = null;
  let pointerAt = null;
  let thinking = false;
  let paused = false;
  let live = false;
  let polling = false;

  const direction = ({ x, y, toX, toY }) => {
    if (![x, y, toX, toY].every(Number.isFinite)) return '';
    const dx = toX - x;
    const dy = toY - y;
    if (Math.abs(dy) >= Math.abs(dx)) return dy < 0 ? '↑' : '↓';
    return dx < 0 ? '←' : '→';
  };
  const describe = (activity) => {
    const names = t().agent;
    if (activity.action === 'swipe') return `${names.swipe} ${direction(activity)}`.trim();
    if (activity.action === 'key') return `${names.key} ${t().hardwareKeys[activity.detail] || activity.detail || ''}`.trim();
    if (activity.action === 'app') return names.apps[activity.detail] || names.app;
    return names[activity.action] || activity.action;
  };

  /** state: active, done, failed, paused, or off. */
  const show = (state, text = '') => {
    pill.dataset.state = state;
    phoneFrame.dataset.agent = state === 'active' ? 'active' : state === 'done' || state === 'failed' ? 'resting' : 'off';
    if (!text) return;
    pillText.textContent = text;
    pillSource.textContent = thinking || paused ? 'SkyDive' : 'Mobile Use';
  };
  const hide = () => {
    show('off');
    pointer.classList.remove('visible');
    pointerAt = null;
  };
  const after = (ms, run) => {
    clearTimeout(quietTimer);
    quietTimer = setTimeout(run, ms);
  };

  const place = (x, y, ms) => {
    pointer.style.transitionDuration = `${ms}ms`;
    pointer.style.transform = `translate(${x * layer.clientWidth}px, ${y * layer.clientHeight}px)`;
    pointer.classList.add('visible');
    pointerAt = { x, y };
  };
  const mark = (className, style, lifeMs) => {
    const el = document.createElement('i');
    el.className = className;
    el.style.cssText = style;
    layer.appendChild(el);
    setTimeout(() => el.remove(), lifeMs);
  };
  const pulse = (x, y, delay, className = 'agent-pulse') => {
    mark(className, `left:${x * 100}%;top:${y * 100}%;animation-delay:${delay}ms`, delay + 900);
  };
  const point = ({ action, x, y, toX, toY, durationMs = 300 }) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    // The first appearance has nowhere to glide from.
    const glide = pointerAt ? 190 : 0;
    place(x, y, glide);
    if (action === 'tap') pulse(x, y, glide * 0.7);
    if (action === 'press') pulse(x, y, glide * 0.7, 'agent-pulse is-long');
    if (action !== 'swipe' || !Number.isFinite(toX) || !Number.isFinite(toY)) return;
    const dx = (toX - x) * layer.clientWidth;
    const dy = (toY - y) * layer.clientHeight;
    mark('agent-trail', `left:${x * 100}%;top:${y * 100}%;width:${Math.hypot(dx, dy)}px;rotate:${Math.atan2(dy, dx)}rad`, 900);
    setTimeout(() => place(toX, toY, clamp(durationMs, 160, 900)), glide);
  };

  const think = () => {
    thinking = true;
    show('active', t().agent.think);
    after(AGENT_THINK_LIMIT_MS, hide);
  };
  const finish = () => {
    const wasThinking = thinking;
    thinking = false;
    if (paused || !wasThinking) return;
    show('done', t().agent.done);
    after(1600, hide);
  };
  const receive = (activity) => {
    if (activity.platform !== devicePlatform() || activity.deviceId !== activeDevice) return;
    if (activity.seq <= lastSeq) return;
    lastSeq = activity.seq;
    if (activity.action === 'think') return think();
    if (activity.action === 'done') return finish();
    if (activity.state === 'start') {
      paused = false;
      started = activity;
      show('active', describe(activity));
      point(activity);
      return after(AGENT_THINK_LIMIT_MS, hide);
    }
    const known = started?.id === activity.id ? started : activity;
    started = null;
    if (activity.ok === false) show('failed', t().agent.failed(describe(known)));
    else show('done', describe(known));
    return thinking ? after(700, think) : after(AGENT_LINGER_MS, hide);
  };

  // Native video carries activity on its own connection. Other previews ask for it.
  const poll = async () => {
    if (live || polling || document.hidden || !activeDevice) return;
    polling = true;
    try {
      const since = lastSeq >= 0 ? `&since=${lastSeq}` : '';
      const response = await hubFetch(`/api/agent-activity?platform=${devicePlatform()}&device=${encodeURIComponent(activeDevice)}${since}`);
      if (!response.ok) return;
      const { seq, activities } = await response.json();
      if (seq < lastSeq) lastSeq = -1; // The Hub restarted.
      activities.forEach(receive);
      lastSeq = Math.max(lastSeq, seq);
    } catch {
      // The preview reports a lost Hub elsewhere.
    } finally {
      polling = false;
    }
  };
  setInterval(poll, AGENT_POLL_MS);

  return {
    receive,
    reset() {
      clearTimeout(quietTimer);
      lastSeq = -1;
      thinking = paused = false;
      hide();
    },
    setLive(next) {
      live = next;
      if (next) lastSeq = -1;
    },
    /** SkyDive hands control to the person, or takes it back. */
    setPaused(next) {
      if (paused === next) return;
      paused = next;
      clearTimeout(quietTimer);
      if (next) {
        thinking = false;
        pointer.classList.remove('visible');
        show('paused', t().agent.paused);
      } else {
        hide();
      }
    },
  };
})();
