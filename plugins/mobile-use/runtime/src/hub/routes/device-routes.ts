import type { IncomingMessage, ServerResponse } from 'node:http';
import { isProcessAlive } from '../../config/state.ts';
import type { AppearanceMode, MobileKey, NormalizedPoint, Platform } from '../../drivers/types.ts';
import { sleep } from '../../utils/exec.ts';
import { sampleResources } from '../resources.ts';
import { TOUCH_PHASES, type TouchPhase } from '../touch-gestures.ts';
import { closedSignal, inputDriver, readJsonBody, sendJson, type HubRouteContext } from './context.ts';

export async function handleDeviceRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: HubRouteContext,
): Promise<boolean> {
  if (!ctx.drivers) return false;
  const { pathname } = url;

  if (pathname === '/api/simulators/retain') {
    if (req.method !== 'POST' || req.headers.origin !== ctx.getBaseUrl() || req.headers['x-mobile-use'] !== 'retain') {
      sendJson(res, 403, { ok: false });
      return true;
    }
    const body = await readJsonBody<{ platform: Platform; id: string; held: boolean }>(req);
    const ok = typeof body.held === 'boolean' && ctx.lifecycle?.retain(body.platform + ':' + body.id, body.held);
    sendJson(res, ok ? 200 : 409, { ok: Boolean(ok) });
    return true;
  }

  if (pathname === '/api/simulators/shutdown') {
    if (
      req.method !== 'POST' ||
      req.headers.origin !== ctx.getBaseUrl() ||
      req.headers['x-mobile-use'] !== 'shutdown'
    ) {
      sendJson(res, 403, { ok: false });
      return true;
    }
    const { platform, id, bulk } = await readJsonBody<{ platform: Platform; id: string; bulk?: boolean }>(req);
    const driver = ctx.drivers.listPlatforms().includes(platform) && ctx.drivers.get(platform);
    const device =
      driver &&
      (await driver.listDevices()).find(
        (d) => d.platform === platform && d.id === id && d.isSimulator && d.state === 'booted',
      );
    if (!driver || !driver.shutdownDevice || !device) {
      sendJson(res, 409, { ok: false });
      return true;
    }
    const processes = (await sampleResources([device]))[0]?.usage?.processes;
    if (bulk && !(await ctx.lifecycle?.canBulkStop(device))) {
      sendJson(res, 409, { ok: false, error: 'Device is protected or its ownership changed.' });
      return true;
    }
    const session = ctx.skydiveEngine.getSnapshot();
    if (session.platform === platform && session.deviceId === id) ctx.skydiveEngine.stop();
    ctx.webrtcManager.stopDevice(platform, id);
    ctx.streamHub.stopDevice(platform, id);
    ctx.videoHub.stopDevice(platform, id);
    await driver.shutdownDevice(id);
    for (let i = 0; i < 12; i++) {
      const current = (await driver.listDevices()).find((d) => d.id === id);
      if ((!current || current.state === 'shutdown') && !processes?.some((p) => isProcessAlive(p.pid))) {
        ctx.lifecycle?.forget(device);
        sendJson(res, 200, { ok: true, processesVerified: Boolean(processes) });
        return true;
      }
      await sleep(500);
    }
    sendJson(res, 504, { ok: false });
    return true;
  }

  if (pathname === '/api/simulators' || pathname === '/api/devices') {
    const results = await Promise.allSettled(
      ctx.drivers.listPlatforms().map((p) => ctx.drivers!.get(p).listDevices()),
    );
    const devices = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
    if (pathname === '/api/simulators') {
      const running = devices.filter(d => d.isSimulator && d.state === 'booted');
      const [rows, states] = await Promise.all([sampleResources(running), ctx.lifecycle?.describe(running)]);
      sendJson(res, 200, {
        ok: true,
        devices: rows.map(d => ({ ...d, lifecycle: states?.get(d.platform + ':' + d.id) })),
        unavailable: ctx.drivers.listPlatforms().filter((_, i) => results[i]?.status === 'rejected'),
      });
      return true;
    }
    sendJson(res, 200, { ok: true, devices });
    return true;
  }

  if (pathname === '/api/touch' && req.method === 'POST') {
    const body = await readJsonBody<{
      platform?: Platform;
      deviceId?: string;
      gestureId?: string;
      phase?: TouchPhase;
      x?: number;
      y?: number;
    }>(req);
    if (
      (body.platform !== 'ios' && body.platform !== 'watchos' && body.platform !== 'android') ||
      !body.deviceId ||
      !body.phase ||
      !TOUCH_PHASES.includes(body.phase) ||
      typeof body.x !== 'number' ||
      typeof body.y !== 'number'
    ) {
      sendJson(res, 400, { ok: false, error: 'platform, deviceId, phase, x, and y are required.' });
      return true;
    }
    const { deviceId, phase } = body;
    const driver = ctx.drivers.get(body.platform) as unknown as {
      sendTouch?: (id: string, phase: TouchPhase, point: NormalizedPoint) => Promise<boolean>;
    };
    const ok = await ctx.touches.handle(
      { deviceId, gestureId: String(body.gestureId ?? ''), phase, point: { x: body.x, y: body.y } },
      async (nextPhase, point) => (await driver.sendTouch?.(deviceId, nextPhase, point)) ?? false,
      closedSignal(res),
    );
    sendJson(res, ok ? 200 : 503, ok ? { ok: true } : { ok: false, error: 'Live touch unavailable.' });
    return true;
  }

  if (pathname === '/api/tap' && req.method === 'POST') {
    const body = await readJsonBody<{ platform?: Platform; deviceId?: string; x?: number; y?: number }>(req);
    if (!body.platform || !body.deviceId || typeof body.x !== 'number' || typeof body.y !== 'number') {
      sendJson(res, 400, { ok: false, error: 'platform, deviceId, x, and y are required.' });
      return true;
    }
    await inputDriver(ctx.drivers, body.platform, res).tapPoint(body.deviceId, { x: body.x, y: body.y });
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (pathname === '/api/swipe' && req.method === 'POST') {
    const body = await readJsonBody<{
      platform?: Platform;
      deviceId?: string;
      from?: { x: number; y: number };
      to?: { x: number; y: number };
      durationMs?: number;
    }>(req);
    if (
      !body.platform ||
      !body.deviceId ||
      !body.from ||
      !body.to ||
      typeof body.from.x !== 'number' ||
      typeof body.from.y !== 'number' ||
      typeof body.to.x !== 'number' ||
      typeof body.to.y !== 'number'
    ) {
      sendJson(res, 400, { ok: false, error: 'platform, deviceId, from, and to are required.' });
      return true;
    }
    const driver = inputDriver(ctx.drivers, body.platform, res);
    const isIosBottomHomeSwipe =
      body.platform === 'ios' &&
      body.from.y >= 0.94 &&
      body.from.y - body.to.y >= 0.14 &&
      Math.abs(body.to.x - body.from.x) < 0.25;
    if (isIosBottomHomeSwipe) {
      await driver.pressKey(body.deviceId, 'home');
    } else {
      await driver.swipe(body.deviceId, {
        from: body.from,
        to: body.to,
        durationMs: body.durationMs ?? 280,
      });
    }
    sendJson(res, 200, { ok: true, homeGesture: isIosBottomHomeSwipe });
    return true;
  }

  if (pathname === '/api/duo/posture' && req.method === 'POST') {
    const body = await readJsonBody<{ deviceId?: string; posture?: string }>(req);
    const { deviceId, posture } = body;
    if (!deviceId || (posture !== undefined && posture !== 'folded' && posture !== 'unfolded')) {
      sendJson(res, 400, { ok: false, error: 'deviceId is required. posture is "folded" or "unfolded".' });
      return true;
    }
    const moved = (await inputDriver(ctx.drivers, 'ios', res).setDuoPosture?.(deviceId, posture)) ?? false;
    if (moved) sendJson(res, 200, { ok: true });
    else sendJson(res, 409, { ok: false, error: 'This simulator cannot be folded from here.' });
    return true;
  }

  if (pathname === '/api/key' && req.method === 'POST') {
    const body = await readJsonBody<{
      platform?: Platform;
      deviceId?: string;
      key?: MobileKey;
      appearance?: AppearanceMode;
    }>(req);
    if (!body.platform || !body.deviceId) {
      sendJson(res, 400, { ok: false, error: 'platform and deviceId are required.' });
      return true;
    }
    const detail = await inputDriver(ctx.drivers, body.platform, res).pressKey(body.deviceId, body.key, body.appearance);
    sendJson(res, 200, { ok: true, detail });
    return true;
  }

  if (pathname === '/api/scenario' && req.method === 'POST') {
    const body = await readJsonBody<{ platform?: Platform; deviceId?: string; deepLink?: string }>(req);
    if (!body.platform || !body.deviceId || !body.deepLink) {
      sendJson(res, 400, { ok: false, error: 'platform, deviceId, and deepLink are required.' });
      return true;
    }
    const result = await inputDriver(ctx.drivers, body.platform, res).appAction(body.deviceId, {
      action: 'open_url',
      target: body.deepLink,
    });
    sendJson(res, 200, { ok: true, result });
    return true;
  }

  return false;
}
