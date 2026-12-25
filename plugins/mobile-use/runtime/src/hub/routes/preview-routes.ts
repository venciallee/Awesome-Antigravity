import {
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { connect as netConnect, type Socket } from 'node:net';
import type { Platform } from '../../drivers/types.ts';
import { attachMjpegHttpStream, serveSnapshotHttp } from '../stream-hub.ts';
import { attachVideoHttpStream, VIDEO_PACKET } from '../video-hub.ts';
import { validateLocalSignalingRequest } from '../webrtc.ts';
import { readJsonBody, sendJson, type HubRouteContext } from './context.ts';

function proxyHttp(
  req: IncomingMessage,
  res: ServerResponse,
  upstream: { host: string; port: number },
  strippedPath: string,
): void {
  const proxyReq = httpRequest(
    {
      hostname: upstream.host,
      port: upstream.port,
      path: strippedPath || '/',
      method: req.method,
      headers: {
        ...req.headers,
        host: `${upstream.host}:${upstream.port}`,
      },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      sendJson(res, 502, {
        ok: false,
        error: `Upstream stream proxy unavailable: ${err.message}`,
      });
    }
  });

  // Also runs after a normal response, where destroying the finished request does nothing.
  res.on('close', () => proxyReq.destroy());

  req.pipe(proxyReq);
}

export function proxyWebSocket(
  req: IncomingMessage,
  clientSocket: Socket,
  head: Buffer,
  upstream: { host: string; port: number },
  strippedPath: string,
): void {
  const upstreamSocket = netConnect(upstream.port, upstream.host, () => {
    const headers: string[] = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i];
      const value = req.rawHeaders[i + 1] ?? '';
      if (!name) continue;
      if (name.toLowerCase() === 'host') {
        headers.push(`Host: ${upstream.host}:${upstream.port}`);
      } else {
        headers.push(`${name}: ${value}`);
      }
    }
    const rawRequest =
      `${req.method ?? 'GET'} ${strippedPath || '/'} HTTP/${req.httpVersion}\r\n` +
      `${headers.join('\r\n')}\r\n\r\n`;
    upstreamSocket.write(rawRequest);
    if (head.length > 0) {
      upstreamSocket.write(head);
    }
    upstreamSocket.pipe(clientSocket);
    clientSocket.pipe(upstreamSocket);
  });

  upstreamSocket.on('error', () => {
    clientSocket.destroy();
  });
  clientSocket.on('error', () => {
    upstreamSocket.destroy();
  });
  clientSocket.on('close', () => {
    upstreamSocket.destroy();
  });
}

const MAX_VIDEO_CLIENTS = 4;

/** Native H.264 for one viewer, with agent activity on the same connection. */
async function serveVideo(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: HubRouteContext,
): Promise<void> {
  const platform = url.searchParams.get('platform');
  const deviceId = url.searchParams.get('device');
  if ((platform !== 'ios' && platform !== 'watchos' && platform !== 'android') || !deviceId) {
    sendJson(res, 400, { ok: false, error: 'Live video requires a platform and device.' });
    return;
  }
  if (ctx.getVideoClients() >= MAX_VIDEO_CLIENTS) {
    sendJson(res, 429, { ok: false, error: 'Preview streams busy. Use snapshot polling.' });
    return;
  }
  ctx.lifecycle?.touch(deviceId, true);
  void ctx.skydiveEngine.warmUiTree(platform, deviceId);
  ctx.incrementVideoClients();
  res.once('close', () => ctx.decrementVideoClients());
  const served = await attachVideoHttpStream(ctx.videoHub, platform, deviceId, req, res, (write) =>
    ctx.activityFeed.subscribe((activity) => {
      if (activity.platform !== platform || activity.deviceId !== deviceId) return;
      write(VIDEO_PACKET.activity, Buffer.from(JSON.stringify(activity)));
    }));
  if (!served) sendJson(res, 503, { ok: false, error: 'Native video unavailable.' });
}

export async function handlePreviewRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: HubRouteContext,
): Promise<boolean> {
  const { pathname } = url;

  // Same-origin reverse proxy for /ios/* and /android/*
  if (pathname === '/ios' || pathname.startsWith('/ios/')) {
    const upstream = ctx.upstreams.ios;
    if (!upstream) {
      sendJson(res, 503, {
        ok: false,
        error: 'No serve-sim stream upstream configured. Preview UI will use live screenshot polling.',
      });
      return true;
    }
    const stripped = pathname.slice('/ios'.length) || '/';
    proxyHttp(req, res, upstream, `${stripped}${url.search}`);
    return true;
  }

  if (pathname === '/android' || pathname.startsWith('/android/')) {
    const upstream = ctx.upstreams.android;
    if (!upstream) {
      sendJson(res, 503, {
        ok: false,
        error: 'No ws-scrcpy stream upstream configured. Preview UI will use live screenshot polling.',
      });
      return true;
    }
    const stripped = pathname.slice('/android'.length) || '/';
    proxyHttp(req, res, upstream, `${stripped}${url.search}`);
    return true;
  }

  if (pathname === '/api/stream/h264' && ctx.drivers) {
    await serveVideo(req, res, url, ctx);
    return true;
  }

  if (pathname === '/api/stream' && ctx.drivers) {
    const platform = url.searchParams.get('platform') as Platform | null;
    const deviceId = url.searchParams.get('device');
    if ((platform !== 'ios' && platform !== 'watchos' && platform !== 'android') || !deviceId) {
      sendJson(res, 400, { ok: false, error: 'Live MJPEG stream requires a simulator and device.' });
      return true;
    }
    if (ctx.getVideoClients() >= MAX_VIDEO_CLIENTS) {
      sendJson(res, 429, { ok: false, error: 'Preview streams busy. Use snapshot polling.' });
      return true;
    }
    ctx.lifecycle?.touch(deviceId, true);
    void ctx.skydiveEngine.warmUiTree(platform, deviceId);
    ctx.incrementVideoClients();
    res.once('close', () => {
      ctx.decrementVideoClients();
    });
    await attachMjpegHttpStream(ctx.streamHub, platform, deviceId, req, res);
    return true;
  }

  if (pathname === '/api/webrtc/status' && req.method === 'GET') {
    const check = validateLocalSignalingRequest(req, ctx.getActualPort(), { requireOrigin: false });
    if (!check.ok) {
      sendJson(res, check.status, { ok: false, error: check.error });
      return true;
    }
    sendJson(res, 200, { ok: true, ...(await ctx.webrtcManager.getStatus()) });
    return true;
  }

  if (pathname === '/api/webrtc/offer' && req.method === 'POST' && ctx.drivers) {
    const check = validateLocalSignalingRequest(req, ctx.getActualPort(), { requireOrigin: true });
    if (!check.ok) {
      sendJson(res, check.status, { ok: false, error: check.error, fallback: 'mjpeg' });
      return true;
    }
    const body = await readJsonBody<{
      platform?: Platform;
      deviceId?: string;
      sdp?: string;
      type?: 'offer';
      clientId?: string;
    }>(req);
    if (
      (body.platform !== 'ios' && body.platform !== 'watchos' && body.platform !== 'android') ||
      !body.deviceId ||
      !body.sdp
    ) {
      sendJson(res, 400, {
        ok: false,
        error: 'platform, deviceId, and sdp are required.',
        fallback: 'mjpeg',
      });
      return true;
    }
    void ctx.skydiveEngine.warmUiTree(body.platform, body.deviceId);
    const result = await ctx.webrtcManager.createOfferAnswer({
      platform: body.platform,
      deviceId: body.deviceId,
      sdp: body.sdp,
      type: body.type ?? 'offer',
      clientId: body.clientId,
    });
    sendJson(res, result.ok ? 200 : result.status, result);
    return true;
  }

  if (pathname === '/api/webrtc/close' && req.method === 'POST') {
    const check = validateLocalSignalingRequest(req, ctx.getActualPort(), { requireOrigin: true });
    if (!check.ok) {
      sendJson(res, check.status, { ok: false, error: check.error });
      return true;
    }
    const body = await readJsonBody<{ sessionId?: string; clientId?: string }>(req);
    let closed = false;
    if (body.sessionId) {
      closed = ctx.webrtcManager.closeSession(body.sessionId, 'Client closed') || closed;
    }
    if (body.clientId) {
      closed = ctx.webrtcManager.closeSessionsByClient(body.clientId, 'Client closed') > 0 || closed;
    }
    sendJson(res, 200, { ok: true, closed });
    return true;
  }

  if (pathname === '/api/snapshot' && ctx.drivers) {
    const platform = url.searchParams.get('platform') as Platform | null;
    const deviceId = url.searchParams.get('device');
    if (!platform || !deviceId || (platform !== 'ios' && platform !== 'watchos' && platform !== 'android')) {
      sendJson(res, 400, { ok: false, error: 'Missing platform or device query parameter.' });
      return true;
    }
    ctx.lifecycle?.touch(deviceId, true);
    await serveSnapshotHttp(ctx.streamHub, ctx.drivers, platform, deviceId, url, res);
    return true;
  }

  if (pathname === '/api/serve-sim/ensure' && req.method === 'POST' && ctx.drivers) {
    const body = await readJsonBody<{ deviceId?: string }>(req);
    if (!body.deviceId) {
      sendJson(res, 400, { ok: false, error: 'deviceId is required.' });
      return true;
    }
    void ctx.skydiveEngine.warmUiTree('ios', body.deviceId);
    ctx.videoHub.warm('ios', body.deviceId);
    const iosDriver = ctx.drivers.get('ios') as unknown as {
      ensureServeSim?: (id: string) => Promise<{ host: string; port: number; url: string } | null>;
    };
    const endpoint = iosDriver.ensureServeSim ? await iosDriver.ensureServeSim(body.deviceId) : null;
    if (endpoint) {
      ctx.upstreams.ios = { host: endpoint.host, port: endpoint.port };
      sendJson(res, 200, { ok: true, available: true, url: endpoint.url, port: endpoint.port });
    } else {
      sendJson(res, 200, { ok: true, available: false });
    }
    return true;
  }

  return false;
}
