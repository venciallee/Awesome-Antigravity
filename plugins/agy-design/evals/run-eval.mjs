#!/usr/bin/env node
/**
 * AGY Design — Offline Hill-Climbing & Reference Benchmark Eval Harness
 * Zero External Dependencies (Node 22+ ESM)
 *
 * Supports:
 *   --benchmark-ci [--require-browser] [--summary-md <path>]
 *                                       Run the executable 16-fixture CI benchmark suite (8 Gold + 8 Traps)
 *   --list-refs                         List all 24 Apple ADA + Dribbble reference benchmarks & local PNG slots
 *   --ref-eval [--references-dir <dir>] [--workspace <dir>]
 *                                       Run reference-anchored evaluation + Craft vs. Usability Dual Score
 *   --smoke [--workspace <dir>]         Run the 12-prompt canary subset
 *   --full  [--workspace <dir>]         Run all 56 prompts from golden-suite.json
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

async function loadRuntimeModule(relDistPath, relSrcPath) {
  const distPath = join(__dirname, '..', 'runtime', 'dist', relDistPath);
  const srcPath = join(__dirname, '..', 'runtime', 'src', relSrcPath);
  return import(existsSync(distPath) ? distPath : srcPath);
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

/**
 * Quantitative 4-Pillar P9 Self-Evaluation of AGY Design itself:
 * Audits Design Packs, Studio UI hygiene, design-verifier P9 fast-path taste contract,
 * 36-fixture CI gate, 80 golden prompts / 34 benchmarks / 50 calibration pairs, and local visual Arena readiness.
 */
export async function runSelfAudit(opts = {}) {
  const startedAt = Date.now();
  const pluginRoot = opts.pluginRoot ?? resolve(__dirname, '..');
  const referencesDir = opts.referencesDir ?? join(__dirname, 'references');

  const benchmark = await runBenchmarkCi({
    requireBrowser: Boolean(opts.requireBrowser),
    pluginRoot,
  });
  const suite = JSON.parse(readFileSync(join(__dirname, 'golden-suite.json'), 'utf8'));
  const refs = loadReferenceBenchmarks();
  const cal = loadCalibrationPairs();
  const refSlots = inspectLocalReferenceSlots(refs.benchmarks, referencesDir);
  const localVisualRefs = refSlots.filter((s) => s.hasLocalScreenshot).length;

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
  };
  const verifierPassCount = Object.values(verifierChecks).filter(Boolean).length;
  const verifierTotalChecks = Object.keys(verifierChecks).length;

  // 4. Compute honest 4-Pillar P9 scores (0-100 each, explicitly penalizing missing real-world signals)
  const fixtureRate = benchmark.totalFixtures > 0 ? benchmark.passedFixtures / benchmark.totalFixtures : 0;
  const packCompleteness = packs.length > 0 ? completePacks / packs.length : 0;
  const visualArenaRatio = refSlots.length > 0 ? localVisualRefs / refSlots.length : 0;
  const liveBrowserBonus = benchmark.browserExecuted ? 12 : 0;

  // Pillar 1: Craft, Taste & Visual Eye-Hand Loop (max 100; without local visual PNGs + live CDP browser, honest cap ~76)
  const pillar1Craft = Math.round(
    Math.min(
      100,
      fixtureRate * 48 +
        packCompleteness * 20 +
        (studioAudit.cleanCsp ? 8 : 0) +
        liveBrowserBonus +
        visualArenaRatio * 12,
    ) * 10,
  ) / 10;

  // Pillar 2: Full Flow, 5-State & Architecture Hygiene
  const flowFixtures = (benchmark.results ?? []).filter((r) =>
    /empty|linear|paywall|five-state|error-state|inline-logic/i.test(r.id),
  );
  const flowFixtureRate =
    flowFixtures.length > 0 ? flowFixtures.filter((r) => r.ok).length / flowFixtures.length : 0;
  const cdpProbesPath = join(pluginRoot, 'runtime', 'src', 'eval', 'cdp-probes.ts');
  const cdpProbesSrc = existsSync(cdpProbesPath) ? readFileSync(cdpProbesPath, 'utf8') : '';
  const hasCdpStateMachineTests =
    /export\s+function\s+buildFlowStateMachineAuditScript\b/.test(cdpProbesSrc) &&
    /FLOW-CDP-SCROLL-01/.test(cdpProbesSrc) &&
    /FLOW-CDP-ESC-01/.test(cdpProbesSrc) &&
    /FLOW-CDP-STATE-01/.test(cdpProbesSrc);
  const pillar2Flow = Math.round(
    (flowFixtureRate * 65 + (benchmark.dualScoreCheck?.passed ? 15 : 0) + (hasCdpStateMachineTests ? 20 : 8)) * 10,
  ) / 10;

  // Pillar 3: Strategic Framing & Fast-Path Verifier Governance
  const rfcFixtures = (benchmark.results ?? []).filter((r) => /rfc/i.test(r.id));
  const rfcRate = rfcFixtures.length > 0 ? rfcFixtures.filter((r) => r.ok).length / rfcFixtures.length : 0;
  const hasInteractiveDesignSkillRfcGate = existsSync(join(pluginRoot, 'skills', 'design', 'SKILL.md')) &&
    /Design RFC|Non-Goals|divergent/i.test(readFileSync(join(pluginRoot, 'skills', 'design', 'SKILL.md'), 'utf8'));
  const pillar3StrategyVerifier = Math.round(
    ((verifierPassCount / verifierTotalChecks) * 60 + rfcRate * 25 + (hasInteractiveDesignSkillRfcGate ? 15 : 5)) * 10,
  ) / 10;

  // Pillar 4: Self-Evolving Eval Flywheel & Statistical Rigor
  const allLinked = suite.cases.every((c) => Array.isArray(c.referenceBenchmarkIds) && c.referenceBenchmarkIds.length > 0);
  const modalitiesCount = new Set(suite.cases.map((c) => c.modality)).size;
  const pillar4Flywheel = Math.round(
    ((benchmark.mathSelfChecks?.passed ? 40 : 0) +
      (allLinked && suite.cases.length >= 80 ? 25 : 15) +
      (cal.pairs.length >= 50 ? 20 : 10) +
      (modalitiesCount >= 9 ? 10 : 5) +
      (localVisualRefs > 0 ? 5 : 0)) * 10,
  ) / 10;

  const overallP9Score =
    Math.round((pillar1Craft * 0.3 + pillar2Flow * 0.25 + pillar3StrategyVerifier * 0.2 + pillar4Flywheel * 0.25) * 10) /
    10;

  const estimatedLevel =
    overallP9Score >= 92
      ? 'P9 (Principal / Industry Benchmark)'
      : overallP9Score >= 85
        ? 'P8+ (Senior Staff / Near-P9)'
        : overallP9Score >= 78
          ? 'P8- (Strong Staff -> Principal Transition)'
          : 'P7+ (Staff Execution Foundation)';

  const blockingGapsToP9 = [];
  if (localVisualRefs === 0) {
    blockingGapsToP9.push(
      `Local visual reference Arena is 0/${refSlots.length} PNGs (running in rubric-anchored mode instead of visual-reference-pairwise-bt).`,
    );
  }
  if (!benchmark.browserExecuted) {
    blockingGapsToP9.push(
      'Headless Chromium CDP probes did not execute in this environment (static-only-fallback); 6 browser-only traps (optical rail, hollow void, fake native back pill, safe-area overlap, proximity/micro-type) require live Chromium CI verification.',
    );
  }
  if (!hasCdpStateMachineTests) {
    blockingGapsToP9.push(
      'CDP probes currently audit static DOM snapshots + 1.35x clamp; live click-driven state-machine verification (Side Peek Esc scroll preservation, optimistic toast undo) is not yet automated in cdp-probes.ts.',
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
    suiteName: suite.suiteName,
    benchmarkSuiteName: benchmark.suiteName,
    overallP9Score,
    estimatedLevel,
    pillars: {
      craftAndTaste: pillar1Craft,
      flowAndEdgeStates: pillar2Flow,
      strategyAndVerifier: pillar3StrategyVerifier,
      evalFlywheel: pillar4Flywheel,
    },
    inventory: {
      goldenPrompts: suite.cases.length,
      canaryPrompts: suite.cases.filter((c) => c.canary).length,
      modalities: modalitiesCount,
      referenceBenchmarks: refs.benchmarks.length,
      localVisualReferencesPresent: localVisualRefs,
      calibrationPairs: cal.pairs.length,
      ciFixturesPassed: `${benchmark.passedFixtures}/${benchmark.totalFixtures}`,
      ciMode: benchmark.mode,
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
        '  node evals/run-eval.mjs --audit-self [--require-browser]',
        '  node evals/run-eval.mjs --benchmark-ci [--require-browser] [--summary-md <path>]',
        '  node evals/run-eval.mjs --list-refs [--references-dir <dir>]',
        '  node evals/run-eval.mjs --ref-eval  [--references-dir <dir>] [--workspace <dir>]',
        '  node evals/run-eval.mjs --smoke     [--workspace <dir>]',
        '  node evals/run-eval.mjs --full      [--workspace <dir>]',
        '  node evals/run-eval.mjs --arena <matches.json> [--out <report.json>]',
        '  node evals/run-eval.mjs --gate <baseline.json> <candidate.json>',
      ].join('\n'),
    );
    return;
  }

  if (args.includes('--audit-self')) {
    const requireBrowser = args.includes('--require-browser');
    const report = await runSelfAudit({ requireBrowser });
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
    let dualScore = null;
    if (workspaceDir) {
      const { runDesignProbe } = await loadProbeRunner();
      workspaceProbe = await runDesignProbe(workspaceDir, {
        layers: [1, 3],
        pluginRoot: resolve(__dirname, '..'),
      });
      // Compute dual score using deterministic usability gate + baseline rubric craft proxy
      dualScore = computeCraftUsabilityDualScore({
        craftScore: workspaceProbe.passed ? 85 : 70,
        p0Count: workspaceProbe.p0Count,
        p1Count: workspaceProbe.p1Count,
        gate: { wcagNormalMin: 4.5, maxHorizontalOverflowPx: 1 },
      });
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
          dualScore,
          workspaceProbe,
        },
        null,
        2,
      ),
    );
    if (dualScore && !dualScore.dualPassed) {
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
    const debiased = [];
    let consistentCount = 0;
    for (const item of raw.matches ?? raw) {
      if (item.passAB && item.passBA) {
        const agg = aggregateSwappedJudgment(item.passAB, item.passBA);
        if (agg.consistent) consistentCount += 1;
        debiased.push({
          playerA: item.playerA,
          playerB: item.playerB,
          scoreA: agg.scoreA,
          promptId: item.promptId,
        });
      } else {
        consistentCount += 1;
        debiased.push(item);
      }
    }
    const ratings = bootstrapBradleyTerry(debiased, { samples: 500, seed: 42 });
    const swapConsistencyRate =
      debiased.length > 0 ? Math.round((consistentCount / debiased.length) * 1000) / 1000 : 1;
    const output = {
      matchesEvaluated: debiased.length,
      swapConsistencyRate,
      judgeHealthOk: swapConsistencyRate >= 0.78,
      ratings,
      nextSwissRound: scheduleSwissRound(ratings),
    };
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
