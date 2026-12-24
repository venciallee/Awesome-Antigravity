import { loadProjectConfig,                        } from '../../config/project.js';
import { pruneDeadProcesses, readState, writeState } from '../../config/state.js';
                                                                               
import { runScrollBenchmark } from '../../perf/scroll-bench.js';
import { runAssertion,                    } from '../../testing/assert.js';
import { classifyLogs } from '../../testing/logs.js';
import { jsonToolResult,                     } from '../protocol.js';
import { assertionSchema, asPlatform, asString,                       } from './shared.js';

export function registerTestingTools(server                , context                  )       {
  // 13. mobile_assert (Functional & Regression Verification Primitive)
  server.registerTool(
    {
      name: 'mobile_assert',
      description:
        'Run a polling functional or stability assertion (element_visible, element_not_visible, text_present, text_absent, screen_text (local macOS OCR), screen_not_blank, screen_changed, no_crash_logs, app_running).',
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
      description:
        'Run a multi-segment scroll smoothness and rendering benchmark (Android dumpsys gfxinfo framestats + iOS fast frame-diff/blank-screen check or deep xctrace Animation Hitches).',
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
        : bench.iosDeepTrace?.hitchTimeRatioMsPerSec !== undefined &&
            bench.iosDeepTrace.hitchTimeRatioMsPerSec !== null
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
          sinceSec: { type: 'number', description: 'How many seconds to look back. Default: 60.' },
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
      description:
        'Inject controlled runtime faults (network_profile, permission, memory_warning, background_resume, orientation, kill_process, reset_all) to verify error handling and resilience.',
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
      return jsonToolResult({ ok: result.applied, platform, deviceId, ...result });
    },
  );
}
