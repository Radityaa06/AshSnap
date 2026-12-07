import test from 'node:test';
import assert from 'node:assert/strict';
import { humanMatteFromConfidenceMasks } from '../src/ml/matte.js';

function channels(width, height, values) {
  return values.map((value) => ({ width, height, data: new Float32Array(width * height).fill(value) }));
}

test('background channel is not included in the person matte', () => {
  const masks = channels(2, 1, [1, 0, 0, 0, 0, 0]);
  const matte = humanMatteFromConfidenceMasks(masks);
  assert.deepEqual([...matte.data], [0, 0]);
  assert.equal(matte.bbox, null);
});

test('accessory class is included in the person matte', () => {
  const masks = channels(2, 1, [0, 0, 0, 0, 0, 0]);
  masks[5].data[1] = 0.9;
  const matte = humanMatteFromConfidenceMasks(masks);
  assert.equal(matte.data[1], 230);
  assert.deepEqual(matte.bbox, [0.5, 0, 0.5, 1]);
});

test('hair, skin and clothes are combined into a soft confidence matte', () => {
  const masks = channels(1, 1, [0, 0.2, 0.1, 0.15, 0.25, 0.1]);
  const matte = humanMatteFromConfidenceMasks(masks);
  assert.equal(matte.data[0], Math.round(0.8 * 255));
  assert.deepEqual(matte.bbox, [0, 0, 1, 1]);
});

test('rejects inconsistent mask dimensions', () => {
  const masks = [
    { width: 2, height: 1, data: new Float32Array(2) },
    { width: 2, height: 1, data: new Float32Array(1) },
  ];
  assert.equal(humanMatteFromConfidenceMasks(masks), null);
});
