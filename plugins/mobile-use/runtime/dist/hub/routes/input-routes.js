                                                                 
                                                                 
import { parseAgentActivity } from '../agent-activity.js';
import { inputDriver, readJsonBody, sendJson,                      } from './context.js';

const MAX_KEY_EVENTS = 128;
const MAX_TEXT_LENGTH = 20_000;
// USB HID keyboard page: A (4) through Right GUI (231).
const FIRST_USAGE = 4;
const LAST_USAGE = 231;

function isPlatform(value         )                    {
  return value === 'ios' || value === 'watchos' || value === 'android';
}

function isDeviceId(value         )                  {
  return typeof value === 'string' && value.length > 0 && value.length <= 128;
}

function parseKeyEvents(raw         )                    {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_KEY_EVENTS) return null;
  const events             = [];
  for (const item of raw                                   ) {
    const usage = item?.usage;
    if (typeof usage !== 'number' || !Number.isInteger(usage) || usage < FIRST_USAGE || usage > LAST_USAGE) return null;
    if (typeof item?.down !== 'boolean') return null;
    events.push({ usage, down: item.down });
  }
  return events;
}

/** Presses wait for their turn and can be dropped while they wait. Releases always reach the device. */
async function sendKeys(
  ctx                 ,
  res                ,
  platform          ,
  deviceId        ,
  events                     ,
)                   {
  if (events.every(({ down }) => !down)) return ctx.releaseKeys(platform, deviceId, events);
  try {
    return (await inputDriver(ctx.drivers , platform, res).sendKeys?.(deviceId, events)) ?? false;
  } catch (error) {
    if (events.some(({ down }) => !down)) await ctx.releaseKeys(platform, deviceId, events);
    throw error;
  }
}

async function handleKeys(req                 , res                , ctx                 )                {
  const body = await readJsonBody                                                              (req);
  const events = parseKeyEvents(body.events);
  if (!isPlatform(body.platform) || !isDeviceId(body.deviceId) || !events) {
    sendJson(res, 400, { ok: false, error: 'platform, deviceId, and events[{usage, down}] are required.' });
    return;
  }
  const ok = await sendKeys(ctx, res, body.platform, body.deviceId, events);
  sendJson(res, ok ? 200 : 503, ok ? { ok: true } : { ok: false, error: 'Live keyboard unavailable.' });
}

async function handleText(req                 , res                , ctx                 )                {
  const body = await readJsonBody                                                            (req);
  const { platform, deviceId, text } = body;
  if (!isPlatform(platform) || !isDeviceId(deviceId) || typeof text !== 'string' || !text) {
    sendJson(res, 400, { ok: false, error: 'platform, deviceId, and text are required.' });
    return;
  }
  if (text.length > MAX_TEXT_LENGTH) {
    sendJson(res, 413, { ok: false, error: `Text is longer than ${MAX_TEXT_LENGTH} characters.` });
    return;
  }
  const driver = inputDriver(ctx.drivers , platform, res);
  if (driver.insertText) await driver.insertText(deviceId, text);
  else await driver.typeText(deviceId, text);
  sendJson(res, 200, { ok: true });
}

async function handleActivity(
  req                 ,
  res                ,
  url     ,
  ctx                 ,
)                {
  if (req.method === 'POST') {
    const activity = parseAgentActivity(await readJsonBody         (req));
    if (activity) ctx.activityFeed.publish(activity);
    sendJson(res, activity ? 200 : 400, activity ? { ok: true } : { ok: false, error: 'Invalid activity.' });
    return;
  }
  const platform = url.searchParams.get('platform');
  const deviceId = url.searchParams.get('device');
  const since = Number(url.searchParams.get('since') ?? ctx.activityFeed.lastSeq);
  if (!isPlatform(platform) || !isDeviceId(deviceId) || !Number.isFinite(since)) {
    sendJson(res, 400, { ok: false, error: 'platform and device are required.' });
    return;
  }
  sendJson(res, 200, {
    ok: true,
    seq: ctx.activityFeed.lastSeq,
    activities: ctx.activityFeed.since(since, platform, deviceId),
  });
}

export async function handleInputRoutes(
  req                 ,
  res                ,
  url     ,
  ctx                 ,
)                   {
  if (url.pathname === '/api/agent-activity' && (req.method === 'GET' || req.method === 'POST')) {
    await handleActivity(req, res, url, ctx);
    return true;
  }
  if (!ctx.drivers || req.method !== 'POST') return false;
  if (url.pathname === '/api/keys') {
    await handleKeys(req, res, ctx);
    return true;
  }
  if (url.pathname === '/api/text') {
    await handleText(req, res, ctx);
    return true;
  }
  return false;
}
