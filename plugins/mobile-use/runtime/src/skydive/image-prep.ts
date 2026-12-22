import { spawn, type ChildProcess } from 'node:child_process';
import { buildSanitizedHelperEnv } from '../hub/webrtc.ts';
import { decodePng, downscaleRgbaToLongestEdge, encodePng } from '../utils/png.ts';
import type { CapturedFrame } from './types.ts';

export const FAST_STREAM_MAX_IMAGE_EDGE = 512;
export const FAST_STREAM_MAX_IMAGE_BYTES = 40 * 1024;
export const FAST_STREAM_JPEG_RESIZE_TIMEOUT_MS = 150;
const JPEG_WORKER_IDLE_MS = 60_000;
const JPEG_WORKER_READY_TIMEOUT_MS = 8_000;
const JPEG_WORKER_UNAVAILABLE_COOLDOWN_MS = 60_000;
const MAX_JPEG_RESIZE_TIMEOUT_MS = 5_000;

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const PERSISTENT_JPEG_WORKER_SCRIPT = [
  'import base64, io, json, sys',
  'from PIL import Image',
  'resample = getattr(getattr(Image, "Resampling", Image), "BILINEAR", 2)',
  'sys.stdout.write(json.dumps({"ready": True}) + "\\n")',
  'sys.stdout.flush()',
  'for raw_line in sys.stdin:',
  '    line = raw_line.strip()',
  '    if not line:',
  '        continue',
  '    req_id = None',
  '    try:',
  '        req = json.loads(line)',
  '        req_id = req.get("id")',
  '        max_edge = max(64, int(req.get("maxEdge", 512)))',
  '        raw = base64.b64decode(req["data"])',
  '        img = Image.open(io.BytesIO(raw)).convert("RGB")',
  '        w, h = img.size',
  '        longest = max(w, h)',
  '        if longest > max_edge:',
  '            scale = max_edge / float(longest)',
  '            nw = max(1, min(max_edge, int(round(w * scale))))',
  '            nh = max(1, min(max_edge, int(round(h * scale))))',
  '            img = img.resize((nw, nh), resample)',
  '        out = io.BytesIO()',
  '        img.save(out, format="JPEG", quality=75)',
  '        sys.stdout.write(json.dumps({',
  '            "id": req_id,',
  '            "ok": True,',
  '            "data": base64.b64encode(out.getvalue()).decode("ascii"),',
  '        }) + "\\n")',
  '    except Exception:',
  '        sys.stdout.write(json.dumps({"id": req_id, "ok": False}) + "\\n")',
  '    sys.stdout.flush()',
].join('\n');

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface PreparedFastStreamImage {
  bytes: Buffer;
  mimeType: 'image/jpeg' | 'image/png';
  compressed: boolean;
  originalBytes: number;
  finalBytes: number;
  width?: number;
  height?: number;
}

export interface PrepareFastStreamImageOptions {
  maxEdge?: number;
  maxBytes?: number;
  jpegTimeoutMs?: number;
  pythonBin?: string;
  /** Optional custom in-memory JPEG resizer override for testing */
  jpegResizer?: (bytes: Buffer, maxEdge: number, timeoutMs: number) => Promise<Buffer | null>;
}

interface PendingJpegJob {
  resolve: (buf: Buffer | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PersistentJpegWorker {
  readonly pythonBin: string;
  proc: ChildProcess;
  ready: boolean;
  readyPromise: Promise<boolean>;
  closed: boolean;
  nextId: number;
  stdoutBuf: string;
  pending: Map<number, PendingJpegJob>;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

const jpegWorkers = new Map<string, PersistentJpegWorker>();
const unavailablePythonUntil = new Map<string, number>();
let exitHookRegistered = false;

function registerExitHook(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once('exit', () => {
    disposeFastStreamImageResizer();
  });
}

function closeWorker(worker: PersistentJpegWorker, markUnavailable = false): void {
  if (worker.closed) return;
  worker.closed = true;
  if (worker.idleTimer) {
    clearTimeout(worker.idleTimer);
    worker.idleTimer = null;
  }
  if (jpegWorkers.get(worker.pythonBin) === worker) {
    jpegWorkers.delete(worker.pythonBin);
  }
  if (markUnavailable) {
    unavailablePythonUntil.set(worker.pythonBin, Date.now() + JPEG_WORKER_UNAVAILABLE_COOLDOWN_MS);
  }
  for (const job of worker.pending.values()) {
    clearTimeout(job.timer);
    job.resolve(null);
  }
  worker.pending.clear();
  try {
    worker.proc.kill('SIGTERM');
  } catch {
    // Ignore kill error
  }
}

function bumpWorkerIdleTimer(worker: PersistentJpegWorker): void {
  if (worker.idleTimer) {
    clearTimeout(worker.idleTimer);
  }
  worker.idleTimer = setTimeout(() => {
    worker.idleTimer = null;
    if (worker.pending.size === 0) {
      closeWorker(worker, false);
    } else {
      bumpWorkerIdleTimer(worker);
    }
  }, JPEG_WORKER_IDLE_MS);
  worker.idleTimer.unref?.();
}

function getOrStartJpegWorker(pythonBin: string): PersistentJpegWorker | null {
  const existing = jpegWorkers.get(pythonBin);
  if (existing && !existing.closed && !existing.proc.killed && existing.proc.exitCode === null) {
    return existing;
  }
  const blockedUntil = unavailablePythonUntil.get(pythonBin);
  if (blockedUntil !== undefined && Date.now() < blockedUntil) {
    return null;
  }

  registerExitHook();

  let proc: ChildProcess;
  try {
    proc = spawn(pythonBin, ['-u', '-c', PERSISTENT_JPEG_WORKER_SCRIPT], {
      env: buildSanitizedHelperEnv(),
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  } catch {
    unavailablePythonUntil.set(pythonBin, Date.now() + JPEG_WORKER_UNAVAILABLE_COOLDOWN_MS);
    return null;
  }
  proc.unref();

  let resolveReady!: (ok: boolean) => void;
  let readySettled = false;
  const finishReady = (ok: boolean) => {
    if (readySettled) return;
    readySettled = true;
    clearTimeout(readyTimer);
    resolveReady(ok);
  };

  const readyPromise = new Promise<boolean>((resolve) => {
    resolveReady = resolve;
  });

  const worker: PersistentJpegWorker = {
    pythonBin,
    proc,
    ready: false,
    readyPromise,
    closed: false,
    nextId: 1,
    stdoutBuf: '',
    pending: new Map(),
    idleTimer: null,
  };

  const readyTimer = setTimeout(() => {
    finishReady(false);
    closeWorker(worker, true);
  }, JPEG_WORKER_READY_TIMEOUT_MS);
  readyTimer.unref?.();

  proc.stdout?.on('data', (chunk: Buffer) => {
    if (worker.closed) return;
    worker.stdoutBuf += chunk.toString('utf8');
    let nl = worker.stdoutBuf.indexOf('\n');
    while (nl !== -1) {
      const line = worker.stdoutBuf.slice(0, nl).trim();
      worker.stdoutBuf = worker.stdoutBuf.slice(nl + 1);
      if (line) {
        try {
          const msg = JSON.parse(line) as { ready?: boolean; id?: number; ok?: boolean; data?: string };
          if (msg.ready) {
            worker.ready = true;
            unavailablePythonUntil.delete(pythonBin);
            finishReady(true);
            bumpWorkerIdleTimer(worker);
          } else if (typeof msg.id === 'number') {
            const job = worker.pending.get(msg.id);
            if (job) {
              worker.pending.delete(msg.id);
              clearTimeout(job.timer);
              if (msg.ok && typeof msg.data === 'string' && msg.data.length > 0) {
                const out = Buffer.from(msg.data, 'base64');
                job.resolve(out.length >= 4 && out[0] === 0xff && out[1] === 0xd8 ? out : null);
              } else {
                job.resolve(null);
              }
            }
            bumpWorkerIdleTimer(worker);
          }
        } catch {
          // Ignore malformed stdout line
        }
      }
      nl = worker.stdoutBuf.indexOf('\n');
    }
  });

  proc.stdin?.on('error', () => {
    finishReady(false);
    closeWorker(worker, !worker.ready);
  });
  proc.once('error', () => {
    finishReady(false);
    closeWorker(worker, true);
  });
  proc.once('exit', () => {
    const failedBeforeReady = !worker.ready;
    finishReady(false);
    closeWorker(worker, failedBeforeReady);
  });

  jpegWorkers.set(pythonBin, worker);
  bumpWorkerIdleTimer(worker);
  return worker;
}

/**
 * Optionally prewarms the persistent Python PIL worker in the background so even the
 * first pixel-fallback JPEG compresses in ~5-15ms without Python cold-start latency.
 */
export async function prewarmFastStreamImageResizer(
  pythonBin = process.env.MOBILE_USE_WEBRTC_PYTHON ?? 'python3',
): Promise<boolean> {
  const worker = getOrStartJpegWorker(pythonBin);
  if (!worker) return false;
  if (worker.ready) return true;
  return await worker.readyPromise;
}

/**
 * Cleanly terminates any warm persistent JPEG resizer worker processes.
 */
export function disposeFastStreamImageResizer(): void {
  for (const worker of Array.from(jpegWorkers.values())) {
    closeWorker(worker, false);
  }
  jpegWorkers.clear();
  unavailablePythonUntil.clear();
}

/**
 * Reads PNG IHDR dimensions directly from header bytes without inflating IDAT.
 */
export function readPngDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 24 || !PNG_SIGNATURE.equals(bytes.subarray(0, 8))) {
    return null;
  }
  const chunkType = Buffer.from(bytes.subarray(12, 16)).toString('ascii');
  if (chunkType !== 'IHDR') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset + 16, 8);
  const width = view.getUint32(0, false);
  const height = view.getUint32(4, false);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

/**
 * Reads JPEG SOF dimensions from in-memory bytes without decoding pixels.
 */
export function readJpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) break;
    const marker = bytes[offset]!;
    offset += 1;

    // Standalone markers without length
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > bytes.length) break;
    const segLen = ((bytes[offset]! << 8) | bytes[offset + 1]!) >>> 0;
    if (segLen < 2 || offset + segLen > bytes.length) break;

    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segLen >= 7) {
      const height = ((bytes[offset + 3]! << 8) | bytes[offset + 4]!) >>> 0;
      const width = ((bytes[offset + 5]! << 8) | bytes[offset + 6]!) >>> 0;
      if (width > 0 && height > 0) {
        return { width, height };
      }
      return null;
    }
    if (marker === 0xda) {
      // Start of Scan: dimensions should have appeared before SOS
      break;
    }
    offset += segLen;
  }
  return null;
}

/**
 * Fast in-memory JPEG downscaler over stdin/stdout using a persistent Python PIL worker (zero disk I/O).
 * Enforces timeoutMs (150ms default) without killing a warming worker, so subsequent frames finish in ~5-15ms.
 */
export async function downscaleJpegInMemory(
  bytes: Buffer,
  maxEdge = FAST_STREAM_MAX_IMAGE_EDGE,
  timeoutMs = FAST_STREAM_JPEG_RESIZE_TIMEOUT_MS,
  pythonBin = process.env.MOBILE_USE_WEBRTC_PYTHON ?? 'python3',
): Promise<Buffer | null> {
  const budgetMs = Math.max(10, Math.min(MAX_JPEG_RESIZE_TIMEOUT_MS, Math.round(timeoutMs)));
  const deadline = Date.now() + budgetMs;
  const worker = getOrStartJpegWorker(pythonBin);
  if (!worker) return null;

  if (!worker.ready) {
    const remaining = deadline - Date.now();
    if (remaining <= 5) return null;
    const readyWithinBudget = await Promise.race<boolean>([
      worker.readyPromise,
      new Promise<boolean>((resolve) => {
        const t = setTimeout(() => resolve(false), remaining);
        t.unref?.();
      }),
    ]);
    if (!readyWithinBudget || worker.closed) {
      // Leave worker warming in background so the next frame hits a warm PIL process.
      return null;
    }
  }

  const remaining = deadline - Date.now();
  if (remaining <= 5 || worker.closed || !worker.proc.stdin?.writable) {
    return null;
  }

  bumpWorkerIdleTimer(worker);
  const id = worker.nextId++;

  return await new Promise<Buffer | null>((resolve) => {
    const timer = setTimeout(() => {
      if (worker.pending.delete(id)) {
        resolve(null);
      }
    }, remaining);
    timer.unref?.();

    worker.pending.set(id, { resolve, timer });
    try {
      const payload = JSON.stringify({
        id,
        maxEdge: Math.max(64, Math.round(maxEdge)),
        data: bytes.toString('base64'),
      });
      worker.proc.stdin!.write(`${payload}\n`);
    } catch {
      if (worker.pending.delete(id)) {
        clearTimeout(timer);
        resolve(null);
      }
    }
  });
}

/**
 * Prepares a Fast-Stream pixel-fallback frame before base64 encoding:
 * - Passes through frames already within <= 512px longest edge and <= 40 KiB.
 * - Shrinks oversized PNGs in pure JS via decodePng/downscaleRgbaToLongestEdge/encodePng (zero disk I/O).
 * - Shrinks oversized JPEGs in-memory via a persistent Python PIL worker within <= 150ms budget,
 *   safely falling back to passthrough if PIL is unavailable, warming up, or fails.
 */
export async function prepareFastStreamImage(
  frame: Pick<CapturedFrame, 'bytes' | 'mimeType'>,
  options: PrepareFastStreamImageOptions = {},
): Promise<PreparedFastStreamImage> {
  const maxEdge = Math.max(64, Math.round(options.maxEdge ?? FAST_STREAM_MAX_IMAGE_EDGE));
  const maxBytes = Math.max(1024, Math.round(options.maxBytes ?? FAST_STREAM_MAX_IMAGE_BYTES));
  const originalBytes = frame.bytes.length;

  if (frame.mimeType === 'image/png') {
    const dims = readPngDimensions(frame.bytes);
    const longest = dims ? Math.max(dims.width, dims.height) : 0;
    if (originalBytes <= maxBytes && (dims === null || longest <= maxEdge)) {
      return {
        bytes: frame.bytes,
        mimeType: 'image/png',
        compressed: false,
        originalBytes,
        finalBytes: originalBytes,
        ...(dims ? { width: dims.width, height: dims.height } : {}),
      };
    }

    try {
      const decoded = decodePng(frame.bytes);
      const decodedLongest = Math.max(decoded.width, decoded.height);
      const scaled =
        decodedLongest > maxEdge
          ? downscaleRgbaToLongestEdge(decoded, maxEdge)
          : originalBytes > maxBytes && decodedLongest > 256
            ? downscaleRgbaToLongestEdge(decoded, Math.max(256, Math.round(decodedLongest * 0.75)))
            : decoded;
      const encoded = encodePng(scaled);
      const dimensionsReduced = scaled.width < decoded.width || scaled.height < decoded.height;
      if (dimensionsReduced || encoded.length < originalBytes) {
        return {
          bytes: encoded,
          mimeType: 'image/png',
          compressed: true,
          originalBytes,
          finalBytes: encoded.length,
          width: scaled.width,
          height: scaled.height,
        };
      }
    } catch {
      // Safe passthrough on malformed or unsupported PNG
    }

    return {
      bytes: frame.bytes,
      mimeType: 'image/png',
      compressed: false,
      originalBytes,
      finalBytes: originalBytes,
      ...(dims ? { width: dims.width, height: dims.height } : {}),
    };
  }

  // JPEG path
  const dims = readJpegDimensions(frame.bytes);
  const longest = dims ? Math.max(dims.width, dims.height) : 0;
  if (originalBytes <= maxBytes && (dims === null || longest <= maxEdge)) {
    return {
      bytes: frame.bytes,
      mimeType: 'image/jpeg',
      compressed: false,
      originalBytes,
      finalBytes: originalBytes,
      ...(dims ? { width: dims.width, height: dims.height } : {}),
    };
  }

  const timeoutMs = options.jpegTimeoutMs ?? FAST_STREAM_JPEG_RESIZE_TIMEOUT_MS;
  try {
    const resized = options.jpegResizer
      ? await Promise.race([
          options.jpegResizer(frame.bytes, maxEdge, timeoutMs),
          new Promise<null>((r) => {
            const t = setTimeout(() => r(null), Math.max(10, timeoutMs));
            t.unref?.();
          }),
        ])
      : await downscaleJpegInMemory(frame.bytes, maxEdge, timeoutMs, options.pythonBin);

    if (resized && resized.length >= 4 && resized[0] === 0xff && resized[1] === 0xd8) {
      const outDims = readJpegDimensions(resized);
      const dimensionsReduced = Boolean(
        dims && outDims && (outDims.width < dims.width || outDims.height < dims.height),
      );
      if (dimensionsReduced || resized.length < originalBytes) {
        return {
          bytes: resized,
          mimeType: 'image/jpeg',
          compressed: true,
          originalBytes,
          finalBytes: resized.length,
          ...(outDims ? { width: outDims.width, height: outDims.height } : {}),
        };
      }
    }
  } catch {
    // Safe passthrough if resizer throws
  }

  return {
    bytes: frame.bytes,
    mimeType: 'image/jpeg',
    compressed: false,
    originalBytes,
    finalBytes: originalBytes,
    ...(dims ? { width: dims.width, height: dims.height } : {}),
  };
}
