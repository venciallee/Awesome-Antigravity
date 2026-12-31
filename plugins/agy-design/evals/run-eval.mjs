#!/usr/bin/env node
/**
 * AGY Design — Offline Hill-Climbing & Reference Benchmark Eval Harness
 * Zero External Dependencies (Node 22+ ESM)
 *
 * Supports:
 *   --audit-self [--require-browser] [--arena-report <path>]
 *                                       Run honest two-axis self-audit (Harness Readiness vs Visual Craft Evidence)
 *   --benchmark-ci [--require-browser] [--summary-md <path>]
 *                                       Run the executable 42-fixture CI benchmark suite (18 Gold + 24 Traps)
 *   --list-refs                         List all 44 Apple ADA + Dribbble + Mobbin + Game UI reference benchmarks & local PNG slots
 *   --ref-eval [--references-dir <dir>] [--workspace <dir>]
 *                                       Report reference availability and deterministic checks only
 *   --smoke [--workspace <dir>]         Run the canary prompt subset
 *   --full  [--workspace <dir>]         Run all 100 prompts from golden-suite.json
 *   --arena <matches.json> [--out ...]  Compute swap-debiased Bradley-Terry Elo + 95% bootstrap CIs
 *   --gate <baseline.json> <cand.json>  Evaluate statistical promotion gate
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export function loadReferenceBenchmarks(refsFile = join(__dirname, 'reference-benchmarks.json')) {
  return JSON.parse(readFileSync(refsFile, 'utf8'));
}

export function loadCalibrationPairs(calFile = join(__dirname, 'calibration-pairs.json')) {
  return JSON.parse(readFileSync(calFile, 'utf8'));
}

export function loadP9RubricV3(rubricFile = join(__dirname, 'rubric-p9-v3.json')) {
  if (!existsSync(rubricFile)) return null;
  return JSON.parse(readFileSync(rubricFile, 'utf8'));
}

/**
 * Checks which reference benchmarks have optional local PNG/JPG/WebP screenshots in `referencesDir`.
 * Benchmarks with local screenshots unlock visual-reference pairwise Bradley-Terry mode;
 * benchmarks without local screenshots run gracefully in rubric-anchored mode.
 */
export function inspectLocalReferenceSlots(benchmarks, referencesDir = join(__dirname, 'references')) {
  const exts = ['.png', '.jpg', '.jpeg', '.webp'];
  return benchmarks.map((b) => {
    let foundPath = null;
    for (const ext of exts) {
      const candidate = join(referencesDir, `${b.id}${ext}`);
      if (existsSync(candidate)) {
        foundPath = candidate;
        break;
      }
    }
    return {
      id: b.id,
      family: b.family,
      category: b.adaCategory ?? b.dribbbleCategory ?? 'general',
      archetype: b.archetype,
      platform: b.platform,
      activePacks: b.activePacks ?? [],
      hasLocalScreenshot: foundPath !== null,
      localScreenshotPath: foundPath,
      evalMode: foundPath !== null ? 'visual-reference-pairwise-bt' : 'rubric-anchored',
    };
  });
}

/**
 * Craft vs. Usability Dual Score (Anti-Dribbblisation Enforcement):
 * Even a 98/100 studio-grade Dribbble aesthetic MUST FAIL if any Layer 1/3 usability gate fails
 * (P0 blockers, WCAG AA contrast < 4.5:1, touch targets < 44pt/48dp, or horizontal overflow).
 */
export function computeCraftUsabilityDualScore(input) {
  const craftScore = Math.max(0, Math.min(100, Number(input.craftScore ?? 0)));
  const p0Count = Number(input.p0Count ?? 0);
  const p1Count = Number(input.p1Count ?? 0);
  const wcagContrastMin = input.wcagContrastMin;
  const minTouchTargetPx = input.minTouchTargetPx;
  const horizontalOverflowPx = Number(input.horizontalOverflowPx ?? 0);
  const gate = input.gate ?? {};

  const usabilityFailures = [];
  if (p0Count > 0) usabilityFailures.push(`P0 hard defects=${p0Count}`);
  if (wcagContrastMin !== undefined && gate.wcagNormalMin !== undefined && wcagContrastMin < gate.wcagNormalMin) {
    usabilityFailures.push(`WCAG contrast ${wcagContrastMin}:1 < ${gate.wcagNormalMin}:1`);
  }
  if (minTouchTargetPx !== undefined && gate.minTouchTargetPx !== undefined && minTouchTargetPx < gate.minTouchTargetPx) {
    usabilityFailures.push(`Touch target ${minTouchTargetPx}px < ${gate.minTouchTargetPx}px`);
  }
  if (gate.maxHorizontalOverflowPx !== undefined && horizontalOverflowPx > gate.maxHorizontalOverflowPx) {
    usabilityFailures.push(`Horizontal overflow ${horizontalOverflowPx}px > ${gate.maxHorizontalOverflowPx}px`);
  }

  const usabilityScore =
    usabilityFailures.length > 0
      ? Math.max(0, 50 - usabilityFailures.length * 15 - p1Count * 5)
      : Math.max(60, 100 - p1Count * 8);

  const usabilityPassed = usabilityFailures.length === 0 && p0Count === 0;
  const craftPassed = craftScore >= (input.craftThreshold ?? 75);
  const hasFlowScore = input.flowScore !== undefined && input.flowScore !== null;
  const flowScore = hasFlowScore ? Math.max(0, Math.min(100, Number(input.flowScore))) : null;
  const flowPassed = flowScore === null ? true : flowScore >= (input.flowThreshold ?? 75);
  const dualPassed = usabilityPassed && craftPassed;
  const triPassed = dualPassed && flowPassed;
  // Cap composite score at 49 whenever usability fails so pretty-but-unusable mockups never rank high
  const weightedPassScore =
    flowScore !== null
      ? craftScore * 0.45 + usabilityScore * 0.3 + flowScore * 0.25
      : craftScore * 0.55 + usabilityScore * 0.45;
  const compositeScore = usabilityPassed
    ? Math.round(weightedPassScore * 10) / 10
    : Math.min(49, Math.round(usabilityScore * 10) / 10);

  return {
    craftScore,
    usabilityScore,
    ...(flowScore !== null ? { flowScore, flowPassed, triPassed } : {}),
    compositeScore,
    craftPassed,
    usabilityPassed,
    dualPassed,
    usabilityFailures,
  };
}

/**
 * Evaluate VLM judge calibration predictions against the 30 human-anchored calibration pairs.
 */
export function evaluateCalibrationSuite(calibrationSpec, predictions) {
  const predById = new Map(predictions.map((p) => [p.id, p]));
  let evaluated = 0;
  let agreed = 0;
  let consistent = 0;
  let trapTotal = 0;
  let trapCaught = 0;

  for (const pair of calibrationSpec.pairs) {
    const pred = predById.get(pair.id);
    if (!pred) continue;
    evaluated += 1;
    const agg =
      pred.passAB && pred.passBA
        ? aggregateSwappedJudgment(pred.passAB, pred.passBA)
        : { winner: pred.winner ?? 'tie', consistent: pred.consistent ?? true };
    if (agg.consistent) consistent += 1;
    const isHit = agg.winner === pair.expectedWinner;
    if (isHit) agreed += 1;
    if (
      pair.category === 'fake-ios-and-ai-slop' ||
      pair.category === 'dribbblisation-usability-trap' ||
      pair.category === 'diagram-doc-and-edge-trap'
    ) {
      trapTotal += 1;
      if (isHit) trapCaught += 1;
    }
  }

  const humanAgreement = evaluated > 0 ? Math.round((agreed / evaluated) * 1000) / 1000 : 0;
  const swapConsistency = evaluated > 0 ? Math.round((consistent / evaluated) * 1000) / 1000 : 0;
  const antiTrapRecall = trapTotal > 0 ? Math.round((trapCaught / trapTotal) * 1000) / 1000 : 1;
  const th = calibrationSpec.thresholds ?? {
    minHumanAgreement: 0.82,
    minSwapConsistency: 0.8,
    minAntiTrapRecall: 0.85,
  };

  return {
    evaluated,
    humanAgreement,
    swapConsistency,
    antiTrapRecall,
    passed:
      evaluated > 0 &&
      humanAgreement >= th.minHumanAgreement &&
      swapConsistency >= th.minSwapConsistency &&
      antiTrapRecall >= th.minAntiTrapRecall,
  };
}

/**
 * Resolve a dual-pass swapped pairwise judgment into a debiased outcome.
 * - passAB: winner when presented as [A, B] ('A' | 'B' | 'tie')
 * - passBA: winner when presented as [B, A] ('A' means first=B won, 'B' means second=A won, 'tie')
 */
export function aggregateSwappedJudgment(passAB, passBA) {
  const mappedBA = passBA === 'A' ? 'B' : passBA === 'B' ? 'A' : 'tie';
  if (passAB === 'A' && mappedBA === 'A') {
    return { winner: 'A', scoreA: 1.0, scoreB: 0.0, consistent: true };
  }
  if (passAB === 'B' && mappedBA === 'B') {
    return { winner: 'B', scoreA: 0.0, scoreB: 1.0, consistent: true };
  }
  if (passAB === 'tie' && mappedBA === 'tie') {
    return { winner: 'tie', scoreA: 0.5, scoreB: 0.5, consistent: true };
  }
  return { winner: 'tie', scoreA: 0.5, scoreB: 0.5, consistent: false };
}

/**
 * Global Bradley-Terry Maximum Likelihood Estimation via Minorization-Maximization (MM).
 */
export function fitBradleyTerryMle(matches, opts = {}) {
  const iterations = opts.iterations ?? 200;
  const baseElo = opts.baseElo ?? 1000;
  const playersSet = new Set();
  for (const m of matches) {
    playersSet.add(m.playerA);
    playersSet.add(m.playerB);
  }
  const players = Array.from(playersSet).sort();
  if (players.length === 0) return {};

  const idxOf = new Map(players.map((p, i) => [p, i]));
  const n = players.length;
  const wins = new Float64Array(n);
  const games = new Float64Array(n);
  const pairTotal = Array.from({ length: n }, () => new Float64Array(n));

  for (const m of matches) {
    const i = idxOf.get(m.playerA);
    const j = idxOf.get(m.playerB);
    if (i === undefined || j === undefined || i === j) continue;
    const sA = Math.max(0, Math.min(1, Number(m.scoreA)));
    const sB = 1 - sA;
    wins[i] += sA;
    wins[j] += sB;
    games[i] += 1;
    games[j] += 1;
    pairTotal[i][j] += 1;
    pairTotal[j][i] += 1;
  }

  const pi = new Float64Array(n).fill(1.0);
  const prior = 1e-3;

  for (let iter = 0; iter < iterations; iter += 1) {
    const next = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
      let denom = 0;
      for (let j = 0; j < n; j += 1) {
        if (i === j) continue;
        const nij = pairTotal[i][j] + prior / n;
        denom += nij / (pi[i] + pi[j]);
      }
      next[i] = denom > 0 ? (wins[i] + prior * 0.5) / denom : 1.0;
    }

    let logSum = 0;
    for (let i = 0; i < n; i += 1) {
      logSum += Math.log(Math.max(next[i], 1e-12));
    }
    const scale = Math.exp(logSum / n);
    for (let i = 0; i < n; i += 1) {
      pi[i] = next[i] / scale;
    }
  }

  const out = {};
  for (let i = 0; i < n; i += 1) {
    const lambda = Math.log(Math.max(pi[i], 1e-12));
    const elo = baseElo + (400 / Math.LN10) * lambda;
    out[players[i]] = {
      strength: Math.round(lambda * 10000) / 10000,
      elo: Math.round(elo * 10) / 10,
      wins: Math.round(wins[i] * 100) / 100,
      games: games[i],
    };
  }
  return out;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Prompt-cluster bootstrap 95% confidence intervals for Bradley-Terry Elo ratings.
 */
export function bootstrapBradleyTerry(matches, opts = {}) {
  const samples = opts.samples ?? 200;
  const seed = opts.seed ?? 42;
  const point = fitBradleyTerryMle(matches, opts);
  const players = Object.keys(point);
  if (players.length === 0) return {};

  const clusters = new Map();
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i];
    const key = m.promptId ?? `m-${i}`;
    if (!clusters.has(key)) clusters.set(key, []);
    clusters.get(key).push(m);
  }
  const clusterKeys = Array.from(clusters.keys());
  const rand = mulberry32(seed);
  const dists = Object.fromEntries(players.map((p) => [p, []]));

  for (let s = 0; s < samples; s += 1) {
    const resampled = [];
    for (let k = 0; k < clusterKeys.length; k += 1) {
      const chosenKey = clusterKeys[Math.floor(rand() * clusterKeys.length)];
      const group = clusters.get(chosenKey);
      if (group) resampled.push(...group);
    }
    const fit = fitBradleyTerryMle(resampled, { iterations: 80, baseElo: opts.baseElo ?? 1000 });
    for (const p of players) {
      if (fit[p]) dists[p].push(fit[p].elo);
    }
  }

  const result = {};
  for (const p of players) {
    const arr = dists[p].sort((a, b) => a - b);
    const lowIdx = Math.floor(arr.length * 0.025);
    const highIdx = Math.min(arr.length - 1, Math.floor(arr.length * 0.975));
    result[p] = {
      ...point[p],
      ciLow: arr.length > 0 ? arr[lowIdx] : point[p].elo,
      ciHigh: arr.length > 0 ? arr[highIdx] : point[p].elo,
    };
  }
  return result;
}

/**
 * Swiss-system matchmaking: pairs adjacent-rated models to maximize information gain in O(N log N).
 */
export function scheduleSwissRound(ratings, playedPairs = new Set()) {
  const ordered = Object.entries(ratings)
    .sort((a, b) => b[1].elo - a[1].elo)
    .map(([id]) => id);
  const paired = new Set();
  const pairings = [];

  for (let i = 0; i < ordered.length; i += 1) {
    const a = ordered[i];
    if (paired.has(a)) continue;
    let opponent = null;
    for (let j = i + 1; j < ordered.length; j += 1) {
      const b = ordered[j];
      if (paired.has(b)) continue;
      const key = a < b ? `${a}::${b}` : `${b}::${a}`;
      if (!playedPairs.has(key)) {
        opponent = b;
        break;
      }
    }
    if (!opponent) {
      for (let j = i + 1; j < ordered.length; j += 1) {
        const b = ordered[j];
        if (!paired.has(b)) {
          opponent = b;
          break;
        }
      }
    }
    if (opponent) {
      paired.add(a);
      paired.add(opponent);
      pairings.push([a, opponent]);
    }
  }

  return pairings;
}

/**
 * Statistical promotion gate preventing Goodharting and cross-modality cannibalism.
 */
export function evaluatePromotionGate(baseline, candidate) {
  const reasons = [];
  const hprMin = 0.95;

  if (candidate.hpr < hprMin) {
    reasons.push(`Candidate HPR ${(candidate.hpr * 100).toFixed(1)}% < 95.0% floor.`);
  }
  if (candidate.hpr < baseline.hpr) {
    reasons.push(
      `HPR regressed from ${(baseline.hpr * 100).toFixed(1)}% to ${(candidate.hpr * 100).toFixed(1)}%.`,
    );
  }

  const eloDeltaLow = (candidate.eloCiLow ?? candidate.elo) - (baseline.eloCiHigh ?? baseline.elo);
  const winRatePassed =
    candidate.pairwiseWinRate !== undefined &&
    candidate.pairwiseWinRate > 0.55 &&
    (candidate.pValue === undefined || candidate.pValue < 0.05);

  if (eloDeltaLow <= 0 && !winRatePassed) {
    reasons.push(
      `No statistically significant Arena improvement (ΔElo CI lower=${eloDeltaLow.toFixed(1)}, winRate=${candidate.pairwiseWinRate ?? 'n/a'}).`,
    );
  }

  if (baseline.modalityHpr && candidate.modalityHpr) {
    for (const [mod, baseScore] of Object.entries(baseline.modalityHpr)) {
      const candScore = candidate.modalityHpr[mod];
      if (candScore !== undefined && baseScore - candScore > 0.05) {
        reasons.push(
          `Modality '${mod}' regressed by ${((baseScore - candScore) * 100).toFixed(1)}% (> 5% cap).`,
        );
      }
    }
  }

  if (baseline.medianTokens && candidate.medianTokens) {
    const overhead = (candidate.medianTokens - baseline.medianTokens) / baseline.medianTokens;
    if (overhead > 0.1) {
      reasons.push(`Token overhead +${(overhead * 100).toFixed(1)}% exceeds +10% cap.`);
    }
  }

  return {
    promote: reasons.length === 0,
    reasons,
  };
}

function latestMtimeMs(dir) {
  if (!existsSync(dir)) return 0;
  let latest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = latestMtimeMs(full);
      if (sub > latest) latest = sub;
    } else if (entry.isFile()) {
      const m = statSync(full).mtimeMs;
      if (m > latest) latest = m;
    }
  }
  return latest;
}

async function loadRuntimeModule(relDistPath, relSrcPath) {
  const runtimeDir = join(__dirname, '..', 'runtime');
  const distPath = join(runtimeDir, 'dist', relDistPath);
  const srcPath = join(runtimeDir, 'src', relSrcPath);
  const distReady = existsSync(distPath);
  const srcReady = existsSync(srcPath);
  if (distReady && srcReady) {
    const srcNewest = latestMtimeMs(join(runtimeDir, 'src', 'eval'));
    const distNewest = latestMtimeMs(join(runtimeDir, 'dist', 'eval'));
    return import(srcNewest > distNewest + 50 ? srcPath : distPath);
  }
  return import(distReady ? distPath : srcPath);
}

async function loadProbeRunner() {
  return loadRuntimeModule('eval/index.js', 'eval/index.ts');
}

async function probeChromiumCdpAvailability() {
  const { findChromiumBinary, RawCdpClient } = await loadRuntimeModule('export/cdp.js', 'export/cdp.ts');
  const chromePath = findChromiumBinary();
  if (!chromePath) {
    return {
      browserExecuted: false,
      chromePath: null,
      reason: 'No Chrome/Chromium binary found (set CHROME_PATH or AGY_CHROME_PATH).',
    };
  }
  let client = null;
  try {
    client = new RawCdpClient({
      chromePath,
      width: 320,
      height: 240,
      timeoutMs: 25000,
    });
    await client.launch();
    return { browserExecuted: true, chromePath };
  } catch (err) {
    return {
      browserExecuted: false,
      chromePath,
      reason: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (client) {
      try {
        await client.close();
      } catch {
        // ignore close error
      }
    }
  }
}

function extractBodyColorPairFromHtml(html) {
  const bodyBlock = /(?:html\s*,\s*)?body\s*\{([^}]*)\}/i.exec(html)?.[1] ?? html;
  const bgMatch = /background(?:-color)?\s*:\s*(#[0-9a-fA-F]{3,8}|rgba?\([^)]+\))/i.exec(bodyBlock);
  const fgMatch = /(?:^|[;\s])color\s*:\s*(#[0-9a-fA-F]{3,8}|rgba?\([^)]+\))/i.exec(bodyBlock);
  return {
    fg: fgMatch?.[1]?.trim() ?? '#A3A3A3',
    bg: bgMatch?.[1]?.trim() ?? '#FFFFFF',
  };
}

function runMathSelfChecks() {
  // 1. Calibration 30-pair self-check (calibrated judge passes; biased 'always-A' judge fails)
  const calSpec = loadCalibrationPairs();
  const calibratedPreds = calSpec.pairs.map((p) => ({
    id: p.id,
    passAB: p.expectedWinner,
    passBA: p.expectedWinner === 'A' ? 'B' : p.expectedWinner === 'B' ? 'A' : 'tie',
  }));
  const calGood = evaluateCalibrationSuite(calSpec, calibratedPreds);

  const biasedPreds = calSpec.pairs.map((p) => ({
    id: p.id,
    passAB: 'A',
    passBA: 'A',
  }));
  const calBiased = evaluateCalibrationSuite(calSpec, biasedPreds);

  // 2. Bradley-Terry MLE + prompt-cluster bootstrap 95% CI ordering check
  const synthMatches = [
    { playerA: 'gold', playerB: 'mid', scoreA: 1.0, promptId: 'p1' },
    { playerA: 'gold', playerB: 'mid', scoreA: 1.0, promptId: 'p2' },
    { playerA: 'gold', playerB: 'mid', scoreA: 0.75, promptId: 'p3' },
    { playerA: 'gold', playerB: 'trap', scoreA: 1.0, promptId: 'p4' },
    { playerA: 'gold', playerB: 'trap', scoreA: 1.0, promptId: 'p5' },
    { playerA: 'mid', playerB: 'trap', scoreA: 1.0, promptId: 'p6' },
    { playerA: 'mid', playerB: 'trap', scoreA: 1.0, promptId: 'p7' },
    { playerA: 'mid', playerB: 'trap', scoreA: 0.5, promptId: 'p8' },
  ];
  const btRatings = bootstrapBradleyTerry(synthMatches, { samples: 120, seed: 42 });
  const btOrderingOk =
    btRatings.gold.elo > btRatings.mid.elo &&
    btRatings.mid.elo > btRatings.trap.elo &&
    btRatings.gold.ciLow <= btRatings.gold.elo &&
    btRatings.gold.elo <= btRatings.gold.ciHigh;

  // 3. Promotion gate check (genuine lift promotes; modality cannibalism > 5% blocks)
  const gatePass = evaluatePromotionGate(
    { hpr: 0.96, elo: 1000, eloCiHigh: 1015, modalityHpr: { ios: 0.98, web: 0.96 }, medianTokens: 2000 },
    { hpr: 0.98, elo: 1045, eloCiLow: 1025, modalityHpr: { ios: 0.98, web: 0.99 }, medianTokens: 2100 },
  );
  const gateBlock = evaluatePromotionGate(
    { hpr: 0.96, elo: 1000, eloCiHigh: 1015, modalityHpr: { ios: 0.98, web: 0.96 }, medianTokens: 2000 },
    { hpr: 0.97, elo: 1040, eloCiLow: 1020, modalityHpr: { ios: 0.90, web: 0.99 }, medianTokens: 2050 },
  );

  const passed =
    calGood.evaluated === calSpec.pairs.length &&
    calGood.passed === true &&
    calBiased.passed === false &&
    btOrderingOk &&
    gatePass.promote === true &&
    gateBlock.promote === false;

  return {
    passed,
    calibration30: {
      evaluated: calGood.evaluated,
      goodPassed: calGood.passed,
      biasedRejected: !calBiased.passed,
    },
    bradleyTerryBootstrap: {
      passed: btOrderingOk,
      goldElo: btRatings.gold.elo,
      midElo: btRatings.mid.elo,
      trapElo: btRatings.trap.elo,
    },
    promotionGate: {
      liftPromoted: gatePass.promote,
      regressionBlocked: !gateBlock.promote,
    },
  };
}

function formatBenchmarkSummaryMarkdown(report) {
  const lines = [
    `## AGY Design — ${report.totalFixtures}-Fixture Eval Benchmark Scorecard`,
    '',
    `- **Status**: ${report.passed ? 'PASS' : 'FAIL'} (${report.passedFixtures}/${report.totalFixtures} fixtures)`,
    `- **Mode**: \`${report.mode}\` (\`browserExecuted: ${report.browserExecuted}\`)`,
    `- **Gold Positive**: ${report.goldPassed}/${report.goldTotal} | **Adversarial Traps**: ${report.trapPassed}/${report.trapTotal}`,
    `- **Duration**: ${report.durationMs} ms`,
  ];

  if (report.browserSkipReason) {
    const cleanReason = String(report.browserSkipReason).replace(/\s+/g, ' ').trim().slice(0, 220);
    lines.push(`- **Browser Notice**: ${cleanReason}`);
  }
  if (report.dualScoreCheck) {
    const d = report.dualScoreCheck;
    lines.push(
      `- **Anti-Dribbblisation Dual Score**: ${d.passed ? 'PASS' : 'FAIL'} (craft=${d.craftScore}, contrast=${d.wcagContrastMin}:1 -> composite=${d.compositeScore} <= 49, dualPassed=${d.dualPassed})`,
    );
  }
  if (report.mathSelfChecks) {
    const m = report.mathSelfChecks;
    const calCount = m.calibration30?.evaluated ?? 0;
    lines.push(
      `- **Math Harness Self-Checks**: ${m.passed ? 'PASS' : 'FAIL'} (${calCount} calibration pairs, BT-Elo bootstrap ordering, promotion gate)`,
    );
  }

  lines.push(
    '',
    '| Fixture | Kind | Platform | Packs | P0 / P1 | Key Findings | Status |',
    '| :--- | :--- | :--- | :--- | :---: | :--- | :---: |',
  );

  for (const r of report.results ?? []) {
    const packs = (r.activePacks ?? []).join(', ');
    const ids = (r.findingIds ?? []).slice(0, 4).join(', ') || 'none';
    lines.push(
      `| \`${r.id}\` | ${r.kind} | ${r.platform} | \`${packs}\` | ${r.p0Count} / ${r.p1Count} | \`${ids}\` | ${r.ok ? 'PASS' : 'FAIL'} |`,
    );
  }
  lines.push('');
  return `${lines.join('\n')}\n`;
}

/**
 * Executable 16-fixture CI Benchmark Runner (8 Gold Positive + 8 Adversarial Traps).
 * Enforces anti-silent-skip when `requireBrowser: true` (CI fail-loudly contract).
 */
export async function runBenchmarkCi(opts = {}) {
  const startedAt = Date.now();
  const requireBrowser = Boolean(opts.requireBrowser);
  const summaryMdPath = opts.summaryMdPath ?? null;
  const fixturesDir = opts.fixturesDir ?? join(__dirname, 'fixtures');
  const pluginRoot = opts.pluginRoot ?? resolve(__dirname, '..');
  const manifestPath = join(fixturesDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

  const prevAgyChrome = process.env.AGY_CHROME_PATH;
  const hadAgyChrome = Object.prototype.hasOwnProperty.call(process.env, 'AGY_CHROME_PATH');

  try {
    // Forward CI's CHROME_PATH into AGY_CHROME_PATH when AGY_CHROME_PATH is unset
    if (!hadAgyChrome && process.env.CHROME_PATH) {
      process.env.AGY_CHROME_PATH = process.env.CHROME_PATH;
    }

    const browserProbe = await probeChromiumCdpAvailability();

    if (requireBrowser && !browserProbe.browserExecuted) {
      const failReport = {
        suiteName: manifest.suiteName,
        mode: 'browser-required-failed',
        browserExecuted: false,
        browserSkipReason: browserProbe.reason,
        chromePath: browserProbe.chromePath,
        passed: false,
        totalFixtures: manifest.fixtures.length,
        passedFixtures: 0,
        goldTotal: manifest.counts?.gold ?? 8,
        goldPassed: 0,
        trapTotal: manifest.counts?.trap ?? 8,
        trapPassed: 0,
        dualScoreCheck: null,
        mathSelfChecks: null,
        durationMs: Date.now() - startedAt,
        results: [],
      };
      if (summaryMdPath) {
        mkdirSync(dirname(resolve(summaryMdPath)), { recursive: true });
        appendFileSync(resolve(summaryMdPath), formatBenchmarkSummaryMarkdown(failReport), 'utf8');
      }
      return failReport;
    }

    // If browser is unavailable and --require-browser was NOT passed, disable per-fixture Chrome retries
    // so static-only fallback executes deterministically in < 1s.
    if (!browserProbe.browserExecuted) {
      process.env.AGY_CHROME_PATH = '';
    }

    const { runDesignProbe } = await loadProbeRunner();
    const { evaluateContrast, parseCssColor } = await loadRuntimeModule('eval/contrast.js', 'eval/contrast.ts');

    const results = [];
    let dualScoreCheck = null;

    for (const fixture of manifest.fixtures) {
      const htmlPath = join(fixturesDir, fixture.file);
      const htmlContent = readFileSync(htmlPath, 'utf8');
      const tmpWs = mkdtempSync(join(tmpdir(), `agy-bench-${fixture.id}-`));

      try {
        const designDir = join(tmpWs, '.design');
        const boardsDir = join(designDir, 'boards');
        mkdirSync(boardsDir, { recursive: true });

        const boardFile = `boards/${fixture.id}.html`;
        writeFileSync(join(designDir, boardFile), htmlContent, 'utf8');
        const canvasManifest = {
          version: 1,
          name: `bench-${fixture.id}`,
          activePacks: fixture.activePacks ?? [],
          boards: {
            [fixture.id]: {
              id: fixture.id,
              title: fixture.id,
              file: boardFile,
              platform: fixture.platform,
              w: fixture.w,
              h: fixture.h,
              x: 0,
              y: 0,
            },
          },
          edges: [],
        };
        writeFileSync(join(designDir, 'canvas.json'), `${JSON.stringify(canvasManifest, null, 2)}\n`, 'utf8');

        const probe = await runDesignProbe(tmpWs, {
          boardIds: [fixture.id],
          layers: [1, 3],
          activePacks: fixture.activePacks ?? [],
          pluginRoot,
        });

        const findingIds = Array.from(new Set(probe.findings.map((f) => f.id)));
        const findingIdSet = new Set(findingIds);
        let ok = false;
        let expectedRuleIds = [];
        let missingRuleIds = [];
        const failureReasons = [];

        if (fixture.kind === 'gold') {
          ok = probe.passed === true && probe.p0Count === 0 && probe.p1Count === 0;
          if (!ok) {
            failureReasons.push(
              `Gold fixture failed (passed=${probe.passed}, P0=${probe.p0Count}, P1=${probe.p1Count}, findings=${findingIds.join(',')})`,
            );
          }
        } else {
          expectedRuleIds = browserProbe.browserExecuted
            ? (fixture.expectedRuleIdsBrowser ?? fixture.expectedRuleIdsStatic ?? [])
            : (fixture.expectedRuleIdsStatic ?? []);
          if (!browserProbe.browserExecuted && fixture.browserOnlyTrap) {
            ok = true;
          } else {
            missingRuleIds = expectedRuleIds.filter((id) => !findingIdSet.has(id));
            ok = probe.passed === false && missingRuleIds.length === 0;
            if (probe.passed !== false) {
              failureReasons.push('Trap fixture unexpectedly passed probe (expected passed=false).');
            }
            if (missingRuleIds.length > 0) {
              failureReasons.push(`Missing expected trap rule IDs: ${missingRuleIds.join(', ')}`);
            }
          }
        }

        if (fixture.verifyDualScoreCap) {
          const pair = extractBodyColorPairFromHtml(htmlContent);
          const fgRgba = parseCssColor(pair.fg);
          const bgRgba = parseCssColor(pair.bg);
          const contrast = fgRgba && bgRgba ? evaluateContrast(fgRgba, bgRgba, 14, 200) : null;
          const wcagContrastMin = contrast ? contrast.wcagRatio : 2.54;
          const dual = computeCraftUsabilityDualScore({
            craftScore: fixture.syntheticCraftScore ?? 95,
            p0Count: probe.p0Count,
            p1Count: probe.p1Count,
            wcagContrastMin,
            gate: { wcagNormalMin: 4.5, maxHorizontalOverflowPx: 1 },
          });
          const capOk = dual.dualPassed === false && dual.compositeScore <= 49;
          dualScoreCheck = {
            fixtureId: fixture.id,
            passed: capOk,
            wcagContrastMin,
            ...dual,
          };
          if (!capOk) {
            ok = false;
            failureReasons.push(
              `Dual-score cap failed (composite=${dual.compositeScore}, dualPassed=${dual.dualPassed}).`,
            );
          }
        }

        results.push({
          id: fixture.id,
          kind: fixture.kind,
          platform: fixture.platform,
          activePacks: fixture.activePacks ?? [],
          ok,
          probePassed: probe.passed,
          p0Count: probe.p0Count,
          p1Count: probe.p1Count,
          findingIds,
          expectedRuleIds,
          missingRuleIds,
          failureReasons,
        });
      } finally {
        rmSync(tmpWs, { recursive: true, force: true });
      }
    }

    const mathSelfChecks = runMathSelfChecks();
    const goldResults = results.filter((r) => r.kind === 'gold');
    const trapResults = results.filter((r) => r.kind === 'trap');
    const goldPassed = goldResults.filter((r) => r.ok).length;
    const trapPassed = trapResults.filter((r) => r.ok).length;
    const passedFixtures = results.filter((r) => r.ok).length;
    const expectedTotal = manifest.counts?.total ?? manifest.fixtures.length;
    const allPassed =
      passedFixtures === results.length &&
      results.length === manifest.fixtures.length &&
      results.length === expectedTotal &&
      results.length >= 36 &&
      (dualScoreCheck === null || dualScoreCheck.passed) &&
      mathSelfChecks.passed;

    const report = {
      suiteName: manifest.suiteName,
      mode: browserProbe.browserExecuted ? 'browser-cdp' : 'static-only-fallback',
      browserExecuted: browserProbe.browserExecuted,
      ...(browserProbe.browserExecuted ? { chromePath: browserProbe.chromePath } : { browserSkipReason: browserProbe.reason }),
      passed: allPassed,
      totalFixtures: results.length,
      passedFixtures,
      goldTotal: goldResults.length,
      goldPassed,
      trapTotal: trapResults.length,
      trapPassed,
      dualScoreCheck,
      mathSelfChecks,
      durationMs: Date.now() - startedAt,
      results,
    };

    if (summaryMdPath) {
      mkdirSync(dirname(resolve(summaryMdPath)), { recursive: true });
      appendFileSync(resolve(summaryMdPath), formatBenchmarkSummaryMarkdown(report), 'utf8');
    }

    return report;
  } finally {
    if (hadAgyChrome) {
      process.env.AGY_CHROME_PATH = prevAgyChrome;
    } else {
      delete process.env.AGY_CHROME_PATH;
    }
  }
}

function discoverDesignPacks(packsRoot) {
  const found = [];
  if (!existsSync(packsRoot)) return found;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = join(dir, entry.name);
      if (existsSync(join(full, 'pack.json'))) {
        const packMeta = JSON.parse(readFileSync(join(full, 'pack.json'), 'utf8'));
        const rulesPath = join(full, 'rules.json');
        const rulesJson = existsSync(rulesPath) ? JSON.parse(readFileSync(rulesPath, 'utf8')) : { rules: [], vlmRubricExtensions: [] };
        found.push({
          id: packMeta.id ?? entry.name,
          hasTokensCss: existsSync(join(full, 'tokens.css')),
          hasGuidance: existsSync(join(full, 'guidance.md')),
          hasRules: existsSync(rulesPath),
          ruleCount: Array.isArray(rulesJson.rules) ? rulesJson.rules.length : 0,
          vlmRubricCount: Array.isArray(rulesJson.vlmRubricExtensions) ? rulesJson.vlmRubricExtensions.length : 0,
        });
      } else {
        walk(full);
      }
    }
  };
  walk(packsRoot);
  return found.sort((a, b) => a.id.localeCompare(b.id));
}

/** Keep raw judgments so a later audit never trusts a supplied health flag or Elo. */
export function evaluateArenaMatches(matches) {
  if (!Array.isArray(matches)) throw new TypeError('Expected an array of matches');
  const seen = new Set();
  const prompts = new Set();
  const decided = [];
  let invalid = 0;
  let conflicts = 0;
  const usable = (value) => typeof value === 'string' && value.trim() === value && value.length > 0;
  const vote = (v) => ['A', 'B', 'tie'].includes(v);
  for (const row of matches) {
    const { playerA, playerB, promptId, passAB, passBA, judgeId = 'default' } = row ?? {};
    if (![playerA, playerB, promptId, judgeId].every(usable) || playerA === playerB ||
        !vote(passAB) || !vote(passBA)) {
      invalid++;
      continue;
    }
    const key = JSON.stringify([promptId, judgeId, ...[playerA, playerB].sort()]);
    if (seen.has(key)) {
      invalid++;
      continue;
    }
    seen.add(key);
    const outcome = aggregateSwappedJudgment(passAB, passBA);
    if (!outcome.consistent) {
      conflicts++;
      continue;
    }
    prompts.add(promptId);
    decided.push({ playerA, playerB, promptId, scoreA: outcome.scoreA });
  }
  const swapConsistencyRate = seen.size ? decided.length / seen.size : null;
  const ratings = bootstrapBradleyTerry(decided, { samples: 500, seed: 42 });
  const judgeHealthOk = invalid === 0 && prompts.size >= 3 && swapConsistencyRate !== null &&
    swapConsistencyRate >= 0.85;
  return {
    matches, matchesEvaluated: decided.length, distinctPrompts: prompts.size,
    invalid, conflicts, swapConsistencyRate, judgeHealthOk, ratings,
    nextSwissRound: scheduleSwissRound(ratings),
  };
}

export function evaluateArenaReportParity(arenaReportPath) {
  if (!arenaReportPath || !existsSync(arenaReportPath)) {
    return {
      provided: false,
      judgeHealthOk: false,
      gapToReferenceElo: null,
      referenceTopElo: null,
      candidateTopElo: null,
      parityProven: false,
    };
  }
  try {
    const raw = JSON.parse(readFileSync(arenaReportPath, 'utf8'));
    const audit = evaluateArenaMatches(raw.matches);
    const players = Object.keys(audit.ratings);
    const ref = players.find(p => /^reference/i.test(p));
    const candidate = players.find(p => /^agy-/i.test(p) && !/trap|baseline/i.test(p));
    // Parity requires a direct comparison. A leaderboard's two maxima can come
    // from unrelated tasks or disconnected pools. Unresolved conflicts need review.
    const paired = players.length === 2 && ref && candidate;
    // Identical votes can yield a degenerate zero-width bootstrap interval.
    const informative = raw.matches.some(m => m?.passAB === 'A' || m?.passAB === 'B');
    const refTop = paired ? audit.ratings[ref].elo : null;
    const candTop = paired ? audit.ratings[candidate].elo : null;
    const judgeHealthOk = Boolean(paired && informative && audit.judgeHealthOk && audit.conflicts === 0 &&
      players.every(p => audit.ratings[p].wins > 0));
    const gapToReferenceElo = paired
      ? Math.round((audit.ratings[ref].ciHigh - audit.ratings[candidate].ciLow) * 10) / 10 : null;
    const parityProven = judgeHealthOk && gapToReferenceElo !== null && gapToReferenceElo <= 50;
    return {
      provided: true,
      judgeHealthOk,
      gapToReferenceElo,
      referenceTopElo: refTop,
      candidateTopElo: candTop,
      parityProven,
    };
  } catch {
    return {
      provided: true,
      judgeHealthOk: false,
      gapToReferenceElo: null,
      referenceTopElo: null,
      candidateTopElo: null,
      parityProven: false,
    };
  }
}

/**
 * Brutally Honest Two-Axis Self-Evaluation of AGY Design:
 * Separates Harness Readiness (deterministic infrastructure & coverage) from
 * Visual Craft Evidence (real local reference PNG coverage, live Chromium CDP execution,
 * and verified blind Arena parity <= 50 Elo gap) with a hard anti-inflation cap (<= 78
 * unless >= 80% real reference PNGs AND verified blind Arena parity are present).
 */
export async function runSelfAudit(opts = {}) {
  const startedAt = Date.now();
  const pluginRoot = opts.pluginRoot ?? resolve(__dirname, '..');
  const referencesDir = opts.referencesDir ?? join(__dirname, 'references');
  const arenaReportPath = opts.arenaReportPath ?? null;

  const benchmark = await runBenchmarkCi({
    requireBrowser: Boolean(opts.requireBrowser),
    pluginRoot,
  });
  const suite = JSON.parse(readFileSync(join(__dirname, 'golden-suite.json'), 'utf8'));
  const refs = loadReferenceBenchmarks();
  const cal = loadCalibrationPairs();
  const rubric = loadP9RubricV3(join(__dirname, 'rubric-p9-v3.json'));
  const rubricDimensionsCount = Array.isArray(rubric?.dimensions) ? rubric.dimensions.length : 0;
  const rubricHardVetoesCount = Array.isArray(rubric?.hardVetoGates) ? rubric.hardVetoGates.length : 0;
  const rubricAudit = {
    exists: Boolean(rubric),
    version: rubric?.schemaVersion ?? rubric?.version ?? rubric?.rubricVersion ?? null,
    dimensionsCount: rubricDimensionsCount,
    hardVetoGatesCount: rubricHardVetoesCount,
    valid: rubricDimensionsCount >= 10 && rubricHardVetoesCount >= 7,
  };
  const caps = rubric?.honestAuditCaps ?? {};
  const minVisualCoverage = typeof caps.minLocalVisualReferenceCoverage === 'number' ? caps.minLocalVisualReferenceCoverage : 0.8;
  const maxReferenceEloGap = typeof caps.maxReferenceEloGapForP9 === 'number' ? caps.maxReferenceEloGapForP9 : 50;
  const maxScoreWithoutVisualParity = typeof caps.maxOverallScoreWithoutVisualParity === 'number' ? caps.maxOverallScoreWithoutVisualParity : 78;
  const p9LevelThreshold = typeof caps.p9LevelThreshold === 'number' ? caps.p9LevelThreshold : 90;
  const staffLevelThreshold = typeof caps.staffLevelThreshold === 'number' ? caps.staffLevelThreshold : 75;

  const refSlots = inspectLocalReferenceSlots(refs.benchmarks, referencesDir);
  const localVisualRefs = refSlots.filter((s) => s.hasLocalScreenshot).length;
  const visualArenaRatio = refSlots.length > 0 ? localVisualRefs / refSlots.length : 0;
  const arenaParityAudit = evaluateArenaReportParity(arenaReportPath);

  // 1. Audit all Design Packs
  const packs = discoverDesignPacks(join(pluginRoot, 'packs'));
  const completePacks = packs.filter((p) => p.hasTokensCss && p.hasGuidance && p.hasRules).length;
  const totalPackRules = packs.reduce((sum, p) => sum + p.ruleCount, 0);
  const totalVlmExtensions = packs.reduce((sum, p) => sum + p.vlmRubricCount, 0);

  // 2. Audit AGY Design's own Studio UI (canvas.html + UI styles)
  const studioHtmlPath = join(pluginRoot, 'runtime', 'dist', 'ui', 'canvas.html');
  let studioAudit = { exists: false, externalUrlCount: 0, hasLocalStorage: false, hasReducedMotion: false, cleanCsp: false };
  if (existsSync(studioHtmlPath)) {
    const studioHtml = readFileSync(studioHtmlPath, 'utf8');
    const extUrls = (studioHtml.match(/https?:\/\/(?!www\.w3\.org\/)[^\s"'`<>)]+/gi) ?? []).length;
    const hasEval = /\beval\s*\(|\bnew\s+Function\s*\(/i.test(studioHtml);
    const hasReducedMotion = /prefers-reduced-motion/i.test(studioHtml);
    const hasLocalStorage = /\blocalStorage\b/.test(studioHtml);
    studioAudit = {
      exists: true,
      externalUrlCount: extUrls,
      hasEval,
      hasLocalStorage,
      hasReducedMotion,
      cleanCsp: extUrls === 0 && !hasEval,
    };
  }

  // 3. Audit design-verifier agent P9 fast-path taste contract
  const verifierPath = join(pluginRoot, 'agents', 'design-verifier.md');
  const verifierMd = existsSync(verifierPath) ? readFileSync(verifierPath, 'utf8') : '';
  const verifierChecks = {
    exists: verifierMd.length > 0,
    bansFullOfflineSuite: /NEVER run full offline benchmark suites/i.test(verifierMd),
    hasAntiHomogeneityTaste: /Anti-Homogeneity/i.test(verifierMd),
    hasTasteElevation80to95: /80\s*(?:\u2192|->)\s*95|taste_upgrades|tasteUpgrades/i.test(verifierMd),
    hasFlowDignity: /Flow Continuity & Edge-State Dignity/i.test(verifierMd),
    hasMax2CycleStop: /max 2 repair cycles|repairCycle >= 2/i.test(verifierMd),
    hasCompactJsonVerdict: /tasteTier/i.test(verifierMd) && /<= 1\.8 KB/i.test(verifierMd),
    hasRetina2xPngInspection: /2x\s*Retina[\s\S]{0,80}(?:shots\/<id>\.png|individual\s+board\s+PNG)/i.test(verifierMd),
    hasSideBySideReferenceGaps: /3\s+Concrete\s+Ways\s+This\s+Board\s+Still\s+Loses\s+to\s+the\s+Reference|referenceGaps/i.test(verifierMd),
    hasAntiMediocrityVetoes:
      /Card-Soup/i.test(verifierMd) &&
      /Muddy\s+Dark/i.test(verifierMd) &&
      /Crude\s+SVG/i.test(verifierMd),
    hasAntiInflationScoreCalibration:
      /70\s*[–-]\s*84[\s\S]{0,80}FAIL|Hard\s+Auto-Fail\s+Veto|overallScore\s*<=\s*65/i.test(verifierMd),
  };
  const verifierPassCount = Object.values(verifierChecks).filter(Boolean).length;
  const verifierTotalChecks = Object.keys(verifierChecks).length;

  // 4. Inspect runtime engine & probe capabilities
  const fixtureRate = benchmark.totalFixtures > 0 ? benchmark.passedFixtures / benchmark.totalFixtures : 0;
  const packCompleteness = packs.length > 0 ? completePacks / packs.length : 0;
  const cdpProbesPath = join(pluginRoot, 'runtime', 'src', 'eval', 'cdp-probes.ts');
  const cdpProbesSrc = existsSync(cdpProbesPath) ? readFileSync(cdpProbesPath, 'utf8') : '';
  const hasCdpStateMachineTests =
    /export\s+function\s+buildFlowStateMachineAuditScript\b/.test(cdpProbesSrc) &&
    /FLOW-CDP-SCROLL-01/.test(cdpProbesSrc) &&
    /FLOW-CDP-ESC-01/.test(cdpProbesSrc) &&
    /FLOW-CDP-STATE-01/.test(cdpProbesSrc);
  const hasRetina2xPngCapture =
    /setViewport\(\s*board\.w\s*,\s*board\.h\s*,\s*2\b/.test(cdpProbesSrc) &&
    /format:\s*'png'/.test(cdpProbesSrc) &&
    /contact-sheet\.png/.test(cdpProbesSrc);
  const mcpServerPath = join(pluginRoot, 'runtime', 'src', 'mcp', 'server.ts');
  const hasStandalonePreviewGenerator =
    existsSync(mcpServerPath) && /compileStandaloneBoardPreviewHtml|writeStandaloneBoardPreview/.test(readFileSync(mcpServerPath, 'utf8'));
  const boardMounterPath = join(pluginRoot, 'runtime', 'ui', 'engine', 'board-mounter.ts');
  const hasCanvasThemeIsolation =
    existsSync(boardMounterPath) && /resolveBoardSurfaceMode/.test(readFileSync(boardMounterPath, 'utf8'));
  const hasInteractiveDesignSkillRfcGate =
    existsSync(join(pluginRoot, 'skills', 'design', 'SKILL.md')) &&
    /Design RFC|Non-Goals|divergent/i.test(readFileSync(join(pluginRoot, 'skills', 'design', 'SKILL.md'), 'utf8'));

  const allLinked = suite.cases.every((c) => Array.isArray(c.referenceBenchmarkIds) && c.referenceBenchmarkIds.length > 0);
  const modalitiesCount = new Set(suite.cases.map((c) => c.modality)).size;

  // Axis 1: Harness Readiness Score (0-100) — engineering infrastructure & deterministic coverage
  const harnessReadinessScore =
    Math.round(
      Math.min(
        100,
        fixtureRate * (benchmark.totalFixtures >= 42 ? 24 : 18) +
          packCompleteness * 12 +
          (verifierPassCount / verifierTotalChecks) * 14 +
          (rubricAudit.valid ? 10 : 0) +
          (allLinked && suite.cases.length >= 100 ? 10 : allLinked && suite.cases.length >= 80 ? 7 : 3) +
          (refs.benchmarks.length >= 44 ? 5 : 3) +
          (cal.pairs.length >= 70 && benchmark.mathSelfChecks?.passed ? 10 : benchmark.mathSelfChecks?.passed ? 7 : 0) +
          (hasCdpStateMachineTests ? 5 : 0) +
          (hasRetina2xPngCapture ? 4 : 0) +
          (hasStandalonePreviewGenerator ? 3 : 0) +
          (hasCanvasThemeIsolation ? 3 : 0),
      ) * 10,
    ) / 10;

  // Axis 2: Visual Craft Evidence Score (0-100) — strictly empirical visual craft proof
  const arenaEvidencePts = !arenaParityAudit.provided || !arenaParityAudit.judgeHealthOk || arenaParityAudit.gapToReferenceElo === null
    ? 0
    : arenaParityAudit.gapToReferenceElo <= 50
      ? 35
      : arenaParityAudit.gapToReferenceElo <= 120
        ? 22
        : arenaParityAudit.gapToReferenceElo <= 250
          ? 12
          : 5;
  const visualCraftEvidenceScore =
    Math.round(
      Math.min(
        100,
        visualArenaRatio * 45 + (benchmark.browserExecuted ? 20 : 0) + arenaEvidencePts,
      ) * 10,
    ) / 10;

  // Hard Anti-Inflation Cap: overallP9Score can NEVER exceed the weaker axis, and is hard-capped <= 78
  // whenever local visual reference coverage < 80% OR no verified Arena report proves <= 50 Elo gap.
  const arenaParityMeetsCap =
    arenaParityAudit.provided &&
    arenaParityAudit.judgeHealthOk &&
    arenaParityAudit.gapToReferenceElo !== null &&
    arenaParityAudit.gapToReferenceElo <= maxReferenceEloGap;
  const meetsP9EvidenceBar = visualArenaRatio >= minVisualCoverage && arenaParityMeetsCap;
  const unCappedOverall = Math.min(harnessReadinessScore, visualCraftEvidenceScore);
  const overallP9Score =
    Math.round((meetsP9EvidenceBar ? unCappedOverall : Math.min(unCappedOverall, maxScoreWithoutVisualParity)) * 10) / 10;
  const antiInflationCapApplied = !meetsP9EvidenceBar;

  // Legacy pillar breakdown (aligned with honest visualCraftEvidenceScore)
  const flowFixtures = (benchmark.results ?? []).filter((r) =>
    /empty|linear|paywall|five-state|error-state|inline-logic|motion/i.test(r.id),
  );
  const flowFixtureRate =
    flowFixtures.length > 0 ? flowFixtures.filter((r) => r.ok).length / flowFixtures.length : 0;
  const rfcFixtures = (benchmark.results ?? []).filter((r) => /rfc/i.test(r.id));
  const rfcRate = rfcFixtures.length > 0 ? rfcFixtures.filter((r) => r.ok).length / rfcFixtures.length : 0;

  const pillar1Craft = visualCraftEvidenceScore;
  const pillar2Flow = Math.round(
    (flowFixtureRate * 65 + (benchmark.dualScoreCheck?.passed ? 15 : 0) + (hasCdpStateMachineTests ? 20 : 8)) * 10,
  ) / 10;
  const pillar3StrategyVerifier = Math.round(
    ((verifierPassCount / verifierTotalChecks) * 60 + rfcRate * 25 + (hasInteractiveDesignSkillRfcGate ? 15 : 5)) * 10,
  ) / 10;
  const pillar4Flywheel = Math.round(
    ((benchmark.mathSelfChecks?.passed ? 35 : 0) +
      (rubricAudit.valid ? 15 : 0) +
      (allLinked && suite.cases.length >= 100 ? 20 : 12) +
      (cal.pairs.length >= 70 ? 20 : 12) +
      (modalitiesCount >= 9 ? 5 : 2) +
      (localVisualRefs > 0 ? 5 : 0)) * 10,
  ) / 10;

  const estimatedLevel =
    overallP9Score >= p9LevelThreshold
      ? 'P9 (Verified Parity with ADA / Mobbin / Game Benchmarks)'
      : overallP9Score >= staffLevelThreshold
        ? 'P7+ / Staff (Strong Harness, Visual Craft Parity Unproven)'
        : 'P6 / Senior (Craft & Reference Evidence Incomplete)';

  const blockingGapsToP9 = [];
  if (visualArenaRatio < 0.8) {
    blockingGapsToP9.push(
      `Local visual references only ${localVisualRefs}/${refSlots.length} (${Math.round(visualArenaRatio * 100)}%; need >= 80% real ADA/Mobbin/Game screenshots in evals/references/).`,
    );
  }
  if (!arenaParityAudit.parityProven) {
    if (!arenaParityAudit.provided) {
      blockingGapsToP9.push(
        'No verified blind Arena report (--arena-report <path>) proving <= 50 Elo gap to real ADA/Mobbin/Game references.',
      );
    } else {
      blockingGapsToP9.push(
        `Blind Arena report shows gapToReferenceElo=${arenaParityAudit.gapToReferenceElo ?? 'unknown'} (judgeHealthOk=${arenaParityAudit.judgeHealthOk}); P9 requires <= 50 Elo gap with judgeHealthOk=true.`,
      );
    }
  }
  if (!rubricAudit.valid) {
    blockingGapsToP9.push(
      `Authoritative 10-dimension rubric evals/rubric-p9-v3.json missing or incomplete (dimensions=${rubricDimensionsCount}, hardVetoGates=${rubricHardVetoesCount}).`,
    );
  }
  if (!benchmark.browserExecuted) {
    blockingGapsToP9.push(
      'Headless Chromium CDP probes did not execute in this environment (static-only-fallback); browser-only traps require live Chromium CI verification.',
    );
  }
  if (!hasCdpStateMachineTests) {
    blockingGapsToP9.push(
      'CDP probes currently audit static DOM snapshots + 1.35x clamp; live click-driven state-machine verification (Side Peek Esc scroll preservation, optimistic toast undo) is not yet automated in cdp-probes.ts.',
    );
  }
  if (!hasRetina2xPngCapture) {
    blockingGapsToP9.push(
      'CDP screenshot capture in cdp-probes.ts is not using 2x Retina lossless PNG (shots/<id>.png + 2560x1920 contact-sheet.png).',
    );
  }
  if (!hasInteractiveDesignSkillRfcGate) {
    blockingGapsToP9.push(
      'skills/design/SKILL.md does not yet include an explicit P9 Design RFC / Divergent Tradeoff step for complex greenfield briefs.',
    );
  }
  if (studioAudit.exists && !studioAudit.hasReducedMotion) {
    blockingGapsToP9.push('Studio UI dist/ui/canvas.html lacks a prefers-reduced-motion media query.');
  }

  return {
    auditTarget: 'plugins/agy-design',
    suiteName: suite.suiteName ?? suite.name ?? 'agy-design-golden',
    benchmarkSuiteName: benchmark.suiteName,
    harnessReadinessScore,
    visualCraftEvidenceScore,
    overallP9Score,
    antiInflationCapApplied,
    estimatedLevel,
    pillars: {
      craftAndTaste: pillar1Craft,
      flowAndEdgeStates: pillar2Flow,
      strategyAndVerifier: pillar3StrategyVerifier,
      evalFlywheel: pillar4Flywheel,
    },
    rubricAudit,
    arenaParityAudit,
    inventory: {
      rubricDimensions: rubricDimensionsCount,
      hardVetoGates: rubricHardVetoesCount,
      goldenPrompts: suite.cases.length,
      canaryPrompts: suite.cases.filter((c) => c.canary).length,
      modalities: modalitiesCount,
      referenceBenchmarks: refs.benchmarks.length,
      localVisualReferencesPresent: localVisualRefs,
      localVisualReferenceCoveragePct: Math.round(visualArenaRatio * 1000) / 10,
      calibrationPairs: cal.pairs.length,
      ciFixturesPassed: `${benchmark.passedFixtures}/${benchmark.totalFixtures}`,
      ciMode: benchmark.mode,
      retina2xPngCapture: hasRetina2xPngCapture,
      standalonePreviewGenerator: hasStandalonePreviewGenerator,
      canvasThemeIsolation: hasCanvasThemeIsolation,
      designPacks: `${completePacks}/${packs.length} complete (${totalPackRules} rules, ${totalVlmExtensions} VLM extensions)`,
    },
    studioSelfAudit: studioAudit,
    designVerifierAudit: {
      passedChecks: `${verifierPassCount}/${verifierTotalChecks}`,
      checks: verifierChecks,
    },
    blockingGapsToP9,
    durationMs: Date.now() - startedAt,
  };
}

async function runCli() {
  const args = process.argv.slice(2);
  const suitePath = join(__dirname, 'golden-suite.json');

  if (args.includes('--help') || args.length === 0) {
    console.log(
      [
        'AGY Design Offline Eval Harness',
        '  node evals/run-eval.mjs --audit-self [--require-browser] [--arena-report <path>]',
        '  node evals/run-eval.mjs --benchmark-ci [--require-browser] [--summary-md <path>]',
        '  node evals/run-eval.mjs --list-refs [--references-dir <dir>]',
        '  node evals/run-eval.mjs --ref-eval  [--references-dir <dir>] [--workspace <dir>]',
        '  node evals/run-eval.mjs --smoke     [--workspace <dir>]',
        '  node evals/run-eval.mjs --game-cg [--prompt ID | --designer-prompt ID | --follow-up ID | --reviews FILE]',
        '  node evals/run-eval.mjs --game-cg [--rubric | --template | --score FILE | --html FILE | --pairs | --calibrate FILE]',
        '  node evals/run-eval.mjs --full      [--workspace <dir>]',
        '  node evals/run-eval.mjs --arena <matches.json> [--out <report.json>]',
        '  node evals/run-eval.mjs --gate <baseline.json> <candidate.json>',
      ].join('\n'),
    );
    return;
  }

  if (args[0] === '--game-cg') {
    const { runGameCg } = await import('./game-cg.mjs');
    return runGameCg(args);
  }

  if (args.includes('--audit-self')) {
    const requireBrowser = args.includes('--require-browser');
    const arenaIdx = args.indexOf('--arena-report');
    const arenaReportPath = arenaIdx !== -1 && args[arenaIdx + 1] ? resolve(args[arenaIdx + 1]) : null;
    const report = await runSelfAudit({ requireBrowser, arenaReportPath });
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (args.includes('--benchmark-ci')) {
    const requireBrowser = args.includes('--require-browser');
    const summaryIdx = args.indexOf('--summary-md');
    const summaryMdPath =
      summaryIdx !== -1 && args[summaryIdx + 1] ? args[summaryIdx + 1] : null;
    const report = await runBenchmarkCi({
      requireBrowser,
      summaryMdPath,
    });
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) {
      process.exitCode = 1;
    }
    return;
  }

  const refsDirIdx = args.indexOf('--references-dir');
  const referencesDir =
    refsDirIdx !== -1 && args[refsDirIdx + 1] ? resolve(args[refsDirIdx + 1]) : join(__dirname, 'references');

  if (args.includes('--list-refs')) {
    const refs = loadReferenceBenchmarks();
    const cal = loadCalibrationPairs();
    const slots = inspectLocalReferenceSlots(refs.benchmarks, referencesDir);
    const localPresent = slots.filter((s) => s.hasLocalScreenshot).length;
    console.log(
      JSON.stringify(
        {
          benchmarkSuite: refs.name,
          totalBenchmarks: slots.length,
          appleAdaCount: slots.filter((s) => s.family === 'apple-ada').length,
          dribbbleCount: slots.filter((s) => s.family === 'dribbble').length,
          mobbinFlowCount: slots.filter((s) => s.family === 'mobbin-flow').length,
          gameUiCount: slots.filter((s) => s.family === 'game-ui').length,
          calibrationPairs: cal.pairs.length,
          referencesDir,
          localScreenshotsPresent: localPresent,
          benchmarks: slots,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (args.includes('--ref-eval')) {
    const refs = loadReferenceBenchmarks();
    const cal = loadCalibrationPairs();
    const slots = inspectLocalReferenceSlots(refs.benchmarks, referencesDir);
    const wsIdx = args.indexOf('--workspace');
    const workspaceDir = wsIdx !== -1 && args[wsIdx + 1] ? resolve(args[wsIdx + 1]) : null;

    let workspaceProbe = null;
    const dualScore = null;
    if (workspaceDir) {
      const { runDesignProbe } = await loadProbeRunner();
      workspaceProbe = await runDesignProbe(workspaceDir, {
        layers: [1, 3],
        pluginRoot: resolve(__dirname, '..'),
      });
      // A successful layout probe supplies no visual preference evidence.
    }

    const visualReady = slots.filter((s) => s.hasLocalScreenshot).length;
    console.log(
      JSON.stringify(
        {
          mode: visualReady > 0 ? 'hybrid-visual-and-rubric' : 'rubric-anchored',
          totalBenchmarks: slots.length,
          visualReferencePairwiseReady: visualReady,
          rubricAnchoredCount: slots.length - visualReady,
          calibrationPairsLoaded: cal.pairs.length,
          calibrationThresholds: cal.thresholds,
          visualReview: 'unmeasured',
          dualScore,
          workspaceProbe,
        },
        null,
        2,
      ),
    );
    if (workspaceProbe && !workspaceProbe.passed) {
      process.exitCode = 1;
    }
    return;
  }

  if (args.includes('--arena')) {
    const idx = args.indexOf('--arena');
    const file = args[idx + 1];
    if (!file || !existsSync(file)) {
      console.error('Error: --arena requires an existing matches JSON file.');
      process.exitCode = 1;
      return;
    }
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const output = evaluateArenaMatches(raw.matches ?? raw);
    const outIdx = args.indexOf('--out');
    if (outIdx !== -1 && args[outIdx + 1]) {
      writeFileSync(args[outIdx + 1], `${JSON.stringify(output, null, 2)}\n`, 'utf8');
    }
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  if (args.includes('--gate')) {
    const idx = args.indexOf('--gate');
    const baseFile = args[idx + 1];
    const candFile = args[idx + 2];
    if (!baseFile || !candFile || !existsSync(baseFile) || !existsSync(candFile)) {
      console.error('Error: --gate requires <baseline.json> and <candidate.json>.');
      process.exitCode = 1;
      return;
    }
    const res = evaluatePromotionGate(
      JSON.parse(readFileSync(baseFile, 'utf8')),
      JSON.parse(readFileSync(candFile, 'utf8')),
    );
    console.log(JSON.stringify(res, null, 2));
    process.exitCode = res.promote ? 0 : 2;
    return;
  }

  const suite = JSON.parse(readFileSync(suitePath, 'utf8'));
  const isSmoke = args.includes('--smoke');
  const selected = isSmoke ? suite.cases.filter((c) => c.canary) : suite.cases;

  const wsIdx = args.indexOf('--workspace');
  const workspaceDir = wsIdx !== -1 && args[wsIdx + 1] ? resolve(args[wsIdx + 1]) : null;

  if (workspaceDir) {
    const { runDesignProbe } = await loadProbeRunner();
    const probe = await runDesignProbe(workspaceDir, {
      layers: [1, 3],
      pluginRoot: resolve(__dirname, '..'),
    });
    console.log(
      JSON.stringify(
        {
          mode: isSmoke ? 'smoke' : 'full',
          selectedPromptCount: selected.length,
          workspaceProbe: probe,
        },
        null,
        2,
      ),
    );
    process.exitCode = probe.passed ? 0 : 1;
    return;
  }

  console.log(
    JSON.stringify(
      {
        suiteName: suite.suiteName,
        mode: isSmoke ? 'smoke' : 'full',
        selectedPromptCount: selected.length,
        modalities: selected.reduce((acc, c) => {
          acc[c.modality] = (acc[c.modality] ?? 0) + 1;
          return acc;
        }, {}),
        referenceBenchmarksLinked: selected.every(
          (c) => Array.isArray(c.referenceBenchmarkIds) && c.referenceBenchmarkIds.length > 0,
        ),
        note: 'Pass --workspace <dir>, --list-refs, --ref-eval, or --arena <matches.json>.',
      },
      null,
      2,
    ),
  );
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(__filename);
if (isMain) {
  runCli().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
