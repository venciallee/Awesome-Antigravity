/** Pure measurements for controlled world experiments. Data must come from a
 * trusted observer. A numerical match alone says nothing about visible motion. */
function quantile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * fraction) - 1];
}

const rms = values => Math.sqrt(values.reduce((sum, x) => sum + x * x, 0) / values.length);

/**
 * F protocol. Samples use world +X, distances relative to the corresponding
 * bone, and the same pose/time in the no-wind control. Exclude transition
 * frames. The clock is simulated seconds, not rendered frame number.
 */
export function measureWind(samples, noiseFloor) {
  if (!Array.isArray(samples) || !Number.isFinite(noiseFloor) || noiseFloor <= 0 ||
      samples.some((s, i) => !s || ![s.t, s.anchorError, s.height, s.tipA, s.tipB,
        s.controlA, s.controlB].every(Number.isFinite) || s.anchorError < 0 || s.height <= 0 ||
        (i > 0 && s.t <= samples[i - 1].t))) return null;
  const window = (start, end) => samples.filter(s => s.t >= start && s.t < end);
  const windows = [[4,6], [8,10], [10.5,11.5], [14,15]];
  const groups = windows.map(([start, end]) => window(start, end));
  // Require coverage near both boundaries and across the whole observation
  // window. Two convenient frames cannot stand in for a continuous trace.
  if (groups.some((rows, i) => rows.length < 3 ||
      rows[0].t - windows[i][0] > 0.1 || windows[i][1] - rows.at(-1).t > 0.1 ||
      rows.some((row, j) => j && row.t - rows[j - 1].t > 0.101))) return null;
  const tip = key => {
    const [positive, negative, early, late] = groups.map(group =>
      group.map(row => row['tip' + key] - row['control' + key]));
    const left = quantile(positive, 0.5);
    const right = quantile(negative, 0.5);
    const initialRms = rms(early);
    const finalRms = rms(late);
    return {
      positiveMedian: left, negativeMedian: right, initialRms, finalRms,
      oppositeWindowSigns: left > noiseFloor && right < -noiseFloor,
      settles: finalRms <= noiseFloor || finalRms < initialRms,
    };
  };
  const freeEndA = tip('A');
  const freeEndB = tip('B');
  return {
    maxAnchorP95OverHeight: quantile(samples.map(row => row.anchorError / row.height), 0.95),
    freeEndA, freeEndB,
    windOffConverges: freeEndA.settles && freeEndB.settles,
  };
}

/** G20: one group per observed touchdown beat, with transitions removed.
 * Only the specified walk and diagonal trot are compared. */
export function measureGait(walk, trot) {
  const legs = ['LF', 'RF', 'LH', 'RH'];
  const valid = cycles => Array.isArray(cycles) && cycles.length >= 3 &&
    cycles.every(cycle => Array.isArray(cycle) && cycle.length &&
      cycle.every(group => Array.isArray(group) && group.length && group.every(leg => legs.includes(leg))) &&
      cycle.flat().length === 4 && new Set(cycle.flat()).size === 4);
  if (!valid(walk) || !valid(trot)) return null;
  const beats = cycles => cycles.every(c => c.length === cycles[0].length) ? cycles[0].length : 'mixed';
  const pairs = trot.map(c => c.map(group => legs.filter(leg => group.includes(leg)).join('+')).sort());
  return {
    walk: { stableBeatsPerCycle: beats(walk) },
    trot: {
      stableBeatsPerCycle: beats(trot),
      pairsCanonical: pairs.every(c => c.join('/') === pairs[0].join('/')) ? pairs[0] : [],
    },
  };
}
