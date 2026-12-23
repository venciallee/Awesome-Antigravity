                                                      
import { readLocalConfig, stopPid } from '../../config/state.js';
                                                                
                                                       
                                                            
import {
  DEFAULT_HUB_HOST,
  DEFAULT_HUB_PORT,
  getHubHealth,
  HUB_API_VERSION,
  startPreviewHub,
  stopManagedPreviewProcesses,
                        
} from '../../hub/server.js';
import { HubCredentials } from '../../skydive/credentials.js';
                                                                  

                                   
                                                                         
                          
                                                                                
                              
                       
                     
                         
                   
 

export const assertionSchema = {
  type: 'object',
  required: ['type'],
  properties: {
    type: {
      type: 'string',
      enum: [
        'element_visible',
        'element_not_visible',
        'text_present',
        'text_absent',
        'screen_text',
        'screen_not_blank',
        'screen_changed',
        'no_crash_logs',
        'app_running',
      ],
    },
    text: { type: 'string' },
    testId: { type: 'string' },
    role: { type: 'string' },
    regex: { type: 'string' },
    baselineScreenshotPath: { type: 'string' },
    minPixelDiffRatio: { type: 'number' },
    packageOrBundleId: { type: 'string' },
    sinceSec: { type: 'number' },
  },
};

export function asPlatform(value         )           {
  if (value === 'ios' || value === 'watchos' || value === 'android') return value;
  throw new Error(`Invalid platform "${String(value)}". Expected "ios", "watchos" or "android".`);
}

export function asString(value         , field        )         {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Missing required string parameter "${field}".`);
  }
  return value.trim();
}

export async function currentModelConfig(context                  )                               {
  const address =
    context.hub?.baseUrl ??
    'http://' + DEFAULT_HUB_HOST + ':' + (process.env.MOBILE_USE_HUB_PORT ?? DEFAULT_HUB_PORT);
  try {
    const response = await fetch(address + '/api/skydive/status', {
      redirect: 'error',
      signal: AbortSignal.timeout(1200),
    });
    if (response.ok) {
      const { config } = (await response.json())                                    ;
      if (config) return config;
    }
  } catch {
    /* No running Hub yet. */
  }
  return new HubCredentials().status();
}

export async function getExecutionModeRouting(context                  ) {
  const cfg = readLocalConfig();
  const executionMode = cfg.executionMode ?? 'auto';
  const skydiveConfigured = (await currentModelConfig(context)).hasApiKey;
  const recommendedExecutionPolicy =
    executionMode === 'skydive'
      ? skydiveConfigured
        ? 'User selected SkyDive mode: default to mobile_skydive_run for UI interaction flows (still use mobile_assert/mobile_logs/mobile_perf_scroll for deterministic checks; fall back to traditional MCP only if fallbackToTraditionalMcp=true).'
        : 'Use mobile_skydive_run with mode=agent and explicit testSteps ending in an assertion, or use single-step MCP tools.'
      : executionMode === 'mobile-use'
        ? 'User selected traditional Mobile Use mode: use single-step MCP tools (mobile_ui_tree, mobile_tap, mobile_swipe, mobile_screenshot); do NOT call mobile_skydive_run unless the user explicitly asks for SkyDive.'
        : skydiveConfigured
          ? 'User selected Auto mode (SkyDive API key configured): choose mobile_skydive_run for 3+ consecutive UI steps (with explicit steps and stopCondition) and traditional single-step MCP for 1-2 steps or deterministic assertions/logs/perf.'
          : 'Use keyless mobile_skydive_run with mode=agent and testSteps for tests, or single-step MCP tools.';
  return { executionMode, skydiveConfigured, recommendedExecutionPolicy };
}

const HUB_START_ATTEMPTS = 12;
const HUB_START_RETRY_MS = 180;

/** Returns null when another window started a current Hub on the port first. */
async function startHubUnlessRunning(
  context                  ,
  port        ,
  projectRoot         ,
)                                   {
  for (let attempt = 0; attempt < HUB_START_ATTEMPTS; attempt++) {
    try {
      return await startPreviewHub({
        host: DEFAULT_HUB_HOST,
        port,
        drivers: context.hubDrivers ?? context.drivers,
        setup: context.setup,
        projectRoot,
        reapOrphans: true,
      });
    } catch (error) {
      if ((error                         ).code !== 'EADDRINUSE') throw error;
    }
    const health = await getHubHealth(DEFAULT_HUB_HOST, port);
    if (health && health.apiVersion >= HUB_API_VERSION) return null;
    await new Promise((r) => setTimeout(r, HUB_START_RETRY_MS));
  }
  throw new Error(
    `Port ${port} is in use by another program. Close it, or set MOBILE_USE_HUB_PORT to a free port.`,
  );
}

export async function ensureLiveHubBaseUrl(
  context                  ,
  projectRoot         ,
)                                             {
  const port = Number(process.env.MOBILE_USE_HUB_PORT ?? DEFAULT_HUB_PORT);
  let baseUrl = `http://${DEFAULT_HUB_HOST}:${port}`;
  if (context.hub) {
    context.hub.setProjectRoot(projectRoot);
    baseUrl = context.hub.baseUrl;
  } else {
    const health = await getHubHealth(DEFAULT_HUB_HOST, port);
    if (!health || health.apiVersion < HUB_API_VERSION) {
      if (health) {
        // Automatically stop outdated Hub process so users never hit stale-backend errors
        if (health.pid && health.pid !== process.pid) {
          stopPid(health.pid);
        }
        stopManagedPreviewProcesses({ all: true });
        const deadline = Date.now() + 1800;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 120));
          if (!(await getHubHealth(DEFAULT_HUB_HOST, port))) break;
        }
      }
      const started = await startHubUnlessRunning(context, port, projectRoot);
      if (started) {
        context.hub = started;
        baseUrl = started.baseUrl;
      }
    }
  }
  return { baseUrl, port };
}
