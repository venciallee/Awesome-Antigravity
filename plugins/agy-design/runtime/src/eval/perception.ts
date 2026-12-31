import { RawCdpClient } from '../export/cdp.ts';
import { currentProof } from './proof.ts';
import { initialEvidence } from './review.ts';

// Decode only a frozen PNG in a clean document. Never execute the board during review.
async function studyPixels(data: string, width: number, height: number) {
  const image = new Image();
  image.src = 'data:image/png;base64,' + data;
  await image.decode();
  const source = document.createElement('canvas');
  source.width = width;
  source.height = height;
  const ctx = source.getContext('2d')!;
  ctx.drawImage(image, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  const count = width * height;
  const light = [0, 0, 0, 0, 0],
    sat = [0, 0, 0, 0],
    zones = Array<number>(9).fill(0);
  const palette = new Map<number, number[]>();
  const lum = new Float32Array(count);
  const hues = Array<number>(12).fill(0);
  let cx = 0,
    cy = 0,
    mass = 0,
    edges = 0;
  const groupSize = Math.max(1, Math.min(32, Math.round(Math.min(width, height) * 0.04)));
  for (let i = 0; i < count; i++) {
    const r = pixels[i * 4]!,
      g = pixels[i * 4 + 1]!,
      b = pixels[i * 4 + 2]!;
    const hi = Math.max(r, g, b),
      lo = Math.min(r, g, b),
      y = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 255;
    if (hi - lo >= 32) {
      const hue =
        hi === r ? (g - b) / (hi - lo) : hi === g ? 2 + (b - r) / (hi - lo) : 4 + (r - g) / (hi - lo);
      hues[(Math.round(hue * 2) + 12) % 12]!++;
    }
    lum[i] = y;
    light[Math.min(4, Math.floor(y * 5))]!++;
    sat[hi ? Math.min(3, Math.floor(((hi - lo) / hi) * 4)) : 0]!++;
    const key = ((r >> 3) << 10) + ((g >> 3) << 5) + (b >> 3);
    const v = palette.get(key) ?? [0, 0, 0, 0];
    v[0]!++;
    v[1]! += r;
    v[2]! += g;
    v[3]! += b;
    palette.set(key, v);
  }
  for (let i = 0; i < count; i++) {
    const x = i % width,
      y = Math.floor(i / width),
      l = lum[i]!;
    const d = Math.max(x ? Math.abs(l - lum[i - 1]!) : 0, y ? Math.abs(l - lum[i - width]!) : 0);
    if (d > 0.12) edges++;
    const local =
      Math.abs(l - lum[i + Math.min(width - 1 - x, groupSize)]!) +
      Math.abs(l - lum[i + Math.min(height - 1 - y, groupSize) * width]!);
    const c = i * 4,
      r = pixels[c]!,
      g = pixels[c + 1]!,
      b = pixels[c + 2]!;
    const weight = local + (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
    cx += weight * x;
    cy += weight * y;
    mass += weight;
    zones[Math.floor((y * 3) / height) * 3 + Math.floor((x * 3) / width)]! += weight;
  }
  const pct = (n: number, total = count) => (total ? Number(((100 * n) / total).toFixed(2)) : 0);
  const swatches = [...palette.values()]
    .map((v) => {
      const rgb = v.slice(1).map((n) => Math.round(n / v[0]!));
      return {
        hex: '#' + rgb.map((n) => n.toString(16).padStart(2, '0')).join(''),
        area: pct(v[0]!),
        spread: Math.max(...rgb) - Math.min(...rgb),
      };
    })
    .sort((a, b) => b.area - a.area);
  function picture(kind: string, max: number, filter: string) {
    const scale = Math.min(1, max / Math.max(width, height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(width * scale));
    c.height = Math.max(1, Math.round(height * scale));
    const g = c.getContext('2d')!;
    g.filter = filter;
    g.drawImage(source, 0, 0, c.width, c.height);
    return { kind, width: c.width, height: c.height, data: c.toDataURL('image/png').split(',')[1]! };
  }
  return {
    color: {
      accentHueBands: hues.map((n) => pct(n)),
      swatches: swatches.slice(0, 10),
      chromatic: swatches.filter((s) => s.spread >= 42 && s.area > 0).slice(0, 8),
      lumaBands: light.map((n) => pct(n)),
      saturationBands: sat.map((n) => pct(n)),
    },
    composition: {
      edgePercent: pct(edges),
      contrastCenter: mass ? [pct(cx, mass * width), pct(cy, mass * height)] : null,
      contrastGrid: zones.map((z) => pct(z, mass)),
    },
    pictures: [
      picture('actual', Math.max(width, height), 'none'),
      picture('thumbnail', 192, 'none'),
      picture('gray', 720, 'grayscale(1)'),
      picture('blur', 480, 'blur(6px)'),
    ],
  };
}
export async function perceive(bytes: Buffer, w: number, h: number) {
  if (
    bytes.length > 16 * 1024 * 1024 ||
    bytes.length < 45 ||
    bytes.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
    !Number.isSafeInteger(w) ||
    !Number.isSafeInteger(h) ||
    w < 1 ||
    h < 1 ||
    Math.max(w, h) > 8192 ||
    w * h > 4e6
  )
    throw Error('Expected a bounded PNG viewport');
  const pw = bytes.readUInt32BE(16),
    ph = bytes.readUInt32BE(20);
  if (pw * ph > 16e6 || pw % w || ph % h || pw / w !== ph / h)
    throw Error('PNG dimensions do not match viewport');
  const c = new RawCdpClient({ stableRaster: true });
  try {
    await c.launch();
    return await c.evaluate<Awaited<ReturnType<typeof studyPixels>>>(
      '(' +
        studyPixels.toString() +
        ')(' +
        JSON.stringify(bytes.toString('base64')) +
        ',' +
        w +
        ',' +
        h +
        ')',
    );
  } finally {
    await c.close();
  }
}
export async function look(root: string, id: string, board: string) {
  const check = () => {
    const e = initialEvidence(root, id, board);
    if (currentProof(root, id).status === 'stale') throw Error('Stale design. Repeat the probe.');
    return e;
  };
  const { bytes, source, observation, probe } = check();
  const { marks, errors, outline, reading, surface } = observation;
  const { pictures, color, composition } = await perceive(bytes, marks.viewport[0]!, marks.viewport[1]!);
  if (check().source.reviewHash !== source.reviewHash) throw Error('Changed during inspection');
  const reasons: string[] = [];
  if (marks.document !== 'complete' || marks.fonts !== 'loaded' || marks.missingImages)
    reasons.push('loading or missing assets');
  if (!marks.visibleText && !marks.media && !marks.controls) reasons.push('content not confirmed');
  if (errors.count) reasons.push('runtime errors');
  if (!composition.edgePercent) reasons.push('low-detail capture');
  const packet = {
    source,
    probe,
    marks: { ...marks, reasons },
    errors,
    outline,
    reading,
    surface,
    color,
    composition,
    pictures: pictures.map(({ kind, width, height }) => ({ kind, width, height })),
    scope:
      'Initial viewport only. Four views of one capture. Confirm content and task before judging. No automatic aesthetic approval. Outline is not interaction proof.',
  };
  return { packet, pictures };
}
