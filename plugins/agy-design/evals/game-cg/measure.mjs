// Read-only diagnostics on a single design_probe playback. No score or review receipt.
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RawCdpClient } from '../../runtime/dist/export/cdp.js';
import { check, digest, png } from '../visual/core.mjs';

const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const point = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);

function captures(reportFile, boardId) {
  const report = JSON.parse(readFileSync(reportFile, 'utf8'));
  const root = dirname(realpathSync(reportFile));
  const inputSha256 = report.evidence?.[boardId]?.inputSha256;
  check(hash(inputSha256) && report.runId && Array.isArray(report.playback), 'Need a saved HTML playback report');
  const steps = report.playback.filter(s => s.boardId === boardId);
  check(steps.length >= 2 && steps.length <= 64, 'Need 2–64 playback steps for this board');
  return { root, steps, runId: report.runId, inputSha256 };
}

function capturePath(root, frame) {
  check(frame && Number.isFinite(frame.timeMs) && /^playback\/frame-[1-9]\d*\.png$/.test(frame.screenshot),
    'Missing playback frame');
  const path = join(root, frame.screenshot);
  check(realpathSync(path) === path, 'Do not redirect a playback image');
  return path;
}

export function template(reportFile, boardId, kind) {
  check(['light','support'].includes(kind), 'Expected support or light');
  const { root, steps, runId, inputSha256 } = captures(reportFile, boardId);
  return {
    kind, boardId, runId, inputSha256,
    ...(kind === 'light' ? { region: null, threshold: null } : {}),
    samples: steps.map((s,i) => ({
      step: i+1, sha256: png(capturePath(root,s)).hash,
      ...(kind === 'support' ? {contact: null, reference: null} : {}),
    })),
  };
}

function loadFrames(reportFile, plan) {
  const { root, steps, runId, inputSha256 } = captures(reportFile, plan.boardId);
  check(inputSha256 === plan.inputSha256 && runId === plan.runId, 'Expected the original run and board input');
  check(Array.isArray(plan.samples) && plan.samples.length >= 2 && plan.samples.length <= 64, 'Need 2–64 samples');
  let previous = 0;
  let dimensions;
  return plan.samples.map(sample => {
    check(Number.isInteger(sample.step) && sample.step > previous, 'Use increasing one-based steps for this board');
    previous = sample.step;
    const frame = steps[sample.step - 1];
    const path = capturePath(root, frame);
    const { w, h, hash: sha256 } = png(path);
    check(sample.sha256 === sha256, 'Capture changed or missing digest');
    dimensions ??= [w,h];
    check(dimensions[0] === w && dimensions[1] === h, 'Different frame dimensions');
    return { path, w, h, step: sample.step, timeMs: frame.timeMs, sha256, playbackPassed: frame.passed === true };
  });
}

function support(frames, samples) {
  let start, worst = 0, peakStep = frames[0].step;
  const measured = frames.map(({ w, h, step, timeMs }, i) => {
    const { contact, reference } = samples[i];
    check(i === 0 || timeMs > frames[i-1].timeMs, 'Contact samples must advance time');
    for (const p of [contact,reference]) {
      check(point(p) && p[0] >= 0 && p[0] < w && p[1] >= 0 && p[1] < h, 'Point outside the image');
    }
    const x = contact[0] - reference[0], y = contact[1] - reference[1];
    start ??= [x,y];
    const driftPx = Math.hypot(x-start[0], y-start[1]);
    if (driftPx > worst) { worst = driftPx; peakStep = step; }
    return { step, driftPx };
  });
  return { space: 'image pixels relative to a support landmark', peakStep, maxDriftPx: worst, measured };
}

async function light(frames, plan) {
  const { region, threshold } = plan;
  const { w, h } = frames[0];
  check(Array.isArray(region) && region.length === 4 && region.every(Number.isInteger), 'Expected a pixel rectangle');
  const [x,y,width,height] = region;
  check(x >= 0 && y >= 0 && width > 0 && height > 0 && x+width <= w && y+height <= h,
    'Region outside the image');
  check(Number.isInteger(threshold) && threshold > 0 && threshold <= 255, 'Expected a channel threshold in 1–255');
  const client = new RawCdpClient({ width: 640, height: 480 });
  const measured = [];
  try {
    await client.launch();
    // Decode only the captured PNG. Never load the source board or run its script.
    for (const frame of frames) {
      const image = png(frame.path);
      check(image.hash === frame.sha256, 'Capture changed while measuring');
      const counts = await client.evaluate(`(async () => {
        const img = new Image();
        img.src = ${JSON.stringify(image.url)};
        await img.decode();
        const c = document.createElement('canvas');
        c.width = ${width}; c.height = ${height};
        const ctx = c.getContext('2d');
        ctx.drawImage(img, -${x}, -${y});
        const pixels = ctx.getImageData(0,0,c.width,c.height).data;
        let bright = 0, visible = 0;
        for (let i=0; i<pixels.length; i+=4) {
          if (pixels[i+3] !== 255) continue;
          visible++;
          if (Math.min(pixels[i],pixels[i+1],pixels[i+2]) >= ${threshold}) bright++;
        }
        return { bright, visible };
      })()`);
      check(counts.visible > 0, 'No opaque pixels in region');
      measured.push({ step: frame.step, ...counts });
    }
  } finally {
    await client.close();
  }
  return { space: 'opaque screenshot pixels', region, threshold, measured };
}

export async function measure(reportFile, plan) {
  check(['support','light'].includes(plan.kind), 'Expected support or light');
  const frames = loadFrames(reportFile, plan);
  const result = plan.kind === 'support' ? support(frames, plan.samples) : await light(frames, plan);
  return {
    diagnosticOnly: true, kind: plan.kind, boardId: plan.boardId, runId: plan.runId,
    inputSha256: plan.inputSha256, measurementHash: digest(JSON.stringify(plan)),
    frames: frames.map(({path, ...evidence}) => evidence), ...result,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , report, plan, boardId, kind] = process.argv;
  check(report && plan, 'Usage: node evals/game-cg/measure.mjs REPORT.json [--template BOARD light|support | MEASURE.json]');
  const result = plan === '--template' ? template(report, boardId, kind)
    : await measure(report, JSON.parse(readFileSync(plan, 'utf8')));
  console.log(JSON.stringify(result, null, 2));
}
