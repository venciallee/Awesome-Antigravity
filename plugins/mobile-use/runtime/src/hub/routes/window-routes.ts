import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Platform } from '../../drivers/types.ts';
import { isWindowRequest } from '../access.ts';
import { InputQueueError } from '../input-queue.ts';
import { parseInputSteps } from '../input-steps.ts';
import { matchesTarget, parseWindowId, parseWindowInfo, type PreviewTarget } from '../leases.ts';
import { BodyTooLargeError, closedSignal, readJsonBody, sendJson, type HubRouteContext } from './context.ts';

/** Input that is already running, such as a long swipe, gets this long before an upgrade is put off. */
const HANDOVER_DRAIN_MS = 5000;

type WindowRoute = (req: IncomingMessage, res: ServerResponse, ctx: HubRouteContext) => Promise<void>;

function badRequest(res: ServerResponse, error: unknown): void {
  sendJson(res, 400, { ok: false, code: 'INVALID_INPUT', error: error instanceof Error ? error.message : String(error) });
}

async function parseBody<T>(
  req: IncomingMessage,
  res: ServerResponse,
  parse: (body: Record<string, unknown>) => T,
): Promise<T | null> {
  try {
    return parse(await readJsonBody<Record<string, unknown>>(req));
  } catch (error) {
    if (error instanceof BodyTooLargeError) throw error;
    badRequest(res, error);
    return null;
  }
}

const joinHub: WindowRoute = async (req, res, ctx) => {
  const info = await parseBody(req, res, parseWindowInfo);
  if (!info) return;
  if (ctx.isStopping()) {
    sendJson(res, 503, { ok: false, code: 'HUB_REPLACED', error: 'The Preview Hub is stopping.' });
    return;
  }
  for (const target of [...info.previews, ...(info.work ?? [])]) ctx.lifecycle?.touch(target.deviceId);
  ctx.leases.open(info, res);
};

const updateLease: WindowRoute = async (req, res, ctx) => {
  const info = await parseBody(req, res, parseWindowInfo);
  if (!info) return;
  const previous = ctx.leases.work(info.windowId);
  const previews = ctx.leases.previews(info.windowId);
  const ok = ctx.leases.update(info);
  if (ok) {
    for (const target of [...previous, ...(info.work ?? [])]) ctx.lifecycle?.touch(target.deviceId);
    for (const target of info.previews) {
      if (!previews.some(p => matchesTarget(p, target))) ctx.lifecycle?.touch(target.deviceId);
    }
  }
  sendJson(res, ok ? 200 : 404, ok ? { ok } : { ok, error: 'This window has no lease.' });
};

/** Stops the streams of devices that match a filter, except those that another window is previewing. */
function stopStreams(ctx: HubRouteContext, windowId: string, filters: readonly Partial<PreviewTarget>[]): PreviewTarget[] {
  const active = new Set([...ctx.streamHub.getActiveStreamKeys(), ...ctx.videoHub.getActiveStreamKeys()]);
  const targets = [...active].map((key): PreviewTarget => {
    const separator = key.indexOf(':');
    return { platform: key.slice(0, separator) as Platform, deviceId: key.slice(separator + 1) };
  });
  const unused = targets.filter((target) =>
    filters.some((filter) => matchesTarget(target, filter)) && !ctx.leases.isPreviewedByOthers(windowId, target));
  for (const { platform, deviceId } of unused) {
    ctx.webrtcManager.stopDevice(platform, deviceId);
    ctx.streamHub.stopDevice(platform, deviceId);
    ctx.videoHub.stopDevice(platform, deviceId);
  }
  return unused;
}

const releaseLease: WindowRoute = async (req, res, ctx) => {
  const request = await parseBody(req, res, (body) => ({
    windowId: parseWindowId(body.windowId),
    keepWork: body.keepWork === true,
    platform: typeof body.platform === 'string' ? (body.platform as Platform) : undefined,
    deviceId: typeof body.deviceId === 'string' ? body.deviceId : undefined,
  }));
  if (!request) return;
  const { windowId, platform, deviceId } = request;
  const otherWindows = ctx.leases.countOthers(windowId);
  if (platform || deviceId) {
    const stoppedStreams = stopStreams(ctx, windowId, [{ platform, deviceId }]);
    sendJson(res, 200, { ok: true, hubStopped: false, otherWindows, stoppedStreams });
    return;
  }
  const stoppedStreams = stopStreams(ctx, windowId, ctx.leases.previews(windowId));
  if (request.keepWork && ctx.leases.work(windowId).length) {
    sendJson(res, 200, { ok: true, hubStopped: false, otherWindows, stoppedStreams });
    return;
  }
  ctx.leases.release(windowId);
  const hubStopped = otherWindows === 0 && ctx.canStop && !ctx.hasActiveSetup() && !ctx.lifecycle?.pending;
  if (hubStopped) ctx.stopAfter(res, 'unused');
  sendJson(res, 200, { ok: true, hubStopped, otherWindows, stoppedStreams });
};

const runInput: WindowRoute = async (req, res, ctx) => {
  const request = await parseBody(req, res, (body) => {
    const { platform, deviceId } = body;
    if (typeof platform !== 'string' || !ctx.drivers?.listPlatforms().includes(platform as Platform)) {
      throw new Error('platform is missing or unknown.');
    }
    if (typeof deviceId !== 'string' || !deviceId) throw new Error('deviceId is required.');
    return { platform: platform as Platform, deviceId, steps: parseInputSteps(body.steps) };
  });
  if (!request) return;
  try {
    const results = await ctx.runInput(request.platform, request.deviceId, request.steps, closedSignal(res));
    sendJson(res, 200, { ok: true, results });
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    sendJson(res, error instanceof InputQueueError ? 503 : 500, {
      ok: false,
      ...(typeof code === 'string' ? { code } : {}),
      error: error instanceof Error ? error.message : String(error),
    });
  }
};

/** A newer Hub asks for the port. Work that it could not continue keeps this one running. */
const handOver: WindowRoute = async (req, res, ctx) => {
  const version = await parseBody(req, res, (body) => Number(body.apiVersion));
  if (version === null) return;
  if (!(version > ctx.apiVersion)) {
    sendJson(res, 409, { ok: false, code: 'NOT_NEWER', error: 'Only a newer Preview Hub can take over.' });
    return;
  }
  const drained = ctx.canStop && !ctx.hasActiveWork() && (await ctx.inputQueue.drain(HANDOVER_DRAIN_MS));
  if (!drained || ctx.isStopping() || ctx.hasActiveWork()) {
    if (drained && !ctx.isStopping()) ctx.inputQueue.resume();
    sendJson(res, 409, { ok: false, code: 'HUB_BUSY', error: 'The Preview Hub is busy.' });
    return;
  }
  ctx.leases.announce('replacing');
  ctx.inputQueue.close();
  ctx.stopAfter(res, 'handover');
  sendJson(res, 200, { ok: true });
};

const bootSimulator: WindowRoute = async (req, res, ctx) => {
  const body = await readJsonBody<Record<string, unknown>>(req);
  const windowId = parseWindowId(body.windowId);
  const platform = body.platform as Platform;
  if (!ctx.lifecycle || !ctx.drivers?.listPlatforms().includes(platform) || !ctx.leases.has(windowId)) {
    sendJson(res, 409, { ok: false, error: 'Boot requires a connected window and a supported platform.' });
    return;
  }
  const device = await ctx.lifecycle.boot(platform,
    typeof body.selector === 'string' ? body.selector : undefined,
    typeof body.waitSec === 'number' ? body.waitSec : undefined, {
      windowId, agent: typeof body.agent === 'string' ? body.agent : 'MCP',
      task: typeof body.task === 'string' ? body.task : 'mobile_boot',
      project: typeof body.project === 'string' ? body.project : ctx.leases.projectRoot(windowId),
    });
  sendJson(res, 200, { ok: true, device });
};

const ROUTES: Readonly<Record<string, WindowRoute>> = {
  '/api/simulators/boot': bootSimulator,
  '/api/lease': joinHub,
  '/api/lease/update': updateLease,
  '/api/lease/release': releaseLease,
  '/api/input': runInput,
  '/api/handover': handOver,
};

export function isWindowRoute(pathname: string): boolean {
  return Object.hasOwn(ROUTES, pathname);
}

/** What MCP servers use. The preview page has its own routes. */
export async function handleWindowRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: HubRouteContext,
): Promise<boolean> {
  const route = isWindowRoute(url.pathname) ? ROUTES[url.pathname] : undefined;
  if (!route || req.method !== 'POST') return false;
  if (!isWindowRequest(req.headers.authorization, ctx.getActualPort())) {
    sendJson(res, 403, { ok: false, code: 'NOT_A_WINDOW', error: 'Only Mobile Use windows of the same user can do this.' });
    return true;
  }
  await route(req, res, ctx);
  return true;
}
