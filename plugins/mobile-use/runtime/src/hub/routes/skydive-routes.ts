import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Platform } from '../../drivers/types.ts';
import type { KeyPatch } from '../../skydive/credentials.ts';
import { probeSkyDiveModel } from '../../skydive/providers.ts';
import {
  openSseStream,
  readJsonBody,
  sendJson,
  writeSseEvent,
  type HubRouteContext,
} from './context.ts';

export async function handleSkyDiveRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: HubRouteContext,
): Promise<boolean> {
  const { pathname } = url;

  if (pathname === '/api/skydive/status' && req.method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      session: ctx.skydiveEngine.getSnapshot(),
      config: await ctx.credentials.status(),
    });
    return true;
  }

  if (pathname === '/api/skydive/events' && req.method === 'GET') {
    if (ctx.getEventClients() >= 1) {
      res.writeHead(204);
      res.end();
      return true;
    }
    ctx.incrementEventClients();
    res.once('close', () => {
      ctx.decrementEventClients();
    });
    openSseStream(res);
    writeSseEvent(res, 'snapshot', ctx.skydiveEngine.getSnapshot());
    const unsub = ctx.skydiveEngine.subscribe((event) => {
      writeSseEvent(res, event.kind, event);
    });
    const pingTimer = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 15_000);
    req.on('close', () => {
      clearInterval(pingTimer);
      unsub();
    });
    return true;
  }

  if (pathname === '/api/skydive/credential-status' && req.method === 'POST') {
    const patch = await readJsonBody<KeyPatch>(req);
    sendJson(res, 200, { ok: true, config: await ctx.credentials.status(patch) });
    return true;
  }

  if (pathname === '/api/skydive/probe' && req.method === 'POST') {
    const patch = await readJsonBody<KeyPatch>(req);
    const config = await ctx.credentials.resolve(patch);
    if (!config.apiKey) {
      sendJson(res, 400, { ok: false, error: 'Enter a key for this endpoint first.' });
      return true;
    }
    try {
      sendJson(res, 200, { ok: true, ...(await probeSkyDiveModel(config)) });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Connection failed';
      sendJson(res, 502, { ok: false, error: message.replaceAll(config.apiKey, '****') });
    }
    return true;
  }

  if (pathname === '/api/skydive/config' && req.method === 'POST') {
    const body = await readJsonBody<KeyPatch>(req);
    if (body.clearApiKey && ['connecting', 'running', 'paused'].includes(ctx.skydiveEngine.getSnapshot().status)) {
      sendJson(res, 409, { ok: false, error: 'Stop the active task before deleting a credential.' });
      return true;
    }
    sendJson(res, 200, { ok: true, config: await ctx.credentials.save(body) });
    return true;
  }

  if (pathname === '/api/skydive/start' && req.method === 'POST') {
    const body = await readJsonBody<{
      platform?: Platform;
      deviceId?: string;
      goal?: string;
      steps?: string[];
      stopCondition?: string;
      guardrails?: string[];
      maxActions?: number;
      timeoutSec?: number;
      config?: KeyPatch;
    }>(req);
    if (!body.platform || !body.deviceId || !body.goal?.trim()) {
      sendJson(res, 400, { ok: false, error: 'platform, deviceId, and goal are required.' });
      return true;
    }
    const merged = await ctx.credentials.resolve(body.config);
    if (!merged.apiKey) {
      sendJson(res, 400, {
        ok: false,
        error: 'This endpoint needs its own API key. For keyless tests use MCP agent mode.',
      });
      return true;
    }
    if (['connecting', 'running', 'paused'].includes(ctx.skydiveEngine.getSnapshot().status)) {
      sendJson(res, 409, { ok: false, error: 'Stop the active SkyDive session first.' });
      return true;
    }

    const session = await ctx.skydiveEngine.start({
      platform: body.platform,
      deviceId: body.deviceId,
      goal: body.goal,
      steps: body.steps,
      stopCondition: body.stopCondition,
      guardrails: body.guardrails,
      maxActions: body.maxActions,
      timeoutSec: body.timeoutSec,
      config: merged,
    });
    sendJson(res, 200, { ok: true, session, config: await ctx.credentials.status(body.config) });
    return true;
  }

  if (pathname === '/api/skydive/steer' && req.method === 'POST') {
    const body = await readJsonBody<{ text?: string }>(req);
    if (!body.text?.trim()) {
      sendJson(res, 400, { ok: false, error: 'text is required.' });
      return true;
    }
    const accepted = ctx.skydiveEngine.steer(body.text);
    sendJson(res, accepted ? 200 : 409, {
      ok: accepted,
      session: ctx.skydiveEngine.getSnapshot(),
      ...(accepted ? {} : { error: 'SkyDive session is not running.' }),
    });
    return true;
  }

  if (pathname === '/api/skydive/pause' && req.method === 'POST') {
    const body = await readJsonBody<{ reason?: string }>(req);
    sendJson(res, 200, { ok: true, session: ctx.skydiveEngine.pause(body.reason) });
    return true;
  }

  if (pathname === '/api/skydive/resume' && req.method === 'POST') {
    sendJson(res, 200, { ok: true, session: ctx.skydiveEngine.resume() });
    return true;
  }

  if (pathname === '/api/skydive/stop' && req.method === 'POST') {
    const { sessionId } = await readJsonBody<{ sessionId?: string }>(req);
    if (sessionId && sessionId !== ctx.skydiveEngine.getSnapshot().sessionId) {
      sendJson(res, 409, { ok: false, error: 'SkyDive session replaced.' });
      return true;
    }
    sendJson(res, 200, { ok: true, session: ctx.skydiveEngine.stop() });
    return true;
  }

  return false;
}
