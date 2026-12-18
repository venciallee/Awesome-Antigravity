import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeDecodedFrame, compareDecodedFrames } from '../src/perf/frame-diff.ts';
import { decodePng, downscaleRgba, encodePng, type DecodedPng } from '../src/utils/png.ts';

function makeSolidImage(width: number, height: number, r: number, g: number, b: number): DecodedPng {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = 255;
  }
  return { width, height, data };
}

function makeRichImage(width: number, height: number, offset = 0): DecodedPng {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const stripe = ((y + offset) % 24) < 12;
      data[idx] = stripe ? 30 : 230;
      data[idx + 1] = (x * 3) & 0xff;
      data[idx + 2] = ((y + offset) * 5) & 0xff;
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

test('pure-JS PNG encode/decode round-trips and downscaleRgba caps width to 720px', () => {
  const original = makeRichImage(1080, 1920);
  const encoded = encodePng(original);
  const decoded = decodePng(encoded);

  assert.equal(decoded.width, 1080);
  assert.equal(decoded.height, 1920);
  assert.equal(decoded.data[0], original.data[0]);

  const scaled = downscaleRgba(decoded, 720);
  assert.equal(scaled.width, 720);
  assert.equal(scaled.height, 1280);
});

test('analyzeDecodedFrame detects blank white screen vs rich UI and light-mode iOS Settings', () => {
  const blank = analyzeDecodedFrame(makeSolidImage(100, 200, 255, 255, 255));
  assert.equal(blank.isLikelyBlank, true);
  assert.equal(blank.dominantColorRatio, 1);
  assert.equal(blank.luminanceStdDev, 0);

  const rich = analyzeDecodedFrame(makeRichImage(100, 200));
  assert.equal(rich.isLikelyBlank, false);
  assert.ok(rich.luminanceStdDev > 20);

  // Simulate iOS light-mode Settings: #F2F2F7 background + #FFFFFF grouped cards + dark text
  const lightUi = makeSolidImage(100, 200, 242, 242, 247);
  for (let y = 30; y < 170; y++) {
    for (let x = 8; x < 92; x++) {
      const idx = (y * 100 + x) * 4;
      const isText = (y % 20 === 0 || y % 20 === 1) && x > 20 && x < 75;
      lightUi.data[idx] = isText ? 28 : 255;
      lightUi.data[idx + 1] = isText ? 28 : 255;
      lightUi.data[idx + 2] = isText ? 30 : 255;
    }
  }
  const lightAnalysis = analyzeDecodedFrame(lightUi);
  assert.equal(lightAnalysis.isLikelyBlank, false);
  assert.ok(lightAnalysis.luminanceStdDev > 25);
});

test('compareDecodedFrames distinguishes identical frames from scrolled frames', () => {
  const frameA = makeRichImage(120, 240, 0);
  const frameASame = makeRichImage(120, 240, 0);
  const frameB = makeRichImage(120, 240, 12);

  const sameDiff = compareDecodedFrames(frameA, frameASame);
  assert.equal(sameDiff.didChange, false);
  assert.equal(sameDiff.pixelDiffRatio, 0);

  const scrollDiff = compareDecodedFrames(frameA, frameB);
  assert.equal(scrollDiff.didChange, true);
  assert.ok(scrollDiff.pixelDiffRatio > 0.5);
});
