import { RawCdpClient } from '../../runtime/dist/export/cdp.js';
import { png, check } from './core.mjs';

// Execute on decoded pixels in a blank local document. Keep spatial detail even for tiny changes.
async function measure(urls) {
  const images = await Promise.all(
    urls.map(async (url) => {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image;
    }),
  );
  const { width, height } = images[0];
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const [a, b] = images.map((image) => {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, width, height).data;
  });
  const tiles = Array.from({ length: 36 }, (_, i) => ({
    row: 1 + Math.floor(i / 6),
    column: 1 + (i % 6),
    changed: 0,
    pixels: 0,
  }));
  let changed = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const pos = (y * width + x) * 4;
      const tile = tiles[Math.floor((6 * y) / height) * 6 + Math.floor((6 * x) / width)];
      tile.pixels++;
      if (
        Math.abs(a[pos] - b[pos]) > 16 ||
        Math.abs(a[pos + 1] - b[pos + 1]) > 16 ||
        Math.abs(a[pos + 2] - b[pos + 2]) > 16 ||
        Math.abs(a[pos + 3] - b[pos + 3]) > 16
      ) {
        tile.changed++;
        changed++;
      }
    }
  for (const tile of tiles) tile.share = tile.changed / (tile.pixels || 1);
  const hotspots = tiles
    .filter((t) => t.changed)
    .sort((l, r) => r.share - l.share)
    .slice(0, 5);
  return { changed, pixels: width * height, share: changed / (width * height), hotspots };
}

export async function fidelity(before, after) {
  const [a, b] = [before, after].map(png);
  check(a.w === b.w && a.h === b.h, 'Match viewport and scale first');
  const browser = new RawCdpClient();
  try {
    await browser.launch();
    const measurement = await browser.evaluate(
      '(' + measure.toString() + ')(' + JSON.stringify([a.url, b.url]) + ')',
    );
    return {
      before: a.hash,
      after: b.hash,
      width: a.w,
      height: a.h,
      ...measurement,
      status: measurement.changed ? 'inspect' : 'within-channel-tolerance',
    };
  } finally {
    await browser.close();
  }
}
