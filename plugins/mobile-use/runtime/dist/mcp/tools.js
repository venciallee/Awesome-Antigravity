import { appIdInput, planPreview, previewAddress } from './preview-tabs.js';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runDoctor,                     } from '../cli/doctor.js';
import { SETUP_ALLOWED_ACTIONS, SetupRunner,                    } from '../cli/setup.js';
import { loadProjectConfig,                        } from '../config/project.js';
import {
  getArtifactsDir,
  pruneDeadProcesses,
  readLocalConfig,
  readState,
  stopPid,
  writeState,
} from '../config/state.js';
import { DriverRegistry } from '../drivers/registry.js';
import {
  assertNormalizedPoint,
                     
                      
                          
                 
                       
                
                    
} from '../drivers/types.js';
import { pruneUiTree, UiTreeCache } from '../drivers/ui-tree.js';
import {
  DEFAULT_HUB_HOST,
  DEFAULT_HUB_PORT,
  getHubHealth,
  HUB_API_VERSION,
  startPreviewHub,
  stopManagedPreviewProcesses,
                        
} from '../hub/server.js';
import { analyzeDecodedFrame } from '../perf/frame-diff.js';
import { runScrollBenchmark } from '../perf/scroll-bench.js';
import { HubCredentials } from '../skydive/credentials.js';
                                                                                       
import { runAssertion,                    } from '../testing/assert.js';
import { flowSchema, runTestFlow } from '../testing/flow.js';
import { classifyLogs } from '../testing/logs.js';
import { decodePng, downscaleRgba, encodePng } from '../utils/png.js';
import { jsonToolResult, McpStdioServer } from './protocol.js';


const assertionSchema = {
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

async function currentModelConfig(context                  )                               {
  const address = context.hub?.baseUrl ?? 'http://' + DEFAULT_HUB_HOST + ':' + (process.env.MOBILE_USE_HUB_PORT ?? DEFAULT_HUB_PORT);
  try {
    const response = await fetch(address + '/api/skydive/status', { redirect: 'error', signal: AbortSignal.timeout(1200) });
    if (response.ok) {
      const { config } = await response.json()                                    ;
      if (config) return config;
    }
  } catch { /* No running Hub yet. */ }
  return new HubCredentials().status();
}

async function getExecutionModeRouting(context                  ) {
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

                                   
                          
                       
                     
                         
                   
 

function asPlatform(value         )           {
  if (value === 'ios' || value === 'watchos' || value === 'android') return value;
  throw new Error(`Invalid platform "${String(value)}". Expected "ios", "watchos" or "android".`);
}

function asString(value         , field        )         {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Missing required string parameter "${field}".`);
  }
  return value.trim();
}

export function createMobileUseServer(ctx                            )   
                         
                            
  {
  const drivers = ctx?.drivers ?? new DriverRegistry();
  const context                   = {
    drivers,
    uiCache: ctx?.uiCache ?? new UiTreeCache(),
    setup: ctx?.setup ?? new SetupRunner(drivers),
    hub: ctx?.hub,
    windowId: ctx?.windowId ?? randomBytes(4).toString('hex'),
  };

  let activeFlow                             ;
  const server = new McpStdioServer({
    name: 'mobile-use',
    version: '0.1.0',
  });

  // 1. mobile_doctor
  server.registerTool(
    {
      name: 'mobile_doctor',
      description: 'Inspect local iOS, watchOS and Android automation dependencies (Xcode/simctl/xctrace/adb/emulator/serve-sim/scrcpy) and return actionable fix commands.',
      inputSchema: {
        type: 'object',
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android', 'all'] },
        },
      },
    },
    async (args) => {
      const platform = (args.platform                              ) ?? 'all';
      const report = await runDoctor(platform);
      return jsonToolResult({ ok: true, ...report, ...(await getExecutionModeRouting(context)) });
    },
  );

  // 1b. mobile_setup
  server.registerTool(
    {
      name: 'mobile_setup',
      description:
        'Run one-click step-by-step environment setup for iOS (runtime, idb, boot) or Android (adb, emulator/system image, AVD, boot), returning step progress, updated doctor readiness, and Preview Hub fallback URL on failure.',
      inputSchema: {
        type: 'object',
        required: ['platform'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'android'] },
          action: {
            type: 'string',
            enum: [
              'setup_ios_all',
              'setup_android_all',
              'install_ios_idb',
              'install_ios_runtime',
              'install_android_platform_tools',
              'boot_device',
            ],
          },
          deviceId: { type: 'string' },
          wait: { type: 'boolean' },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      if (platform === 'watchos') throw new Error('Use mobile_boot for watchOS.');
      const defaultAction                = platform === 'ios' ? 'setup_ios_all' : 'setup_android_all';
      const action = (typeof args.action === 'string' ? args.action : defaultAction)                 ;
      if (!SETUP_ALLOWED_ACTIONS.includes(action)) {
        throw new Error(`Unsupported setup action "${String(args.action)}".`);
      }
      const deviceId = typeof args.deviceId === 'string' ? args.deviceId : undefined;
      const wait = args.wait !== false;
      const port = Number(process.env.MOBILE_USE_HUB_PORT ?? DEFAULT_HUB_PORT);
      const previewFallbackUrl = `http://${DEFAULT_HUB_HOST}:${port}/?platform=${encodeURIComponent(platform)}`;

      const job = wait
        ? await context.setup.runAndWait(action, platform, deviceId)
        : context.setup.launch(action, platform, deviceId);
      const doctor = wait ? await runDoctor(platform) : undefined;

      return jsonToolResult({
        ok: job.status !== 'error',
        platform,
        action,
        job,
        doctor,
        previewFallbackUrl,
      });
    },
  );

  // 2. mobile_list_devices
  server.registerTool(
    {
      name: 'mobile_list_devices',
      description: 'List available iOS Simulators and Android Emulators/devices with ID, name, OS version, and state.',
      inputSchema: {
        type: 'object',
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
        },
      },
    },
    async (args) => {
      const platforms             = args.platform
        ? [asPlatform(args.platform)]
        : context.drivers.listPlatforms();

      const results = await Promise.allSettled(
        platforms.map((p) => context.drivers.get(p).listDevices()),
      );
      const devices = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
      const warnings = results
        .map((r, i) => (r.status === 'rejected' ? `${platforms[i]}: ${String(r.reason)}` : null))
        .filter((x)              => Boolean(x));

      return jsonToolResult({ ok: true, count: devices.length, devices, warnings });
    },
  );

  // 3. mobile_boot
  server.registerTool(
    {
      name: 'mobile_boot',
      description: 'Boot an available iOS Simulator or Android Emulator (or attach to an already-booted one) and wait until ready.',
      inputSchema: {
        type: 'object',
        required: ['platform'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          waitReadySec: { type: 'number' },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      const device = await context.drivers
        .get(platform)
        .bootDevice(
          typeof args.deviceId === 'string' ? args.deviceId : undefined,
          typeof args.waitReadySec === 'number' ? args.waitReadySec : undefined,
        );
      return jsonToolResult({ ok: true, device });
    },
  );

  // 4. mobile_app_action
  server.registerTool(
    {
      name: 'mobile_app_action',
      description: 'Install, launch, terminate, open deep links, clear app data, or uninstall an app on the target device.',
      inputSchema: {
        type: 'object',
        required: ['platform', 'deviceId', 'action', 'target'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          action: {
            type: 'string',
            enum: ['install', 'launch', 'terminate', 'open_url', 'clear_data', 'uninstall'],
          },
          target: { type: 'string' },
          args: { type: 'array', items: { type: 'string' } },
          env: { type: 'object', additionalProperties: { type: 'string' } },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      const deviceId = asString(args.deviceId, 'deviceId');
      const action = asString(args.action, 'action')                 ;
      const target = asString(args.target, 'target');

      const result = await context.drivers.get(platform).appAction(deviceId, {
        action,
        target,
        args: Array.isArray(args.args) ? args.args.map(String) : undefined,
        env:
          args.env && typeof args.env === 'object'
            ? (args.env                          )
            : undefined,
      });
      context.uiCache.invalidate(platform, deviceId);
      return jsonToolResult({ ok: true, ...result });
    },
  );

  // 5. mobile_ensure_preview
  server.registerTool(
    {
      name: 'mobile_ensure_preview',
      description: 'Start or reuse the loopback-only Local Preview Hub (127.0.0.1:3847) and plan a visible preview in the current window. Supply currentWindowTabs and appId. Apply tabPlan, then follow revealPreview even on focus.',
      inputSchema: {
        type: 'object',
        required: ['platform', 'deviceId'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          appId: appIdInput,
          currentWindowTabs: {
            type: 'array',
            description: 'Only Mobile Use preview tabs verified in this IDE window, across tasks. Send [] if none. Never send unrelated URLs.',
            items: { type: 'object', required: ['id', 'url'], properties: {
              id: { type: 'string' }, url: { type: 'string' },
              providerTabId: { type: 'string', description: 'Copy from the same current-window browser tab if available.' },
            } },
          },
          projectRoot: { type: 'string' },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      const deviceId = asString(args.deviceId, 'deviceId');
      const projectRoot = typeof args.projectRoot === 'string' ? args.projectRoot : undefined;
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
          context.hub = await startPreviewHub({
            host: DEFAULT_HUB_HOST,
            port,
            drivers: context.drivers,
            setup: context.setup,
            projectRoot,
            reapOrphans: true,
          });
          baseUrl = context.hub.baseUrl;
        }
      }

      const target = previewAddress(baseUrl, platform, deviceId, context.windowId, projectRoot, args.appId);
      const tabPlan = planPreview(target, args.currentWindowTabs);
      const previewUrl = target.href;
      const routing = await getExecutionModeRouting(context);
      return jsonToolResult({
        ok: true,
        platform,
        deviceId,
        windowId: context.windowId,
        previewUrl,
        tabPlan,
        revealPreview: 'After open, focus or navigate, reveal the resulting tab in the calling window. In Codex, re-list tabs and call open_in_codex with placement right and target {type: "browser", tabId: providerTabId} from the matching live tab. Omit threadId. A queued result is pending. Verify panel visibility, selected tab and device frame before reporting success.',
        host: DEFAULT_HUB_HOST,
        port,
        ...routing,
      });
    },
  );

  // 6. mobile_stop_preview
  server.registerTool(
    {
      name: 'mobile_stop_preview',
      description: 'Stop managed Preview Hub and underlying simulator/emulator stream processes and clean up state.json.',
      inputSchema: {
        type: 'object',
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          all: { type: 'boolean' },
        },
      },
    },
    async (args) => {
      const all = Boolean(args.all) || (!args.platform && !args.deviceId);
      if (all && context.hub) {
        await context.hub.close();
        context.hub = undefined;
      }
      const summary = stopManagedPreviewProcesses({
        platform: args.platform ? asPlatform(args.platform) : undefined,
        deviceId: typeof args.deviceId === 'string' ? args.deviceId : undefined,
        all,
      });
      return jsonToolResult({ ok: true, ...summary });
    },
  );

  // 7. mobile_screenshot
  server.registerTool(
    {
      name: 'mobile_screenshot',
      description: 'Capture a screenshot, save the full-resolution PNG to disk, return a 720px-max compressed image for inspection, and report blank/splash screen health.',
      inputSchema: {
        type: 'object',
        required: ['platform', 'deviceId'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          label: { type: 'string' },
          maxWidth: { type: 'number' },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      const deviceId = asString(args.deviceId, 'deviceId');
      const label = typeof args.label === 'string'
        ? args.label.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40)
        : 'screen';
      const maxWidth = typeof args.maxWidth === 'number' ? Math.max(240, Math.min(args.maxWidth, 1440)) : 720;

      const filePath = join(getArtifactsDir(), `${platform}-${label}-${Date.now()}.png`);
      await context.drivers.get(platform).takeScreenshot(deviceId, filePath);

      const originalBytes = readFileSync(filePath);
      const decoded = decodePng(originalBytes);
      const health = analyzeDecodedFrame(decoded);
      const scaled = downscaleRgba(decoded, maxWidth);
      const previewPng = scaled === decoded ? originalBytes : encodePng(scaled);

      return jsonToolResult(
        {
          ok: true,
          platform,
          deviceId,
          originalPath: filePath,
          originalSize: { width: decoded.width, height: decoded.height },
          previewSize: { width: scaled.width, height: scaled.height },
          health,
        },
        [{ type: 'image', data: previewPng.toString('base64'), mimeType: 'image/png' }],
      );
    },
  );

  // 8. mobile_ui_tree
  server.registerTool(
    {
      name: 'mobile_ui_tree',
      description: 'Capture a semantically pruned UI hierarchy (<= 150 nodes) with @eN refs, roles, labels/text, testIds, and normalized [0..1] centers.',
      inputSchema: {
        type: 'object',
        required: ['platform', 'deviceId'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          filter: { type: 'string' },
          maxNodes: { type: 'number' },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      const deviceId = asString(args.deviceId, 'deviceId');
      const rawNodes = await context.drivers.get(platform).getRawUiTree(deviceId);
      const snapshot = pruneUiTree(rawNodes, {
        platform,
        deviceId,
        treeVersion: context.uiCache.nextVersion(),
        filter: typeof args.filter === 'string' ? args.filter : undefined,
        maxNodes: typeof args.maxNodes === 'number' ? args.maxNodes : undefined,
      });
      context.uiCache.set(snapshot);
      return jsonToolResult({
        ok: true,
        treeVersion: snapshot.treeVersion,
        totalRawNodes: snapshot.totalRawNodes,
        returnedNodes: snapshot.returnedNodes,
        truncated: snapshot.truncated,
        lines: snapshot.formattedLines,
        nodes: snapshot.nodes,
      });
    },
  );

  // 9. mobile_tap
  server.registerTool(
    {
      name: 'mobile_tap',
      description: 'Tap, double-tap, or long-press an element by @eN ref, testId, text, or normalized [0..1] point. Throws STALE_REF if ref is expired.',
      inputSchema: {
        type: 'object',
        required: ['platform', 'deviceId'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          ref: { type: 'string' },
          testId: { type: 'string' },
          text: { type: 'string' },
          point: {
            type: 'object',
            properties: { x: { type: 'number' }, y: { type: 'number' } },
          },
          doubleTap: { type: 'boolean' },
          longPressMs: { type: 'number' },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      const deviceId = asString(args.deviceId, 'deviceId');

      let point                 ;
      let resolvedNode          = null;

      if (args.ref || args.testId || args.text) {
        const node = context.uiCache.resolveNode(platform, deviceId, {
          ref: typeof args.ref === 'string' ? args.ref : undefined,
          testId: typeof args.testId === 'string' ? args.testId : undefined,
          text: typeof args.text === 'string' ? args.text : undefined,
        });
        point = { x: node.center[0], y: node.center[1] };
        resolvedNode = node;
      } else if (args.point && typeof args.point === 'object') {
        point = assertNormalizedPoint(args.point                   );
      } else {
        throw new Error('mobile_tap requires one of ref, testId, text, or point {x, y}.');
      }

      await context.drivers.get(platform).tapPoint(deviceId, point, {
        doubleTap: Boolean(args.doubleTap),
        longPressMs: typeof args.longPressMs === 'number' ? args.longPressMs : undefined,
      });
      context.uiCache.invalidate(platform, deviceId);

      return jsonToolResult({
        ok: true,
        platform,
        deviceId,
        tappedPoint: point,
        resolvedNode,
      });
    },
  );

  // 10. mobile_swipe
  server.registerTool(
    {
      name: 'mobile_swipe',
      description: 'Execute a smooth swipe/scroll gesture using normalized [0.0, 1.0] start and end coordinates.',
      inputSchema: {
        type: 'object',
        required: ['platform', 'deviceId', 'from', 'to'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          from: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } } },
          to: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } } },
          durationMs: { type: 'number' },
          steps: { type: 'number' },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      const deviceId = asString(args.deviceId, 'deviceId');
      const segment               = {
        from: assertNormalizedPoint(args.from                   ),
        to: assertNormalizedPoint(args.to                   ),
        durationMs: typeof args.durationMs === 'number' ? args.durationMs : 300,
        steps: typeof args.steps === 'number' ? args.steps : undefined,
      };
      await context.drivers.get(platform).swipe(deviceId, segment);
      context.uiCache.invalidate(platform, deviceId);
      return jsonToolResult({ ok: true, platform, deviceId, segment });
    },
  );

  // 11. mobile_type
  server.registerTool(
    {
      name: 'mobile_type',
      description: 'Type Unicode/CJK-safe text into the focused input (or optionally tap a target ref first), with clearFirst and submit support.',
      inputSchema: {
        type: 'object',
        required: ['platform', 'deviceId', 'text'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          text: { type: 'string' },
          ref: { type: 'string' },
          clearFirst: { type: 'boolean' },
          submit: { type: 'boolean' },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      const deviceId = asString(args.deviceId, 'deviceId');
      const text = typeof args.text === 'string' ? args.text : '';
      const driver = context.drivers.get(platform);

      if (typeof args.ref === 'string' && args.ref.trim()) {
        const node = context.uiCache.resolveNode(platform, deviceId, { ref: args.ref });
        await driver.tapPoint(deviceId, { x: node.center[0], y: node.center[1] });
      }

      await driver.typeText(deviceId, text, {
        clearFirst: Boolean(args.clearFirst),
        submit: Boolean(args.submit),
      });
      context.uiCache.invalidate(platform, deviceId);
      return jsonToolResult({ ok: true, platform, deviceId, typedLength: text.length });
    },
  );

  // 12. mobile_press_key
  server.registerTool(
    {
      name: 'mobile_press_key',
      description: 'Press a system key (home, back, lock, escape, enter, volume_up, volume_down) and/or switch dark/light appearance.',
      inputSchema: {
        type: 'object',
        required: ['platform', 'deviceId'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          key: {
            type: 'string',
            enum: ['home', 'back', 'lock', 'escape', 'enter', 'volume_up', 'volume_down'],
          },
          appearance: { type: 'string', enum: ['dark', 'light'] },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      const deviceId = asString(args.deviceId, 'deviceId');
      const detail = await context.drivers.get(platform).pressKey(
        deviceId,
        args.key                         ,
        args.appearance                              ,
      );
      context.uiCache.invalidate(platform, deviceId);
      return jsonToolResult({ ok: true, platform, deviceId, detail });
    },
  );

  // 13. mobile_assert (Functional & Regression Verification Primitive)
  server.registerTool(
    {
      name: 'mobile_assert',
      description: 'Run a polling functional or stability assertion (element_visible, element_not_visible, text_present, text_absent, screen_text (local macOS OCR), screen_not_blank, screen_changed, no_crash_logs, app_running).',
      inputSchema: {
        type: 'object',
        required: ['platform', 'deviceId', 'assertion'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          assertion: assertionSchema,
          timeoutMs: { type: 'number' },
          pollIntervalMs: { type: 'number' },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      const deviceId = asString(args.deviceId, 'deviceId');
      const result = await runAssertion(
        context.drivers.get(platform),
        context.uiCache,
        deviceId,
        args.assertion                 ,
        {
          timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
          pollIntervalMs: typeof args.pollIntervalMs === 'number' ? args.pollIntervalMs : undefined,
        },
      );
      return jsonToolResult({ ok: result.passed, ...result });
    },
  );

  // 14. mobile_perf_scroll_bench
  server.registerTool(
    {
      name: 'mobile_perf_scroll_bench',
      description: 'Run a multi-segment scroll smoothness and rendering benchmark (Android dumpsys gfxinfo framestats + iOS fast frame-diff/blank-screen check or deep xctrace Animation Hitches).',
      inputSchema: {
        type: 'object',
        required: ['platform', 'deviceId', 'packageOrBundleId'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          packageOrBundleId: { type: 'string' },
          mode: { type: 'string', enum: ['fast', 'deep'] },
          refreshRateHz: { type: 'number', enum: [60, 120] },
          swipes: { type: 'array', items: { type: 'object' } },
          thresholds: { type: 'object' },
          projectRoot: { type: 'string' },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      const deviceId = asString(args.deviceId, 'deviceId');
      const packageOrBundleId = asString(args.packageOrBundleId, 'packageOrBundleId');

      const proj = loadProjectConfig(
        typeof args.projectRoot === 'string' ? args.projectRoot : undefined,
      );

      const bench = await runScrollBenchmark(context.drivers.get(platform), {
        deviceId,
        packageOrBundleId,
        mode: args.mode === 'deep' ? 'deep' : 'fast',
        refreshRateHz: args.refreshRateHz === 120 ? 120 : 60,
        swipes: Array.isArray(args.swipes) ? (args.swipes                  ) : undefined,
        thresholds: args.thresholds                                 ,
        projectThresholds: proj.config.thresholds,
      });

      // Persist latest perf summary for Preview Hub live badge
      const state = pruneDeadProcesses(readState());
      state.lastPerf = state.lastPerf ?? {};
      const summary = bench.gfxinfo
        ? `jank ${bench.gfxinfo.jankyPercent}% · p95 ${bench.gfxinfo.p95Ms}ms (${bench.gfxinfo.totalFrames} frames)`
        : bench.iosDeepTrace?.hitchTimeRatioMsPerSec !== undefined && bench.iosDeepTrace.hitchTimeRatioMsPerSec !== null
          ? `hitch ${bench.iosDeepTrace.hitchTimeRatioMsPerSec} ms/s · diff ${bench.frameChecks.beforeToMidDiff.pixelDiffRatio}`
          : `scroll diff ${bench.frameChecks.beforeToMidDiff.pixelDiffRatio} · blank=${bench.frameChecks.mid.isLikelyBlank}`;

      state.lastPerf[`${platform}:${deviceId}`] = {
        updatedAt: new Date().toISOString(),
        platform,
        deviceId,
        passed: bench.passed,
        summary,
        metrics: {
          gfxinfo: bench.gfxinfo ?? null,
          iosDeepTrace: bench.iosDeepTrace ?? null,
          violations: bench.violations,
        },
      };
      writeState(state);

      return jsonToolResult({ ok: bench.passed, ...bench });
    },
  );

  // 15. mobile_get_logs
  server.registerTool(
    {
      name: 'mobile_get_logs',
      description: 'Fetch recent device/app logs and automatically classify crashes, ANRs, fatal exceptions, and errors.',
      inputSchema: {
        type: 'object',
        required: ['platform', 'deviceId'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          sinceSec: { type: 'number' },
          filter: { type: 'string' },
          level: { type: 'string', enum: ['error', 'warn', 'info', 'all'] },
          packageOrBundleId: { type: 'string' },
          maxLines: { type: 'number' },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      const deviceId = asString(args.deviceId, 'deviceId');
      const raw = await context.drivers.get(platform).getRawLogs(deviceId, {
        sinceSec: typeof args.sinceSec === 'number' ? args.sinceSec : 60,
        filter: typeof args.filter === 'string' ? args.filter : undefined,
        level: (args.level                                                 ) ?? 'all',
        packageOrBundleId: typeof args.packageOrBundleId === 'string' ? args.packageOrBundleId : undefined,
        maxLines: typeof args.maxLines === 'number' ? args.maxLines : 120,
      });

      const classified = classifyLogs(raw, {
        filter: typeof args.filter === 'string' ? args.filter : undefined,
        level: (args.level                                                 ) ?? 'all',
        maxLines: typeof args.maxLines === 'number' ? args.maxLines : 120,
      });

      return jsonToolResult({ ok: true, platform, deviceId, ...classified });
    },
  );

  // 16. mobile_fault_inject (Exception & Resilience Verification Primitive)
  server.registerTool(
    {
      name: 'mobile_fault_inject',
      description: 'Inject controlled runtime faults (network_profile, permission, memory_warning, background_resume, orientation, kill_process, reset_all) to verify error handling and resilience.',
      inputSchema: {
        type: 'object',
        required: ['platform', 'deviceId', 'fault'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          fault: {
            type: 'string',
            enum: [
              'network_profile',
              'permission',
              'memory_warning',
              'background_resume',
              'orientation',
              'kill_process',
              'reset_all',
            ],
          },
          packageOrBundleId: { type: 'string' },
          params: { type: 'object' },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      const deviceId = asString(args.deviceId, 'deviceId');
      const req                     = {
        fault: asString(args.fault, 'fault')                               ,
        packageOrBundleId:
          typeof args.packageOrBundleId === 'string' ? args.packageOrBundleId : undefined,
        params:
          args.params && typeof args.params === 'object'
            ? (args.params                                )
            : undefined,
      };
      const result = await context.drivers.get(platform).injectFault(deviceId, req);
      context.uiCache.invalidate(platform, deviceId);
      return jsonToolResult({ ok: result.applied, platform, deviceId, ...result });
    },
  );


  async function ensureLiveHubBaseUrl(projectRoot         )                                             {
    const port = Number(process.env.MOBILE_USE_HUB_PORT ?? DEFAULT_HUB_PORT);
    let baseUrl = `http://${DEFAULT_HUB_HOST}:${port}`;
    if (context.hub) {
      context.hub.setProjectRoot(projectRoot);
      baseUrl = context.hub.baseUrl;
    } else {
      const health = await getHubHealth(DEFAULT_HUB_HOST, port);
      if (!health || health.apiVersion < HUB_API_VERSION) {
        if (health) {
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
        context.hub = await startPreviewHub({
          host: DEFAULT_HUB_HOST,
          port,
          drivers: context.drivers,
          setup: context.setup,
          projectRoot,
          reapOrphans: true,
        });
        baseUrl = context.hub.baseUrl;
      }
    }
    return { baseUrl, port };
  }

  // 18. mobile_skydive_run
  server.registerTool(
    {
      name: 'mobile_skydive_run',
      description:
        'Run a host-planned, keyless test with mode=agent and testSteps ending in an assertion. Otherwise use the configured model and goal. A model completion alone is not a verified test.',
      inputSchema: {
        type: 'object',
        required: ['platform', 'deviceId', 'goal'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          mode: { type: 'string', enum: ['agent', 'model'] },
          testSteps: flowSchema(assertionSchema),
          goal: { type: 'string', description: 'Concise business objective for this UI flow.' },
          steps: {
            type: 'array',
            items: { type: 'string' },
            description: 'Explicit ordered steps to perform (strongly recommended for reliable multi-step flows).',
          },
          stopCondition: {
            type: 'string',
            description: 'Exact visual condition indicating the flow is complete and SkyDive should emit done.',
          },
          guardrails: {
            type: 'array',
            items: { type: 'string' },
            description: 'Actions or buttons SkyDive must NEVER trigger (e.g. logout, delete account, purchase).',
          },
          maxActions: {
            type: 'number',
            description: 'Maximum executed actions before aborting (1..100, default 20).',
          },
          timeoutSec: {
            type: 'number',
            description: 'Timeout in seconds (5..300, default 60).',
          },
          fps: {
            type: 'number',
            description: 'Optional observation FPS override (1..4).',
          },
          appId: appIdInput,
          projectRoot: { type: 'string' },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      const deviceId = asString(args.deviceId, 'deviceId');
      const goal = asString(args.goal, 'goal');
      const steps = Array.isArray(args.steps)
        ? args.steps.filter((s)              => typeof s === 'string' && s.trim().length > 0)
        : undefined;
      const stopCondition = typeof args.stopCondition === 'string' ? args.stopCondition.trim() : undefined;
      const guardrails = Array.isArray(args.guardrails)
        ? args.guardrails.filter((g)              => typeof g === 'string' && g.trim().length > 0)
        : undefined;
      const maxActions =
        typeof args.maxActions === 'number' && Number.isFinite(args.maxActions)
          ? Math.max(1, Math.min(100, Math.round(args.maxActions)))
          : 20;
      const timeoutSec =
        typeof args.timeoutSec === 'number' && Number.isFinite(args.timeoutSec)
          ? Math.max(5, Math.min(300, Math.round(args.timeoutSec)))
          : 60;
      const fps =
        typeof args.fps === 'number' && Number.isFinite(args.fps)
          ? Math.max(1, Math.min(4, Math.round(args.fps)))
          : undefined;
      const projectRoot = typeof args.projectRoot === 'string' ? args.projectRoot : undefined;

      if (activeFlow) throw new Error('An agent test is already running on this MCP server.');
      if (args.mode === 'agent' || (args.mode === undefined && args.testSteps !== undefined)) {
        const controller = new AbortController();
        activeFlow = controller;
        const timer = setTimeout(() => controller.abort(new Error('Test timed out')), timeoutSec * 1000);
        try {
          const driver = context.drivers.get(platform);
          const target = (await driver.listDevices()).find(d => d.id === deviceId);
          if (target?.state !== 'booted') throw new Error('Select a booted device on the requested platform.');
          const report = await runTestFlow(driver, context.uiCache, deviceId, args.testSteps, controller.signal, maxActions);
          return jsonToolResult({ platform, deviceId, goal, ...report });
        } finally {
          clearTimeout(timer);
          activeFlow = undefined;
        }
      }
      if (args.testSteps !== undefined || (args.mode !== undefined && args.mode !== 'model')) {
        throw new Error('Use mode=agent with testSteps.');
      }
      const skydiveCfg = await currentModelConfig(context);
      if (!skydiveCfg.hasApiKey) {
        return jsonToolResult({
          ok: false,
          fallbackToTraditionalMcp: true,
          platform,
          deviceId,
          error:
            'SkyDive API key is not configured. Configure a Gemini Live, OpenRouter or OpenAI-compatible API key in Preview Hub -> SkyDive tab, or fall back to traditional single-step MCP tools (mobile_ui_tree, mobile_tap, mobile_swipe, mobile_screenshot).',
        });
      }

      const { baseUrl } = await ensureLiveHubBaseUrl(projectRoot);
      const target = previewAddress(baseUrl, platform, deviceId, context.windowId, projectRoot, args.appId);
      target.searchParams.set('mode', 'skydive');
      const previewUrl = target.href;

      const startedAt = Date.now();
      const startRes = await fetch(`${baseUrl}/api/skydive/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          platform,
          deviceId,
          goal,
          steps,
          stopCondition,
          guardrails,
          maxActions,
          timeoutSec,
          config: skydiveCfg.provider === 'openrouter'
            ? { provider: 'openrouter', model: skydiveCfg.model, ...(fps ? { fps } : {}) }
            : fps ? { fps } : undefined,
        }),
      });
      const startJson = (await startRes.json())     
                     
                       
                                         
       ;
      if (!startRes.ok || !startJson.ok) {
        return jsonToolResult({
          ok: false,
          fallbackToTraditionalMcp: true,
          platform,
          deviceId,
          previewUrl,
          error: startJson.error ?? `SkyDive start failed (HTTP ${startRes.status})`,
        });
      }

      const targetSessionId = startJson.session?.sessionId ?? null;
      let latest                                     = startJson.session;
      const hardDeadline = Date.now() + (timeoutSec + 6) * 1000;

      while (Date.now() < hardDeadline) {
        await new Promise((r) => setTimeout(r, 350));
        const statusRes = await fetch(`${baseUrl}/api/skydive/status`);
        if (!statusRes.ok) continue;
        const statusJson = (await statusRes.json())                                        ;
        latest = statusJson.session;
        if (!latest) break;
        if (latest.sessionId !== targetSessionId) {
          return jsonToolResult({ ok: false, error: 'SkyDive session replaced.', platform, deviceId });
        }
        if (latest.status === 'completed' || latest.status === 'error' || latest.status === 'idle') {
          break;
        }
      }

      if (latest && (latest.status === 'running' || latest.status === 'connecting' || latest.status === 'paused')) {
        await fetch(`${baseUrl}/api/skydive/stop`, { method: 'POST', body: JSON.stringify({ sessionId: targetSessionId }) }).catch(() => undefined);
      }

      context.uiCache.invalidate(platform, deviceId);

      // Capture final downscaled screenshot so the calling Agent immediately sees final state
      let finalScreenshotPath                    ;
      let imageBlocks                                                                      ;
      try {
        const outPath = join(getArtifactsDir(), `skydive-final-${platform}-${Date.now()}.png`);
        await context.drivers.get(platform).takeScreenshot(deviceId, outPath);
        finalScreenshotPath = outPath;
        const originalBytes = readFileSync(outPath);
        const decoded = decodePng(originalBytes);
        const scaled = downscaleRgba(decoded, 720);
        const previewPng = scaled === decoded ? originalBytes : encodePng(scaled);
        imageBlocks = [{ type: 'image', data: previewPng.toString('base64'), mimeType: 'image/png' }];
      } catch {
        // Non-fatal if screenshot capture fails after run
      }

      const recentActions = (latest?.recentEvents ?? [])
        .filter((ev) => ev.kind === 'exec')
        .slice(-12)
        .map((ev) =>
          ev.kind === 'exec'
            ? `${ev.command.type}${'label' in ev.command && ev.command.label ? `(${ev.command.label})` : ''}:${ev.ok ? 'ok' : 'err'}:${ev.latencyMs}ms`
            : '',
        );

      return jsonToolResult(
        {
          ok: latest?.status === 'completed',
          status: latest?.status ?? 'unknown',
          platform,
          deviceId,
          windowId: context.windowId,
          previewUrl,
          goal,
          provider: latest?.provider ?? skydiveCfg.provider,
          model: latest?.model ?? skydiveCfg.model,
          elapsedMs: Date.now() - startedAt,
          actionsExecuted: latest?.stats.actionsExecuted ?? 0,
          modelTurns: latest?.stats.modelTurns ?? 0,
          avgRttMs: latest?.stats.avgRttMs ?? null,
          avgExecMs: latest?.stats.avgExecMs ?? null,
          lastThought: latest?.lastThought ?? null,
          lastError: latest?.lastError ?? null,
          recentActions,
          finalScreenshotPath,
        },
        imageBlocks,
      );
    },
  );

  // 19. mobile_skydive_steer
  server.registerTool(
    {
      name: 'mobile_skydive_steer',
      description: 'Send a live mid-flight steering instruction to an active SkyDive model session.',
      inputSchema: {
        type: 'object',
        required: ['text'],
        properties: {
          text: { type: 'string' },
        },
      },
    },
    async (args) => {
      if (activeFlow) throw new Error('Stop the agent test before submitting a revised plan.');
      const text = asString(args.text, 'text');
      const port = Number(process.env.MOBILE_USE_HUB_PORT ?? DEFAULT_HUB_PORT);
      const baseUrl = context.hub?.baseUrl ?? `http://${DEFAULT_HUB_HOST}:${port}`;
      const res = await fetch(`${baseUrl}/api/skydive/steer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const json = (await res.json())                           ;
      return jsonToolResult({ ok: res.ok && Boolean(json.ok), ...json });
    },
  );

  // 20. mobile_skydive_stop
  server.registerTool(
    {
      name: 'mobile_skydive_stop',
      description: 'Stop the active local agent test or the model session on the Preview Hub.',
      inputSchema: { type: 'object', properties: {} },
    },
    async () => {
      if (activeFlow) {
        activeFlow.abort(new Error('Stopped by caller'));
        return jsonToolResult({ ok: true, mode: 'agent', stopping: true });
      }
      const port = Number(process.env.MOBILE_USE_HUB_PORT ?? DEFAULT_HUB_PORT);
      const baseUrl = context.hub?.baseUrl ?? `http://${DEFAULT_HUB_HOST}:${port}`;
      const res = await fetch(`${baseUrl}/api/skydive/stop`, { method: 'POST' });
      const json = (await res.json())                           ;
      return jsonToolResult({ ok: res.ok && Boolean(json.ok), ...json });
    },
  );

  return { server, context };
}
