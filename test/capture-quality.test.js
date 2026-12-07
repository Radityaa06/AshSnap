import test from 'node:test';
import assert from 'node:assert/strict';
import { isEmptyRoomMask } from '../src/engine/capture-quality.js';

test('accepts a fully empty segmentation mask', () => {
  assert.equal(isEmptyRoomMask({ data: new Uint8Array(1000), bbox: null }), true);
});

test('rejects a mask with a detected person bounding box', () => {
  assert.equal(isEmptyRoomMask({ data: new Uint8Array(1000), bbox: [0.2, 0.1, 0.4, 0.8] }), false);
});

test('rejects meaningful foreground pixels even without a bounding box', () => {
  const data = new Uint8Array(1000);
  data.fill(255, 0, 10);
  assert.equal(isEmptyRoomMask({ data, bbox: null }), false);
});

test('rejects missing segmentation data', () => {
  assert.equal(isEmptyRoomMask(null), false);
});
