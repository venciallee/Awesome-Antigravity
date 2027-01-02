import type { RawCdpClient } from '../export/cdp.ts';

/** All base64 image bytes in one tool result. Leaves room for text below the host's 1 MiB cap. */
export const MAX_INLINE_BASE64_BYTES = 700_000;
export const MAX_LONG_EDGE_PX = 1568;
/** Device pixels per board pixel. Small type and hairlines are unreadable at 1. */
const MAX_SCALE = 2;
export const MAX_INLINE_IMAGES = 4;

const QUALITIES = [80, 70, 60, 50, 40];
const SCALE_STEP = 0.8;
const SCALE_STEPS = 8;

export type EncodingPlan = { kind: 'encode'; quality: number; scale: number } | { kind: 'accept' } | { kind: 'omit' };

export function base64Length(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}

export function shareOfBudget(imageCount: number): number {
  return Math.floor(MAX_INLINE_BASE64_BYTES / Math.max(1, imageCount));
}

/**
 * Says what to do next with one picture. `tried` holds the base64 size of every encoding so far.
 * `scale` is in device pixels per board pixel. Lowers quality first, then scale at the lowest quality. Omits the picture when nothing fits.
 */
export function planEncoding(
  size: { width: number; height: number },
  tried: readonly number[],
  share: number,
): EncodingPlan {
  const last = tried.at(-1);
  if (last !== undefined && last <= share) return { kind: 'accept' };
  const fit = Math.min(MAX_SCALE, MAX_LONG_EDGE_PX / Math.max(size.width, size.height));
  const quality = QUALITIES[tried.length];
  if (quality !== undefined) return { kind: 'encode', quality, scale: fit };
  const smaller = tried.length - QUALITIES.length + 1;
  if (smaller > SCALE_STEPS) return { kind: 'omit' };
  return { kind: 'encode', quality: QUALITIES.at(-1)!, scale: fit * SCALE_STEP ** smaller };
}

/** Takes a JPEG of the current page that fits `share`. Throws when even the smallest does not. */
export async function captureJpeg(
  client: RawCdpClient, board: { w: number; h: number }, share: number, deviceScaleFactor: number,
): Promise<Buffer> {
  const size = { width: board.w, height: board.h };
  const tried: number[] = [];
  for (let jpeg: Buffer = Buffer.alloc(0); ;) {
    const plan = planEncoding(size, tried, share);
    if (plan.kind === 'accept') return jpeg;
    if (plan.kind === 'omit') throw new Error('picture does not fit the size limit');
    jpeg = await client.screenshot({
      format: 'jpeg', quality: plan.quality,
      clip: { x: 0, y: 0, ...size, scale: plan.scale / deviceScaleFactor },
    });
    tried.push(base64Length(jpeg.length));
  }
}
