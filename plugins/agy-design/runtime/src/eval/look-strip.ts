import type { RawCdpClient } from '../export/cdp.ts';
import { captureJpeg, MAX_LONG_EDGE_PX, shareOfBudget } from './image-budget.ts';

export interface LookFrame {
  /** '0 s', '1 s', '2.5 s', 'click save', 'drag dial' */
  label: string;
  /** Share of the board's pixels that differ from the frame before, 0 to 1, rounded to 4 decimals. null for the first frame. */
  changed: number | null;
}

export interface CapturedFrame {
  label: string;
  png: Buffer;
  before?: Buffer;
  fromAt: boolean;
}

export interface ComposedStrip {
  jpeg: Buffer;
  frames: LookFrame[];
  timed: number;
  still: boolean;
}

interface StripLayout {
  columns: number;
  frameWidth: number;
  frameHeight: number;
  stripWidth: number;
  stripHeight: number;
}

interface StripConfig {
  frameWidth: number;
  frameHeight: number;
  diffThreshold: number;
  diffBandHeight: number;
  minChanged: number;
}

const STRIP_GAP = 12;
const STRIP_LABEL_H = 22;
const DIFF_THRESHOLD = 8;
const DIFF_BAND_H = 512;
const MIN_CHANGED = 0.0001;

function pngUrl(buffer: Buffer): string {
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

/** How to lay out `count` frames so that they are as large as possible in a square of MAX_LONG_EDGE_PX. */
export function frameGrid(
  count: number,
  board: { w: number; h: number },
): { columns: number; rows: number; scale: number } {
  const n = Math.max(1, Math.floor(count));
  let best = { columns: 1, rows: n, scale: 0, raw: -1 };
  for (let columns = 1; columns <= n; columns++) {
    const rows = Math.ceil(n / columns);
    const availW = MAX_LONG_EDGE_PX - STRIP_GAP * (columns + 1);
    const availH = MAX_LONG_EDGE_PX - STRIP_GAP * (rows + 1) - STRIP_LABEL_H * rows;
    const raw = Math.min(availW / (columns * board.w), availH / (rows * board.h));
    if (raw > best.raw) {
      best = { columns, rows, scale: Math.min(1, raw), raw };
    }
  }
  return { columns: best.columns, rows: best.rows, scale: best.scale };
}

function stripStyles(layout: StripLayout): string {
  const cellHeight = layout.frameHeight + STRIP_LABEL_H;
  return `
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: ${layout.stripWidth}px;
      height: ${layout.stripHeight}px;
      overflow: hidden;
      background: #242424;
      color: #ebebeb;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    body {
      display: grid;
      grid-template-columns: repeat(${layout.columns}, ${layout.frameWidth}px);
      grid-auto-rows: ${cellHeight}px;
      gap: ${STRIP_GAP}px;
      padding: ${STRIP_GAP}px;
    }
    .cell {
      display: flex;
      flex-direction: column;
      width: ${layout.frameWidth}px;
      height: ${cellHeight}px;
    }
    .label {
      height: ${STRIP_LABEL_H}px;
      line-height: ${STRIP_LABEL_H - 4}px;
      font-size: 13px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    canvas {
      display: block;
      width: ${layout.frameWidth}px;
      height: ${layout.frameHeight}px;
    }
  `;
}

// Runs inside the strip page. Everything it needs is inside it or passed through `config`.
function installStrip(config: StripConfig): void {
  const canvasA = document.createElement('canvas');
  const canvasB = document.createElement('canvas');
  const rawContextA = canvasA.getContext('2d', { willReadFrequently: true });
  const rawContextB = canvasB.getContext('2d', { willReadFrequently: true });
  if (!rawContextA || !rawContextB) {
    throw new Error('2d canvas context unavailable');
  }
  const contextA: CanvasRenderingContext2D = rawContextA;
  const contextB: CanvasRenderingContext2D = rawContextB;
  let previous: HTMLImageElement | null = null;

  async function loadImage(url: string): Promise<HTMLImageElement> {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  }

  function placeFrame(label: string, image: HTMLImageElement): void {
    const cell = document.createElement('div');
    cell.className = 'cell';
    const title = document.createElement('div');
    title.className = 'label';
    title.textContent = label;
    const canvas = document.createElement('canvas');
    canvas.width = config.frameWidth;
    canvas.height = config.frameHeight;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('2d canvas context unavailable');
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, config.frameWidth, config.frameHeight);
    cell.append(title, canvas);
    document.body.append(cell);
  }

  // Banded reads keep pixel buffers small even on tall boards such as 1440 x 5000.
  function diffImages(first: HTMLImageElement, second: HTMLImageElement): number {
    const width = first.naturalWidth;
    const height = first.naturalHeight;
    if (!width || !height) return 0;
    const band = Math.min(height, config.diffBandHeight);
    if (canvasA.width !== width || canvasA.height !== band) {
      canvasA.width = width;
      canvasB.width = width;
      canvasA.height = band;
      canvasB.height = band;
    }
    let differing = 0;
    let anyDiff = false;
    for (let y = 0; y < height; y += band) {
      const rows = Math.min(band, height - y);
      contextA.clearRect(0, 0, width, rows);
      contextA.drawImage(first, 0, y, width, rows, 0, 0, width, rows);
      contextB.clearRect(0, 0, width, rows);
      contextB.drawImage(second, 0, y, width, rows, 0, 0, width, rows);
      const dataA = contextA.getImageData(0, 0, width, rows).data;
      const dataB = contextB.getImageData(0, 0, width, rows).data;
      for (let i = 0; i < dataA.length; i += 4) {
        const dr = Math.abs(dataA[i]! - dataB[i]!);
        const dg = Math.abs(dataA[i + 1]! - dataB[i + 1]!);
        const db = Math.abs(dataA[i + 2]! - dataB[i + 2]!);
        if (dr > config.diffThreshold || dg > config.diffThreshold || db > config.diffThreshold) {
          differing++;
        } else if (!anyDiff && (dr > 0 || dg > 0 || db > 0 || dataA[i + 3] !== dataB[i + 3])) {
          anyDiff = true;
        }
      }
    }
    // Faint sub-threshold changes still count as motion so slow fades are not marked still.
    if (differing === 0) return anyDiff ? config.minChanged : 0;
    const rounded = Math.round((differing / (width * height)) * 10000) / 10000;
    return Math.max(config.minChanged, rounded);
  }

  Object.assign(window, {
    __look: {
      async addAt(label: string, afterUrl: string, same: boolean): Promise<number | null> {
        const image = await loadImage(afterUrl);
        placeFrame(label, image);
        let changed: number | null = null;
        if (previous !== null) {
          changed = same ? 0 : diffImages(previous, image);
          previous.src = '';
        }
        previous = image;
        return changed;
      },
      async addStep(label: string, beforeUrl: string | null, afterUrl: string, same: boolean): Promise<number> {
        if (previous !== null) {
          previous.src = '';
          previous = null;
        }
        const after = await loadImage(afterUrl);
        placeFrame(label, after);
        if (same || beforeUrl === null) {
          after.src = '';
          return 0;
        }
        const before = await loadImage(beforeUrl);
        const changed = diffImages(before, after);
        before.src = '';
        after.src = '';
        return changed;
      },
      finish(): void {
        if (previous !== null) {
          previous.src = '';
          previous = null;
        }
        canvasA.width = 0;
        canvasA.height = 0;
        canvasB.width = 0;
        canvasB.height = 0;
      },
    },
  });
}

function buildStripPage(layout: StripLayout): string {
  const config: StripConfig = {
    frameWidth: layout.frameWidth,
    frameHeight: layout.frameHeight,
    diffThreshold: DIFF_THRESHOLD,
    diffBandHeight: DIFF_BAND_H,
    minChanged: MIN_CHANGED,
  };
  const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:;";
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <style>${stripStyles(layout)}</style>
</head>
<body>
<script>
(${installStrip.toString()})(${JSON.stringify(config)});
</script>
</body>
</html>`;
}

export async function composeStrip(
  client: RawCdpClient,
  board: { w: number; h: number },
  captured: CapturedFrame[],
  signal: AbortSignal,
): Promise<ComposedStrip> {
  const grid = frameGrid(captured.length, board);
  const frameWidth = Math.max(1, Math.floor(board.w * grid.scale));
  const frameHeight = Math.max(1, Math.floor(board.h * grid.scale));
  const stripWidth = grid.columns * frameWidth + STRIP_GAP * (grid.columns + 1);
  const stripHeight = grid.rows * (frameHeight + STRIP_LABEL_H) + STRIP_GAP * (grid.rows + 1);
  await client.navigate('about:blank');
  await client.setViewport(stripWidth, stripHeight, 2, false);
  await client.setContent(buildStripPage({ columns: grid.columns, frameWidth, frameHeight, stripWidth, stripHeight }));

  const frames: LookFrame[] = [];
  let prevAt: Buffer | null = null;
  let atCount = 0;
  for (const item of captured) {
    signal.throwIfAborted();
    const after = pngUrl(item.png);
    const reference = item.fromAt ? prevAt : item.before;
    const same = reference?.equals(item.png) ?? false;
    const before = same || !item.before ? null : pngUrl(item.before);
    const expression = item.fromAt
      ? `window.__look.addAt(${JSON.stringify(item.label)}, ${JSON.stringify(after)}, ${same})`
      : `window.__look.addStep(${JSON.stringify(item.label)}, ${JSON.stringify(before)}, ${JSON.stringify(after)}, ${same})`;
    const changed = await client.evaluate<number | null>(expression);
    frames.push({ label: item.label, changed });
    if (item.fromAt) {
      prevAt = item.png;
      atCount++;
    }
  }
  await client.evaluate('window.__look.finish()');
  await client.waitReady();
  const jpeg = await captureJpeg(client, { w: stripWidth, h: stripHeight }, shareOfBudget(1), 2);
  const still = atCount > 1 && frames.slice(1, atCount).every((frame) => frame.changed === 0);
  return { jpeg, frames, timed: atCount, still };
}
