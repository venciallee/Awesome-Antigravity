import { runDoctor,                     } from '../../cli/doctor.js';
import { SETUP_ALLOWED_ACTIONS,                    } from '../../cli/setup.js';
                                                                      
import {
  DEFAULT_HUB_HOST,
  DEFAULT_HUB_PORT,
  stopManagedPreviewProcesses,
} from '../../hub/server.js';
import { appIdInput, planPreview, previewAddress } from '../preview-tabs.js';
import { jsonToolResult,                     } from '../protocol.js';
import {
  asPlatform,
  asString,
  ensureLiveHubBaseUrl,
  getExecutionModeRouting,
                        
} from './shared.js';

export function registerDeviceTools(server                , context                  )       {
  // 1. mobile_doctor
  server.registerTool(
    {
      name: 'mobile_doctor',
      description:
        'Inspect local iOS, watchOS and Android automation dependencies (Xcode/simctl/xctrace/adb/emulator/serve-sim/scrcpy) and return actionable fix commands.',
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
      description:
        'Start or reuse the loopback-only Local Preview Hub (127.0.0.1:3847) and plan a visible preview in the current window. Supply currentWindowTabs and appId. Apply tabPlan, then follow revealPreview even on focus.',
      inputSchema: {
        type: 'object',
        required: ['platform', 'deviceId'],
        properties: {
          platform: { type: 'string', enum: ['ios', 'watchos', 'android'] },
          deviceId: { type: 'string' },
          appId: appIdInput,
          currentWindowTabs: {
            type: 'array',
            description:
              'Only Mobile Use preview tabs verified in this IDE window, across tasks. Send [] if none. Never send unrelated URLs.',
            items: {
              type: 'object',
              required: ['id', 'url'],
              properties: {
                id: { type: 'string' },
                url: { type: 'string' },
                providerTabId: {
                  type: 'string',
                  description: 'Copy from the same current-window browser tab if available.',
                },
              },
            },
          },
          projectRoot: { type: 'string' },
        },
      },
    },
    async (args) => {
      const platform = asPlatform(args.platform);
      const deviceId = asString(args.deviceId, 'deviceId');
      const projectRoot = typeof args.projectRoot === 'string' ? args.projectRoot : undefined;
      const { baseUrl, port } = await ensureLiveHubBaseUrl(context, projectRoot);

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
        revealPreview:
          'After open, focus or navigate, reveal the resulting tab in the calling window. In Codex, re-list tabs and call open_in_codex with placement right and target {type: "browser", tabId: providerTabId} from the matching live tab. Omit threadId. A queued result is pending. Verify panel visibility, selected tab and device frame before reporting success.',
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
}
