import { join } from 'node:path';
import {
  resolveThresholds,
  type ProjectThresholds,
} from '../config/project.ts';
import { getArtifactsDir } from '../config/state.ts';
import type { MobileDriver, SwipeSegment } from '../drivers/types.ts';
import { sleep } from '../utils/exec.ts';
import {
  analyzePngFile,
  comparePngFiles,
  type FrameDiffResult,
  type FrameHealthAnalysis,
} from './frame-diff.ts';
import { parseGfxInfo, type GfxInfoMetrics } from './gfxinfo.ts';

export const DEFAULT_SCROLL_SWIPES: SwipeSegment[] = [
  { label: 'slow_browse', from: { x: 0.5, y: 0.78 }, to: { x: 0.5, y: 0.28 }, durationMs: 600 },
  { label: 'fast_fling', from: { x: 0.5, y: 0.80 }, to: { x: 0.5, y: 0.20 }, durationMs: 160 },
  { label: 'reverse_fling', from: { x: 0.5, y: 0.25 }, to: { x: 0.5, y: 0.78 }, durationMs: 200 },
  { label: 'top_settle', from: { x: 0.5, y: 0.30 }, to: { x: 0.5, y: 0.70 }, durationMs: 300 },
];

export interface ScrollBenchRequest {
  deviceId: string;
  packageOrBundleId: string;
  swipes?: SwipeSegment[];
  mode?: 'fast' | 'deep';
  refreshRateHz?: 60 | 120;
  thresholds?: ProjectThresholds;
  projectThresholds?: ProjectThresholds;
}

export interface ScrollBenchResult {
  platform: MobileDriver['platform'];
  deviceId: string;
  packageOrBundleId: string;
  mode: 'fast' | 'deep';
  refreshRateHz: 60 | 120;
  passed: boolean;
  violations: string[];
  gfxinfo?: GfxInfoMetrics;
  iosDeepTrace?: {
    hitchTimeRatioMsPerSec: number | null;
    tracePath: string;
    detail: string;
  };
  frameChecks: {
    before: FrameHealthAnalysis;
    mid: FrameHealthAnalysis;
    after: FrameHealthAnalysis;
    beforeToMidDiff: FrameDiffResult;
    beforeToAfterDiff: FrameDiffResult;
    uiTreeChanged: boolean | null;
  };
  artifacts: {
    beforeScreenshot: string;
    midScreenshot: string;
    afterScreenshot: string;
  };
}

async function safeTreeSignature(driver: MobileDriver, deviceId: string): Promise<string | null> {
  try {
    const raw = await driver.getRawUiTree(deviceId);
    const items = raw
      .filter((n) => n.visible && (n.text || n.label))
      .slice(0, 12)
      .map((n) => `${n.role}:${n.label ?? n.text ?? ''}@${n.bounds.y.toFixed(2)}`);
    return items.join('|');
  } catch {
    return null;
  }
}

export async function runScrollBenchmark(
  driver: MobileDriver,
  request: ScrollBenchRequest,
): Promise<ScrollBenchResult> {
  const swipes = request.swipes && request.swipes.length > 0 ? request.swipes : DEFAULT_SCROLL_SWIPES;
  const mode = request.mode ?? 'fast';
  const refreshRateHz = request.refreshRateHz ?? 60;
  const thresholds = resolveThresholds(request.projectThresholds, request.thresholds);

  const stamp = `${driver.platform}-${Date.now()}`;
  const outDir = getArtifactsDir();
  const beforePath = join(outDir, `bench-${stamp}-before.png`);
  const midPath = join(outDir, `bench-${stamp}-mid.png`);
  const afterPath = join(outDir, `bench-${stamp}-after.png`);

  if (driver.resetPerfCounters) {
    await driver.resetPerfCounters(request.deviceId, request.packageOrBundleId);
  }

  await driver.takeScreenshot(request.deviceId, beforePath);
  const treeBefore = await safeTreeSignature(driver, request.deviceId);

  const midIndex = Math.max(0, Math.floor(swipes.length / 2) - 1);
  let midCaptured = false;

  const executeSwipes = async () => {
    for (let i = 0; i < swipes.length; i++) {
      await driver.swipe(request.deviceId, swipes[i]!);
      await sleep(220);
      if (i === midIndex && !midCaptured) {
        await driver.takeScreenshot(request.deviceId, midPath);
        midCaptured = true;
      }
    }
    if (!midCaptured) {
      await driver.takeScreenshot(request.deviceId, midPath);
    }
    await sleep(300);
  };

  let iosDeepTrace: ScrollBenchResult['iosDeepTrace'];
  if (mode === 'deep' && driver.recordAnimationHitches) {
    const estimatedSec = Math.max(5, Math.ceil(swipes.reduce((s, x) => s + x.durationMs + 400, 1500) / 1000));
    iosDeepTrace = await driver.recordAnimationHitches(request.deviceId, estimatedSec, executeSwipes);
  } else {
    await executeSwipes();
  }

  await driver.takeScreenshot(request.deviceId, afterPath);
  const treeAfter = await safeTreeSignature(driver, request.deviceId);

  let gfxinfo: GfxInfoMetrics | undefined;
  if (driver.collectGfxInfo) {
    const rawGfx = await driver.collectGfxInfo(request.deviceId, request.packageOrBundleId);
    gfxinfo = parseGfxInfo(rawGfx, refreshRateHz);
  }

  const beforeHealth = analyzePngFile(beforePath, {
    blankFrameMaxRatio: thresholds.blankFrameMaxRatio,
    minLuminanceStdDev: thresholds.minLuminanceStdDev,
  });
  const midHealth = analyzePngFile(midPath, {
    blankFrameMaxRatio: thresholds.blankFrameMaxRatio,
    minLuminanceStdDev: thresholds.minLuminanceStdDev,
  });
  const afterHealth = analyzePngFile(afterPath, {
    blankFrameMaxRatio: thresholds.blankFrameMaxRatio,
    minLuminanceStdDev: thresholds.minLuminanceStdDev,
  });

  const beforeToMidDiff = comparePngFiles(beforePath, midPath, {
    minPixelDiffRatio: thresholds.minPixelDiffRatio,
  });
  const beforeToAfterDiff = comparePngFiles(beforePath, afterPath, {
    minPixelDiffRatio: thresholds.minPixelDiffRatio,
  });
  const uiTreeChanged =
    treeBefore !== null && treeAfter !== null ? treeBefore !== treeAfter : null;

  const violations: string[] = [];

  if (!beforeToMidDiff.didChange && !beforeToAfterDiff.didChange && uiTreeChanged !== true) {
    violations.push(
      `No real scroll detected (midDiff=${beforeToMidDiff.pixelDiffRatio}, afterDiff=${beforeToAfterDiff.pixelDiffRatio} < ${thresholds.minPixelDiffRatio}).`,
    );
  }
  if (beforeHealth.isLikelyBlank || midHealth.isLikelyBlank || afterHealth.isLikelyBlank) {
    violations.push('Blank or monochrome frame detected during scroll sequence.');
  }

  if (gfxinfo) {
    if (gfxinfo.jankyPercent > thresholds.jankyPercent) {
      violations.push(
        `Android jankyPercent ${gfxinfo.jankyPercent}% exceeds threshold ${thresholds.jankyPercent}%.`,
      );
    }
    const p95Limit = refreshRateHz === 120 ? thresholds.p95Ms120Hz : thresholds.p95Ms60Hz;
    if (gfxinfo.p95Ms > p95Limit) {
      violations.push(`Android p95 frame time ${gfxinfo.p95Ms}ms exceeds ${refreshRateHz}Hz limit ${p95Limit}ms.`);
    }
  }

  if (
    iosDeepTrace?.hitchTimeRatioMsPerSec !== null &&
    iosDeepTrace?.hitchTimeRatioMsPerSec !== undefined &&
    iosDeepTrace.hitchTimeRatioMsPerSec > thresholds.hitchTimeRatioMsPerSec
  ) {
    violations.push(
      `iOS Hitch Time Ratio ${iosDeepTrace.hitchTimeRatioMsPerSec} ms/s exceeds threshold ${thresholds.hitchTimeRatioMsPerSec} ms/s.`,
    );
  }

  return {
    platform: driver.platform,
    deviceId: request.deviceId,
    packageOrBundleId: request.packageOrBundleId,
    mode,
    refreshRateHz,
    passed: violations.length === 0,
    violations,
    gfxinfo,
    iosDeepTrace,
    frameChecks: {
      before: beforeHealth,
      mid: midHealth,
      after: afterHealth,
      beforeToMidDiff,
      beforeToAfterDiff,
      uiTreeChanged,
    },
    artifacts: {
      beforeScreenshot: beforePath,
      midScreenshot: midPath,
      afterScreenshot: afterPath,
    },
  };
}
