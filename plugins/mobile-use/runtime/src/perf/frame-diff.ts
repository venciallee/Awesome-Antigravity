import { readFileSync } from 'node:fs';
import { decodePng, type DecodedPng } from '../utils/png.ts';

export interface FrameHealthAnalysis {
  width: number;
  height: number;
  meanLuminance: number;
  luminanceStdDev: number;
  dominantColorRatio: number;
  isLikelyBlank: boolean;
  isLikelySplash: boolean;
  reason?: string;
}

export interface FrameDiffResult {
  width: number;
  height: number;
  comparedPixels: number;
  changedPixels: number;
  pixelDiffRatio: number;
  meanChannelDelta: number;
  didChange: boolean;
}

export function analyzeDecodedFrame(
  image: DecodedPng,
  options: {
    blankFrameMaxRatio?: number;
    minLuminanceStdDev?: number;
  } = {},
): FrameHealthAnalysis {
  const blankFrameMaxRatio = options.blankFrameMaxRatio ?? 0.94;
  const minLuminanceStdDev = options.minLuminanceStdDev ?? 4.0;

  const { width, height, data } = image;
  const totalPixels = width * height;
  if (totalPixels === 0) {
    return {
      width,
      height,
      meanLuminance: 0,
      luminanceStdDev: 0,
      dominantColorRatio: 1,
      isLikelyBlank: true,
      isLikelySplash: false,
      reason: 'Empty image buffer',
    };
  }

  // Sample up to ~50k pixels evenly for fast O(1)-ish stats on high-DPI Retina frames
  const step = Math.max(1, Math.floor(totalPixels / 50_000));
  let sampled = 0;
  let lumSum = 0;
  let lumSqSum = 0;
  const buckets = new Map<number, number>();

  for (let p = 0; p < totalPixels; p += step) {
    const idx = p * 4;
    const r = data[idx] ?? 0;
    const g = data[idx + 1] ?? 0;
    const b = data[idx + 2] ?? 0;

    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    lumSum += lum;
    lumSqSum += lum * lum;

    // 5-bit per channel quantization (bin width 8) keeps iOS grouped background (#F2F2F7)
    // distinct from white cards (#FFFFFF) while still catching uniform/blank screens.
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
    sampled += 1;
  }

  const meanLuminance = lumSum / sampled;
  const variance = Math.max(0, lumSqSum / sampled - meanLuminance * meanLuminance);
  const luminanceStdDev = Math.sqrt(variance);

  let maxBucket = 0;
  for (const count of buckets.values()) {
    if (count > maxBucket) maxBucket = count;
  }
  const dominantColorRatio = maxBucket / sampled;

  const isLikelyBlank =
    luminanceStdDev < minLuminanceStdDev ||
    dominantColorRatio >= 0.985 ||
    (dominantColorRatio >= blankFrameMaxRatio && luminanceStdDev < 14.0);
  const isLikelySplash =
    !isLikelyBlank && dominantColorRatio >= 0.9 && luminanceStdDev < 18.0;

  let reason: string | undefined;
  if (isLikelyBlank) {
    reason = `Uniform/blank screen detected (dominantColorRatio=${dominantColorRatio.toFixed(3)}, stdDev=${luminanceStdDev.toFixed(2)})`;
  } else if (isLikelySplash) {
    reason = `Possible splash/loading screen (dominantColorRatio=${dominantColorRatio.toFixed(3)}, stdDev=${luminanceStdDev.toFixed(2)})`;
  }

  return {
    width,
    height,
    meanLuminance: Math.round(meanLuminance * 100) / 100,
    luminanceStdDev: Math.round(luminanceStdDev * 100) / 100,
    dominantColorRatio: Math.round(dominantColorRatio * 10000) / 10000,
    isLikelyBlank,
    isLikelySplash,
    reason,
  };
}

export function analyzePngFile(
  filePath: string,
  options?: { blankFrameMaxRatio?: number; minLuminanceStdDev?: number },
): FrameHealthAnalysis {
  const decoded = decodePng(readFileSync(filePath));
  return analyzeDecodedFrame(decoded, options);
}

export function compareDecodedFrames(
  before: DecodedPng,
  after: DecodedPng,
  options: {
    channelDeltaThreshold?: number;
    minPixelDiffRatio?: number;
  } = {},
): FrameDiffResult {
  const channelDeltaThreshold = options.channelDeltaThreshold ?? 12;
  const minPixelDiffRatio = options.minPixelDiffRatio ?? 0.02;

  const width = Math.min(before.width, after.width);
  const height = Math.min(before.height, after.height);
  const totalPixels = width * height;
  if (totalPixels === 0) {
    return {
      width,
      height,
      comparedPixels: 0,
      changedPixels: 0,
      pixelDiffRatio: 0,
      meanChannelDelta: 0,
      didChange: false,
    };
  }

  const stepY = Math.max(1, Math.floor(height / 300));
  const stepX = Math.max(1, Math.floor(width / 300));

  let comparedPixels = 0;
  let changedPixels = 0;
  let deltaSum = 0;

  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const idxA = (y * before.width + x) * 4;
      const idxB = (y * after.width + x) * 4;

      const dr = Math.abs((before.data[idxA] ?? 0) - (after.data[idxB] ?? 0));
      const dg = Math.abs((before.data[idxA + 1] ?? 0) - (after.data[idxB + 1] ?? 0));
      const db = Math.abs((before.data[idxA + 2] ?? 0) - (after.data[idxB + 2] ?? 0));
      const meanDelta = (dr + dg + db) / 3;

      deltaSum += meanDelta;
      if (meanDelta >= channelDeltaThreshold) {
        changedPixels += 1;
      }
      comparedPixels += 1;
    }
  }

  const pixelDiffRatio = comparedPixels > 0 ? changedPixels / comparedPixels : 0;
  const meanChannelDelta = comparedPixels > 0 ? deltaSum / comparedPixels : 0;

  return {
    width,
    height,
    comparedPixels,
    changedPixels,
    pixelDiffRatio: Math.round(pixelDiffRatio * 10000) / 10000,
    meanChannelDelta: Math.round(meanChannelDelta * 100) / 100,
    didChange: pixelDiffRatio >= minPixelDiffRatio,
  };
}

export function comparePngFiles(
  beforePath: string,
  afterPath: string,
  options?: { channelDeltaThreshold?: number; minPixelDiffRatio?: number },
): FrameDiffResult {
  const before = decodePng(readFileSync(beforePath));
  const after = decodePng(readFileSync(afterPath));
  return compareDecodedFrames(before, after, options);
}
