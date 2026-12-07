import test from 'node:test';
import assert from 'node:assert/strict';
import { SnapDetector } from '../src/engine/snap-detector.js';

// Builds a 21-point hand where only the points the detector reads matter.
// Palm size (wrist to middle knuckle) is 0.2 of the frame height.
function hand(thumbTip, middleTip) {
  const lm = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.7 }));
  lm[0] = { x: 0.5, y: 0.8 }; // wrist
  lm[5] = { x: 0.45, y: 0.62 };
  lm[9] = { x: 0.5, y: 0.6 };
  lm[17] = { x: 0.57, y: 0.64 };
  lm[4] = thumbTip;
  lm[12] = middleTip;
  return [{ key: 'Right', landmarks: lm }];
}

const PINCHED = hand({ x: 0.5, y: 0.52 }, { x: 0.51, y: 0.52 }); // reach 1.4
const SNAPPED = hand({ x: 0.4, y: 0.56 }, { x: 0.47, y: 0.66 }); // reach 0.7, apart
const OPEN = hand({ x: 0.38, y: 0.6 }, { x: 0.5, y: 0.42 }); // reach 1.9, apart
const HALF = hand({ x: 0.44, y: 0.57 }, { x: 0.5, y: 0.62 }); // closing slowly

function run(detector, steps) {
  let fired = 0;
  let t = 1000;
  for (const [pose, ms] of steps) {
    t += ms;
    if (detector.update(pose, t, 1)) fired++;
  }
  return fired;
}

const hold = (pose, frames) => Array.from({ length: frames }, () => [pose, 33]);

test('pinch then fast drop onto the palm fires once', () => {
  const d = new SnapDetector();
  assert.equal(run(d, [...hold(PINCHED, 8), [SNAPPED, 33], ...hold(SNAPPED, 5)]), 1);
});

test('a frame of lost tracking during the snap still fires', () => {
  const d = new SnapDetector();
  let fired = run(d, hold(PINCHED, 8));
  fired += d.update([], 1300, 1) ? 1 : 0;
  fired += d.update(SNAPPED, 1340, 1) ? 1 : 0;
  assert.equal(fired, 1);
});

test('opening the pinch does not fire', () => {
  const d = new SnapDetector();
  assert.equal(run(d, [...hold(PINCHED, 8), ...hold(OPEN, 6)]), 0);
});

test('slowly closing a pinch into a fist does not fire', () => {
  const d = new SnapDetector();
  assert.equal(run(d, [...hold(PINCHED, 8), ...hold(HALF, 15), ...hold(SNAPPED, 5)]), 0);
});

test('a pinch that was only one frame long does not fire', () => {
  const d = new SnapDetector();
  assert.equal(run(d, [...hold(OPEN, 4), [PINCHED, 33], [SNAPPED, 33]]), 0);
});

test('a fist with no pinch before it does not fire', () => {
  const d = new SnapDetector();
  assert.equal(run(d, [...hold(OPEN, 6), ...hold(SNAPPED, 6)]), 0);
});

test('a tiny far-away hand is ignored', () => {
  const d = new SnapDetector();
  const shrink = (h) =>
    h.map((x) => ({
      key: x.key,
      landmarks: x.landmarks.map((p) => ({ x: 0.5 + (p.x - 0.5) * 0.2, y: 0.5 + (p.y - 0.5) * 0.2 })),
    }));
  assert.equal(run(d, [...hold(shrink(PINCHED), 8), ...hold(shrink(SNAPPED), 5)]), 0);
});
