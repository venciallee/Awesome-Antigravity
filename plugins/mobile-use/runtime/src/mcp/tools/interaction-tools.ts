import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getArtifactsDir } from '../../config/state.ts';
import {
  assertNormalizedPoint,
  type AppearanceMode,
  type MobileKey,
  type NormalizedPoint,
  type SwipeSegment,
} from '../../drivers/types.ts';
import { pruneUiTree } from '../../drivers/ui-tree.ts';
import type { InputStep } from '../../hub/input-steps.ts';
import { analyzeDecodedFrame } from '../../perf/frame-diff.ts';
import { decodePng, downscaleRgba, encodePng } from '../../utils/png.ts';
import { jsonToolResult, type McpStdioServer } from '../protocol.ts';
import { asPlatform, asString, type MobileUseContext } from './shared.ts';

export function registerInteractionTools(server: McpStdioServer, context: MobileUseContext): void {
  // 7. mobile_screenshot
  server.registerTool(
    {
      name: 'mobile_screenshot',
      description:
        'Capture a screenshot, save the full-resolution PNG to disk, return a 720px-max compressed image for inspection, and report blank/splash screen health.',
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
      const label =
        typeof args.label === 'string'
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
      description:
        'Capture a semantically pruned UI hierarchy (<= 150 nodes) with @eN refs, roles, labels/text, testIds, and normalized [0..1] centers.',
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
        firstRef: context.uiCache.nextRef(),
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
      description:
        'Tap, double-tap, or long-press an element by @eN ref, testId, text, or normalized [0..1] point. Throws STALE_REF if ref is expired.',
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

      let point: NormalizedPoint;
      let resolvedNode: unknown = null;

      if (args.ref || args.testId || args.text) {
        const node = context.uiCache.resolveNode(platform, deviceId, {
          ref: typeof args.ref === 'string' ? args.ref : undefined,
          testId: typeof args.testId === 'string' ? args.testId : undefined,
          text: typeof args.text === 'string' ? args.text : undefined,
        });
        point = { x: node.center[0], y: node.center[1] };
        resolvedNode = node;
      } else if (args.point && typeof args.point === 'object') {
        point = assertNormalizedPoint(args.point as NormalizedPoint);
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
      const segment: SwipeSegment = {
        from: assertNormalizedPoint(args.from as NormalizedPoint),
        to: assertNormalizedPoint(args.to as NormalizedPoint),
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
      description:
        'Type Unicode/CJK-safe text into the focused input (or optionally tap a target ref first), with clearFirst and submit support.',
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
      const typing: InputStep = {
        type: 'text',
        text,
        clearFirst: Boolean(args.clearFirst),
        submit: Boolean(args.submit),
      };

      if (typeof args.ref === 'string' && args.ref.trim()) {
        const { center: [x, y] } = context.uiCache.resolveNode(platform, deviceId, { ref: args.ref });
        // Sent together, so that no other window can move the focus in between.
        await context.hub.input(platform, deviceId, [{ type: 'tap', point: { x, y } }, typing]);
      } else {
        await context.hub.input(platform, deviceId, [typing]);
      }
      context.uiCache.invalidate(platform, deviceId);
      return jsonToolResult({ ok: true, platform, deviceId, typedLength: text.length });
    },
  );

  // 12. mobile_press_key
  server.registerTool(
    {
      name: 'mobile_press_key',
      description:
        'Press a system key (home, back, lock, escape, enter, volume_up, volume_down) and/or switch dark/light appearance.',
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
        args.key as MobileKey | undefined,
        args.appearance as AppearanceMode | undefined,
      );
      context.uiCache.invalidate(platform, deviceId);
      return jsonToolResult({ ok: true, platform, deviceId, detail });
    },
  );
}
