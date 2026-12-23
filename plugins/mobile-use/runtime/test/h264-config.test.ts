import assert from 'node:assert/strict';
import { test } from 'node:test';
import { declareNoReordering } from '../src/hub/h264-config.ts';

const bytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex.replaceAll(' ', ''), 'hex'));
// Written by VideoToolbox for a 1206x2622 screen.
const RECORD = bytes('01640033ffe10011 27640033ac56804c0149e6a9a808080810 01000428ee3cb0 fdf8f800');

test('declareNoReordering adds a zero reorder window and keeps everything else', () => {
  const result = declareNoReordering(RECORD);
  const length = (result[6] << 8) | result[7];
  const sps = Buffer.from(result.subarray(8, 8 + length)).toString('hex');
  // Same bits up to bitstream_restriction_flag, then: 1 | 1 | ue 2 | ue 1 | ue 16 | ue 16 | ue 0 | ue 1 | stop.
  assert.equal(sps, '27640033ac56804c0149e6a9a8080808' + '3682211a80');
  assert.deepEqual(result.subarray(0, 6), RECORD.subarray(0, 6));
  assert.deepEqual(result.subarray(8 + length), RECORD.subarray(8 + 17), 'PPS and extensions stay intact');
});

test('declareNoReordering leaves a declared record alone', () => {
  const once = declareNoReordering(RECORD);
  assert.deepEqual(declareNoReordering(once), once);
});

test('declareNoReordering returns unknown or damaged records unchanged', () => {
  for (const record of [bytes(''), bytes('0164'), RECORD.subarray(0, 12), bytes('01640033ffe10003 276400 00')]) {
    assert.deepEqual(declareNoReordering(record), record);
  }
});

test('declareNoReordering adds the whole VUI when there is none', () => {
  // Baseline, order type 2, one reference, 1x1 macroblocks, no VUI.
  const bits = '010000100000000000001010' + '1' + '1' + '011' + '010' + '0' + '1' + '1' + '1' + '1' + '0' + '0' + '1';
  const padded = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
  const sps = [0x67, ...(padded.match(/.{8}/g) ?? []).map((b) => Number.parseInt(b, 2))];
  const record = Uint8Array.from([1, 66, 0, 10, 0xff, 0xe1, 0, sps.length, ...sps, 1, 0, 1, 0x68]);
  const once = declareNoReordering(record);
  assert.ok(once.length > record.length);
  assert.deepEqual(declareNoReordering(once), once, 'the added VUI parses as declared');
});
