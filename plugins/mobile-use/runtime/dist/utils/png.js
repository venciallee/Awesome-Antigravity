import { deflateSync, inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

                             
                
                 
                                               
                   
 

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf            )         {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ (buf[i] ?? 0)) & 0xff]  ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a        , b        , c        )         {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Pure-JS PNG decoder for 8-bit non-interlaced Grayscale, RGB, Grayscale+Alpha, and RGBA PNGs.
 * Covers all standard screenshots produced by `simctl io screenshot` and `adb exec-out screencap -p`.
 */
export function decodePng(buffer            )             {
  if (buffer.length < 24 || !PNG_SIGNATURE.equals(buffer.subarray(0, 8))) {
    throw new Error('Invalid PNG signature');
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks               = [];

  let offset = 8;
  while (offset + 8 <= buffer.length) {
    const view = new DataView(buffer.buffer, buffer.byteOffset + offset, 8);
    const length = view.getUint32(0, false);
    const type = Buffer.from(buffer.subarray(offset + 4, offset + 8)).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) {
      throw new Error(`Truncated PNG chunk: ${type}`);
    }

    if (type === 'IHDR') {
      const ihdr = new DataView(buffer.buffer, buffer.byteOffset + dataStart, length);
      width = ihdr.getUint32(0, false);
      height = ihdr.getUint32(4, false);
      bitDepth = ihdr.getUint8(8);
      colorType = ihdr.getUint8(9);
      interlace = ihdr.getUint8(12);
    } else if (type === 'IDAT') {
      idatChunks.push(buffer.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0) {
    throw new Error('PNG missing valid IHDR dimensions');
  }
  if (bitDepth !== 8 || interlace !== 0) {
    throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, interlace=${interlace})`);
  }

  let bytesPerPixel        ;
  if (colorType === 0) bytesPerPixel = 1;
  else if (colorType === 2) bytesPerPixel = 3;
  else if (colorType === 4) bytesPerPixel = 2;
  else if (colorType === 6) bytesPerPixel = 4;
  else throw new Error(`Unsupported PNG colorType=${colorType}`);

  const compressed = Buffer.concat(idatChunks);
  const inflated = inflateSync(compressed);
  const stride = width * bytesPerPixel;
  if (inflated.length < height * (stride + 1)) {
    throw new Error('Inflated PNG payload is shorter than expected');
  }

  const reconstructed = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)] ?? 0;
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const raw = inflated[rowIn + x] ?? 0;
      const a = x >= bytesPerPixel ? (reconstructed[rowOut + x - bytesPerPixel] ?? 0) : 0;
      const b = y > 0 ? (reconstructed[rowOut - stride + x] ?? 0) : 0;
      const c = (x >= bytesPerPixel && y > 0)
        ? (reconstructed[rowOut - stride + x - bytesPerPixel] ?? 0)
        : 0;
      let val        ;
      if (filter === 0) val = raw;
      else if (filter === 1) val = (raw + a) & 0xff;
      else if (filter === 2) val = (raw + b) & 0xff;
      else if (filter === 3) val = (raw + ((a + b) >>> 1)) & 0xff;
      else if (filter === 4) val = (raw + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Unsupported PNG filter type ${filter}`);
      reconstructed[rowOut + x] = val;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  if (bytesPerPixel === 4) {
    rgba.set(reconstructed);
  } else {
    for (let i = 0, p = 0; i < width * height; i++, p += 4) {
      if (bytesPerPixel === 3) {
        const s = i * 3;
        rgba[p] = reconstructed[s] ?? 0;
        rgba[p + 1] = reconstructed[s + 1] ?? 0;
        rgba[p + 2] = reconstructed[s + 2] ?? 0;
        rgba[p + 3] = 255;
      } else if (bytesPerPixel === 1) {
        const g = reconstructed[i] ?? 0;
        rgba[p] = g;
        rgba[p + 1] = g;
        rgba[p + 2] = g;
        rgba[p + 3] = 255;
      } else {
        const s = i * 2;
        const g = reconstructed[s] ?? 0;
        rgba[p] = g;
        rgba[p + 1] = g;
        rgba[p + 2] = g;
        rgba[p + 3] = reconstructed[s + 1] ?? 255;
      }
    }
  }

  return { width, height, data: rgba };
}

function makeChunk(type        , data            )         {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Pure-JS 8-bit RGBA PNG encoder.
 */
export function encodePng(image            )         {
  const { width, height, data } = image;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 6 });

  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Downscales an RGBA image proportionally so its width is at most `maxWidth`.
 */
export function downscaleRgba(image            , maxWidth        )             {
  if (maxWidth <= 0 || image.width <= maxWidth) {
    return image;
  }
  const scale = maxWidth / image.width;
  const outW = Math.max(1, Math.round(image.width * scale));
  const outH = Math.max(1, Math.round(image.height * scale));
  const out = new Uint8Array(outW * outH * 4);

  for (let y = 0; y < outH; y++) {
    const srcY = Math.min(image.height - 1, Math.floor(y / scale));
    for (let x = 0; x < outW; x++) {
      const srcX = Math.min(image.width - 1, Math.floor(x / scale));
      const srcIdx = (srcY * image.width + srcX) * 4;
      const dstIdx = (y * outW + x) * 4;
      out[dstIdx] = image.data[srcIdx] ?? 0;
      out[dstIdx + 1] = image.data[srcIdx + 1] ?? 0;
      out[dstIdx + 2] = image.data[srcIdx + 2] ?? 0;
      out[dstIdx + 3] = image.data[srcIdx + 3] ?? 255;
    }
  }

  return { width: outW, height: outH, data: out };
}

/**
 * Downscales an RGBA image proportionally so its longest edge is at most `maxEdge`.
 */
export function downscaleRgbaToLongestEdge(image            , maxEdge        )             {
  const longest = Math.max(image.width, image.height);
  if (maxEdge <= 0 || longest <= maxEdge) {
    return image;
  }
  const scale = maxEdge / longest;
  const outW = Math.max(1, Math.min(maxEdge, Math.round(image.width * scale)));
  const outH = Math.max(1, Math.min(maxEdge, Math.round(image.height * scale)));
  const out = new Uint8Array(outW * outH * 4);

  for (let y = 0; y < outH; y++) {
    const srcY = Math.min(image.height - 1, Math.floor((y * image.height) / outH));
    for (let x = 0; x < outW; x++) {
      const srcX = Math.min(image.width - 1, Math.floor((x * image.width) / outW));
      const srcIdx = (srcY * image.width + srcX) * 4;
      const dstIdx = (y * outW + x) * 4;
      out[dstIdx] = image.data[srcIdx] ?? 0;
      out[dstIdx + 1] = image.data[srcIdx + 1] ?? 0;
      out[dstIdx + 2] = image.data[srcIdx + 2] ?? 0;
      out[dstIdx + 3] = image.data[srcIdx + 3] ?? 255;
    }
  }

  return { width: outW, height: outH, data: out };
}

