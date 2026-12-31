import type { InteractionResult } from './action-probes.ts';

// Pair within the same replay only. A trigger can appear several times and
// lead to different states, so a matching name alone is insufficient.
export function repairSamples(steps: readonly InteractionResult[], prefix: string) {
  const groups = new Map<string, Map<number, InteractionResult[]>>();
  for (const item of steps) {
    if (item.mode !== 'journey') continue;
    const scales = groups.get(item.boardId) ?? new Map<number, InteractionResult[]>();
    const scale = item.narrowScale ?? 0;
    const sequence = scales.get(scale) ?? [];
    sequence.push(item);
    scales.set(scale, sequence);
    groups.set(item.boardId, scales);
  }
  const samples: Array<{
    board: string;
    click: string;
    step: number;
    textScale: number;
    image: string;
    repair: NonNullable<InteractionResult['repair']>;
    previous?: string;
    passing?: string;
  }> = [];
  for (const [board, scales] of groups) {
    for (const [scale, sequence] of scales) {
      for (const [i, item] of sequence.entries()) {
        const { repair, screenshot } = item;
        if (!repair || item.passed || !screenshot) continue;
        const peer = [1, 0, 2]
          .map((k) => scales.get(k)?.[i])
          .find((s) => s?.passed && s.click === item.click && s.screenshot);
        const prev = sequence[i - 1];
        const previous = prev?.returnScreenshot ?? prev?.revealed?.at(-1)?.screenshot ?? prev?.screenshot;
        samples.push({
          board,
          click: item.click,
          step: i + 1,
          textScale: scale || 1,
          image: prefix + screenshot,
          repair,
          ...(previous ? { previous: prefix + previous } : {}),
          ...(peer?.screenshot ? { passing: prefix + peer.screenshot } : {}),
        });
      }
    }
  }
  // Give each failure kind and scale a turn before repeated controls.
  const kinds = new Set<string>();
  const sizes = new Set<string>();
  const first: typeof samples = [],
    otherSizes: typeof samples = [],
    rest: typeof samples = [];
  for (const sample of samples) {
    const kind = sample.repair.kind;
    const size = JSON.stringify([kind, sample.textScale, sample.repair.viewport]);
    if (!kinds.has(kind)) first.push(sample);
    else if (!sizes.has(size)) otherSizes.push(sample);
    else rest.push(sample);
    kinds.add(kind);
    sizes.add(size);
  }
  return first.concat(otherSizes, rest).slice(0, 6);
}
