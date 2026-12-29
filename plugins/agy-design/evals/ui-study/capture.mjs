import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { RawCdpClient } from '../../runtime/dist/export/cdp.js';
import { check, digest, json, save } from '../visual/core.mjs';
import { verify } from './plan.mjs';
import { checkAttempt, local, seal } from './evidence.mjs';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const policy =
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'\">";

// Trusted local simulations only. Network restrictions are defense in depth.
export function offline(raw) {
  const html = raw
    .trim()
    .replace(/^```(?:html)?\s*/i, '')
    .replace(/\s*```$/, '');
  if (
    !/^<!doctype html>|^<html\b/i.test(html) ||
    !/<\/html>$/i.test(html) ||
    /<(?:form|iframe|object|embed|base)\b|<meta[^>]*http-equiv|\b(?:fetch|eval|open|sendBeacon|import)\s*\(|\b(?:location|XMLHttpRequest|WebSocket|localStorage|sessionStorage)\b|\b(?:href|src)\s*=\s*["']?(?:https?:|\/\/|file:|javascript:)/i.test(
      html,
    )
  )
    return null;
  return html.replace(/^(?:<!doctype html>\s*)?<html[^>]*>(?:\s*<head[^>]*>)?/i, (m) => m + policy);
}

// This function runs in the preview. Read the rendered UI independently of
// application state, including the actual element under each target.
function observe() {
  const visible = (e) =>
    !!e &&
    e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    e.getBoundingClientRect().width > 0 &&
    e.getBoundingClientRect().height > 0;
  const result = document.querySelector('#result');
  const buttons = ['a', 'b'].map((id) => {
    const el = document.getElementById(id);
    if (!el) return { usable: false };
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const x = r.left + r.width / 2,
      y = r.top + r.height / 2;
    return {
      label: el.innerText,
      pressed: el.getAttribute('aria-pressed'),
      focused: el === document.activeElement,
      usable: visible(el) && el.matches('button:enabled') && el.getAttribute('aria-disabled') !== 'true',
      x,
      y,
      width: r.width,
      height: r.height,
      hit: el.contains(document.elementFromPoint(x, y)),
      appearance: [
        cs.backgroundColor,
        cs.color,
        cs.transform,
        cs.scale,
        cs.translate,
        cs.boxShadow,
        cs.outlineStyle,
      ],
    };
  });
  return {
    buttons,
    visible: visible(result),
    text: visible(result) ? result.innerText.slice(0, 4096) : '',
    overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
    bottom: result ? Math.round(result.getBoundingClientRect().bottom) : null,
    running: document.getAnimations().filter((a) => a.playState === 'running').length,
  };
}

export async function capture(plan, root, id) {
  verify(plan);
  const job = plan.jobs.find((j) => j.id === id);
  check(job, 'Unknown job');
  const task = plan.tasks.find((t) => t.id === job.task);
  const dir = local(join(root, id), true);
  check(!existsSync(join(dir, 'evidence.json')), 'Frozen trial');
  const attempt = json(local(join(dir, 'attempt.json')));
  checkAttempt(plan, job, attempt);
  check(attempt.status === 'returned', 'No generation');
  const raw = readFileSync(local(join(dir, 'raw.txt')));
  const build = digest(raw);
  const page = offline(raw.toString());
  if (!page) return seal(dir, attempt, { status: 'invalid', build });
  const [width, height] = task.viewport;
  const client = new RawCdpClient({ width, height, timeoutMs: 18000 });
  const samples = {},
    frames = {},
    exceptions = [];
  const inspect = () => client.evaluate('(' + observe.toString() + ')()');
  const frame = async (name) => {
    const bytes = await client.screenshot();
    save(join(dir, name + '.png'), bytes);
    frames[name] = digest(bytes);
  };
  const pointer = (type, p) =>
    client.send('Input.dispatchMouseEvent', {
      type,
      x: p.x,
      y: p.y,
      button: type === 'mouseMoved' ? 'none' : 'left',
      buttons: type === 'mousePressed' ? 1 : 0,
      clickCount: type === 'mouseMoved' ? 0 : 1,
    });
  const target = async (index) => {
    const key = index ? 'b' : 'a';
    await client.evaluate(
      'document.getElementById("' + key + '")?.scrollIntoView({block:"nearest",behavior:"instant"})',
    );
    return (await inspect()).buttons[index];
  };
  const click = async (index) => {
    const b = await target(index);
    if (b.hit) {
      await pointer('mousePressed', b);
      await pointer('mouseReleased', b);
    }
    return !!b.hit;
  };
  const key = async (name, n) => {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await client.send('Input.dispatchKeyEvent', {
        type,
        key: name === 'Space' ? ' ' : name,
        code: name,
        windowsVirtualKeyCode: n,
      });
    }
  };
  try {
    await client.launch();
    await client.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await client.send('Network.enable');
    await client.send('Network.setBlockedURLs', { urls: ['*'] });
    client.on('Runtime.exceptionThrown', (e) => exceptions.push(e.exceptionDetails?.text || 'exception'));
    await client.setContent(page);
    await wait(550);
    samples.start = await inspect();
    await frame('start');
    const b = await target(1);
    if (b.hit) {
      await pointer('mouseMoved', b);
      await wait(170);
      samples.hover = await inspect();
      await pointer('mousePressed', b);
    }
    await wait(95);
    samples.held = await inspect();
    await frame('held');
    if (b.hit) await pointer('mouseReleased', b);
    const start = performance.now();
    await wait(120);
    samples.middle = await inspect();
    const middleMs = Math.round(performance.now() - start);
    await frame('middle');
    await wait(Math.max(0, 800 - performance.now() + start));
    samples.changed = { ...(await inspect()), reached: !!b.hit };
    await frame('changed');
    const restored = await click(0);
    await wait(800);
    samples.restored = { ...(await inspect()), reached: restored };
    await frame('restored');
    const forward = await click(1);
    await wait(70);
    samples.reversing = await inspect();
    const reverse = await click(0);
    await wait(800);
    samples.reversed = { ...(await inspect()), reached: forward && reverse };
    await client.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    let reachedByTab = false;
    for (let i = 0; i < 8; i++) {
      await key('Tab', 9);
      if ((await inspect()).buttons[1].focused) {
        reachedByTab = true;
        break;
      }
    }
    if (reachedByTab) await key('Space', 32);
    await wait(80);
    samples.reduced = await inspect();
    await wait(720);
    samples.keyboard = { ...(await inspect()), reachedByTab };
    await client.setViewport(...task.narrow);
    await wait(340);
    samples.compact = await inspect();
    const reset = await click(0);
    await wait(180);
    const compact = await click(1);
    await wait(520);
    samples.narrow = { ...(await inspect()), reached: reset && compact };
    await frame('narrow');
    seal(dir, attempt, { build, frames, samples, exceptions, middleMs, status: 'replayed' });
  } finally {
    await client.close();
  }
}
