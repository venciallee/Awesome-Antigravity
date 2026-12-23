import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getArtifactsDir } from '../../config/state.ts';
import { windowHeaders } from '../../hub/access.ts';
import type { SkyDiveSessionSnapshot } from '../../skydive/types.ts';
import { flowSchema, runTestFlow } from '../../testing/flow.ts';
import { decodePng, downscaleRgba, encodePng } from '../../utils/png.ts';
import { forwardInput } from '../forward-input.ts';
import { appIdInput, previewAddress } from '../preview-tabs.ts';
import { jsonToolResult, type McpStdioServer } from '../protocol.ts';
import {
  assertionSchema,
  asPlatform,
  asString,
  currentModelConfig,
  type MobileUseContext,
} from './shared.ts';

async function runningHub(context: MobileUseContext): Promise<string> {
  const baseUrl = await context.hub.locate();
  if (!baseUrl) throw new Error('No SkyDive session is running, because the Preview Hub is not running.');
  return baseUrl;
}

/** The Hub takes these requests only with a key of this user. */
function postSkyDive(baseUrl: string, action: 'start' | 'steer' | 'stop', body: object = {}): Promise<Response> {
  return fetch(`${baseUrl}/api/skydive/${action}`, {
    method: 'POST',
    headers: windowHeaders(baseUrl),
    body: JSON.stringify(body),
  });
}

export function registerSkyDiveTools(server: McpStdioServer, context: MobileUseContext): void {
  let activeFlow: AbortController | undefined;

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
        ? args.steps.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        : undefined;
      const stopCondition = typeof args.stopCondition === 'string' ? args.stopCondition.trim() : undefined;
      const guardrails = Array.isArray(args.guardrails)
        ? args.guardrails.filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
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
          const driver = forwardInput(context.localDrivers.get(platform), context.hub, controller.signal);
          const target = (await driver.listDevices()).find((d) => d.id === deviceId);
          if (target?.state !== 'booted') throw new Error('Select a booted device on the requested platform.');
          const report = await runTestFlow(
            driver,
            context.uiCache,
            deviceId,
            args.testSteps,
            controller.signal,
            maxActions,
          );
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

      const baseUrl = await context.hub.ensure({ projectRoot, preview: { platform, deviceId } });
      const target = previewAddress(baseUrl, platform, deviceId, context.windowId, projectRoot, args.appId);
      target.searchParams.set('mode', 'skydive');
      const previewUrl = target.href;

      // The run acts on the device from the Hub, so refs are stale from here on, however it ends.
      context.uiCache.invalidate(platform, deviceId);
      const startedAt = Date.now();
      const startRes = await postSkyDive(baseUrl, 'start', {
        platform,
        deviceId,
        goal,
        steps,
        stopCondition,
        guardrails,
        maxActions,
        timeoutSec,
        config:
          skydiveCfg.provider === 'openrouter'
            ? { provider: 'openrouter', model: skydiveCfg.model, ...(fps ? { fps } : {}) }
            : fps
              ? { fps }
              : undefined,
      });
      const startJson = (await startRes.json()) as {
        ok?: boolean;
        error?: string;
        session?: SkyDiveSessionSnapshot;
      };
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
      let latest: SkyDiveSessionSnapshot | undefined = startJson.session;
      const hardDeadline = Date.now() + (timeoutSec + 6) * 1000;

      while (Date.now() < hardDeadline) {
        await new Promise((r) => setTimeout(r, 350));
        const statusRes = await fetch(`${baseUrl}/api/skydive/status`, { headers: windowHeaders(baseUrl) });
        if (!statusRes.ok) continue;
        const statusJson = (await statusRes.json()) as { session?: SkyDiveSessionSnapshot };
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
        await postSkyDive(baseUrl, 'stop', { sessionId: targetSessionId }).catch(() => undefined);
      }

      context.uiCache.invalidate(platform, deviceId);

      // Capture final downscaled screenshot so the calling Agent immediately sees final state
      let finalScreenshotPath: string | undefined;
      let imageBlocks: Array<{ type: 'image'; data: string; mimeType: string }> | undefined;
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
          avgTurnGapMs: latest?.stats.avgTurnGapMs ?? null,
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
      const res = await postSkyDive(await runningHub(context), 'steer', { text });
      const json = (await res.json()) as Record<string, unknown>;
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
      const res = await postSkyDive(await runningHub(context), 'stop');
      const json = (await res.json()) as Record<string, unknown>;
      return jsonToolResult({ ok: res.ok && Boolean(json.ok), ...json });
    },
  );
}
