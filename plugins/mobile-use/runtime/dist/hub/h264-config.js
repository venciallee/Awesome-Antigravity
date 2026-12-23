/**
 * VideoToolbox never reorders frames here, but its SPS does not say so. Browsers must then
 * assume the worst and hold back up to 16 frames, so a still screen would stay blank.
 * This adds the missing declaration: max_num_reorder_frames = 0 (H.264 annex E.2.1).
 */

const HIGH_PROFILES = new Set([44, 83, 86, 100, 110, 118, 122, 128, 244]);
const EXTENDED_ASPECT_RATIO = 255;
/** mv over picture edges, default byte and bit limits, longest motion vectors, no reordering. */
const RESTRICTION_BEFORE_BUFFERING = `1${ue(2)}${ue(1)}${ue(16)}${ue(16)}${ue(0)}`;

/** Unsigned Exp-Golomb code. */
function ue(value        )         {
  const bits = (value + 1).toString(2);
  return '0'.repeat(bits.length - 1) + bits;
}

class BitReader {
  position = 0;
           bits        ;

  constructor(bytes            ) {
    this.bits = Array.from(bytes, (byte) => byte.toString(2).padStart(8, '0')).join('');
  }

  read(count        )         {
    const end = this.position + count;
    if (end > this.bits.length) throw new RangeError('SPS ended early');
    const value = Number.parseInt(this.bits.slice(this.position, end), 2);
    this.position = end;
    return value;
  }

  flag()          {
    return this.read(1) === 1;
  }

  ue()         {
    let zeros = 0;
    while (!this.flag()) zeros += 1;
    return zeros ? 2 ** zeros - 1 + this.read(zeros) : 0;
  }
}

function removeEmulation(nal            )             {
  return nal.filter((byte, i) => !(byte === 3 && i >= 2 && nal[i - 1] === 0 && nal[i - 2] === 0));
}

function addEmulation(bytes                   )           {
  let zeros = 0;
  return bytes.flatMap((byte) => {
    const escaped = zeros >= 2 && byte <= 3;
    zeros = byte === 0 ? (escaped ? 1 : zeros + 1) : 0;
    return escaped ? [3, byte] : [byte];
  });
}

/** Reads up to vui_parameters_present_flag. Returns max_num_ref_frames, or null for unused features. */
function readUntilVui(sps           )                {
  const profile = sps.read(8);
  sps.read(16); // Constraints and level.
  sps.ue(); // Parameter set id.
  if (HIGH_PROFILES.has(profile)) {
    if (sps.ue() === 3) sps.flag();
    sps.ue();
    sps.ue();
    sps.flag();
    if (sps.flag()) return null; // Scaling matrices.
  }
  sps.ue();
  const orderType = sps.ue();
  if (orderType === 1) return null;
  if (orderType === 0) sps.ue();
  const referenceFrames = sps.ue();
  sps.flag();
  sps.ue();
  sps.ue();
  if (!sps.flag()) sps.flag(); // Interlaced.
  sps.flag();
  if (sps.flag()) for (let side = 0; side < 4; side++) sps.ue();
  return referenceFrames;
}

/** Reads the VUI up to bitstream_restriction_flag. False when it holds features we do not parse. */
function readUntilRestriction(sps           )          {
  if (sps.flag() && sps.read(8) === EXTENDED_ASPECT_RATIO) sps.read(32);
  if (sps.flag()) sps.flag();
  if (sps.flag()) {
    sps.read(4);
    if (sps.flag()) sps.read(24);
  }
  if (sps.flag()) {
    sps.ue();
    sps.ue();
  }
  if (sps.flag()) sps.position += 65;
  if (sps.flag() || sps.flag()) return false; // Buffering models.
  sps.flag();
  return true;
}

function rewriteSps(nal            )             {
  const sps = new BitReader(removeEmulation(nal.subarray(1)));
  const referenceFrames = readUntilVui(sps);
  if (referenceFrames === null) return nal;
  const vuiAt = sps.position;
  let head        ;
  if (sps.flag()) {
    if (!readUntilRestriction(sps)) return nal;
    const restrictionAt = sps.position;
    if (sps.flag()) return nal; // Already declared.
    head = sps.bits.slice(0, restrictionAt);
  } else {
    head = `${sps.bits.slice(0, vuiAt)}1${'0'.repeat(8)}`;
  }
  const bits = `${head}1${RESTRICTION_BEFORE_BUFFERING}${ue(referenceFrames)}1`;
  const padded = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
  const bytes = (padded.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2));
  return Uint8Array.from([nal[0], ...addEmulation(bytes)]);
}

/** Takes an avcC record with one SPS. Returns it unchanged when it cannot be improved safely. */
export function declareNoReordering(avcC            )             {
  try {
    if (avcC.length < 8 || (avcC[5]  & 0x1f) !== 1) return avcC;
    const end = 8 + ((avcC[6]  << 8) | avcC[7] );
    if (end > avcC.length) return avcC;
    const sps = rewriteSps(avcC.subarray(8, end));
    return Uint8Array.from([
      ...avcC.subarray(0, 6), sps.length >> 8, sps.length & 0xff, ...sps, ...avcC.subarray(end),
    ]);
  } catch (error         ) {
    // An unknown layout still plays, only later.
    if (error instanceof RangeError) return avcC;
    throw error;
  }
}
