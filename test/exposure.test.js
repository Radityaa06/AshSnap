import test from 'node:test';
import assert from 'node:assert/strict';
import { measureExposure } from '../src/engine/exposure.js';

const W = 32;
const H = 18;

// Builds the stats image from two functions giving [r, g, b] per cell.
function stats(live, plate, known = () => 255) {
  const buf = new Uint8Array(W * H * 2 * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      buf.set([...live(x, y), 255], (y * W + x) * 4);
      buf.set([...plate(x, y), known(x, y)], ((y + H) * W + x) * 4);
    }
  }
  return buf;
}
const room = (x, y) => [60 + x * 3, 80 + y * 4, 100];

test('same room, same exposure: gain 1, full match', () => {
  const r = measureExposure(stats(room, room), W, H, null);
  assert.ok(Math.abs(r.gain[0] - 1) < 0.01);
  assert.equal(r.score, 1);
});

test('camera got 20% darker: gain follows, room still matches', () => {
  const darker = (x, y) => room(x, y).map((v) => v * 0.8);
  const r = measureExposure(stats(darker, room), W, H, null);
  assert.ok(Math.abs(r.gain[1] - 0.8) < 0.03);
  assert.ok(r.score > 0.95);
});

test('a body part the person model missed does not skew the gain', () => {
  const withSweater = (x, y) => (x < 10 && y > 10 ? [150, 20, 30] : room(x, y));
  const r = measureExposure(stats(withSweater, room), W, H, null);
  assert.ok(Math.abs(r.gain[0] - 1) < 0.02);
  assert.ok(r.score > 0.8 && r.score < 0.95);
});

test('a different room scores low', () => {
  const other = (x, y) => [(x * 37 + y * 91) % 200 + 20, (x * 53) % 200 + 20, (y * 71) % 200 + 20];
  const r = measureExposure(stats(other, room), W, H, null);
  assert.ok(r.score < 0.3);
});

test('cells under the person mask are ignored', () => {
  const mask = { w: 4, h: 4, data: new Uint8Array(16).fill(255) };
  const r = measureExposure(stats(room, room), W, H, mask);
  assert.equal(r.valid, 0);
  assert.equal(r.gain, null);
});

test('unknown plate gives no answer', () => {
  const r = measureExposure(stats(room, room, () => 0), W, H, null);
  assert.equal(r.gain, null);
});
