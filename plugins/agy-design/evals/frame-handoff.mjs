import { readFileSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

// Offline handoff, no renderer or package installation. Only serialize validated
// identifiers and frame data. Never insert project code, URLs or paths into TSX.
export function frameHandoff(input) {
  const { width, height, fps, durationInFrames, shots } = input;
  const integer = (x, min, max) => Number.isSafeInteger(x) && x >= min && x <= max;
  assert(integer(width, 1, 8192) && integer(height, 1, 8192), 'Check width and height');
  assert(integer(fps, 1, 120) && integer(durationInFrames, 1, 3600 * fps), 'Check fps and total frames');
  assert(Array.isArray(shots) && shots.length && shots.length <= 256, 'Expected an ordered shot list');
  const names = new Set(),
    inspect = new Set([0, durationInFrames - 1]);
  let cursor = 0,
    priorStart = -1;
  const timings = shots.map(({ id, start, durationInFrames: length, overlap = 0 }) => {
    assert(
      typeof id === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(id) && !names.has(id),
      'Each shot needs a distinct ID',
    );
    names.add(id);
    assert(
      integer(start, 0, durationInFrames - 1) &&
        integer(length, 1, durationInFrames) &&
        start + length <= durationInFrames,
      'Shot outside composition',
    );
    assert(
      integer(overlap, 0, length - 1) && start > priorStart && start + overlap === cursor,
      'Gap, unsorted shot or undeclared overlap',
    );
    priorStart = start;
    cursor = start + length;
    for (const f of [
      start,
      start + Math.floor((length - 1) / 2),
      cursor - 1,
      start - 1,
      start + overlap - 1,
      start + overlap,
    ])
      if (f >= 0 && f < durationInFrames) inspect.add(f);
    return { id, start, durationInFrames: length, overlap };
  });
  assert(cursor === durationInFrames, 'Missing end frames');
  const metadata = { width, height, fps, durationInFrames };
  const code = [
    "import {Sequence, useCurrentFrame} from 'remotion';",
    'export const metadata = ' + JSON.stringify(metadata) + ';',
    'const shots = ' + JSON.stringify(timings, null, 2) + ' as const;',
    'type ShotId = typeof shots[number]["id"];',
    'function Shot({id}: {id: ShotId}) {',
    '  const frame = useCurrentFrame();',
    '  return <div>{id} · {frame}</div>;',
    '}',
    'export function Timeline() {',
    '  return <>{shots.map(s => <Sequence key={s.id} from={s.start} durationInFrames={s.durationInFrames}><Shot id={s.id}/></Sequence>)}</>;',
    '}',
  ].join('\n');
  return { metadata, reviewFrames: [...inspect].sort((a, b) => a - b), tsx: code, rendered: false };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  assert(file && statSync(file).size <= 256 * 1024, 'Supply one small local timeline JSON file');
  console.log(JSON.stringify(frameHandoff(JSON.parse(readFileSync(file, 'utf8'))), null, 2));
}
