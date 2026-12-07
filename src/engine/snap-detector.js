// Detects a finger snap from MediaPipe hand landmarks (21 points per hand).
//
// A snap seen by a camera is: thumb tip and middle fingertip pressed together
// for a moment, then within a few frames the middle finger slams down onto the
// palm while the thumb slides away. So we look for:
//   1. "primed": thumb tip (4) touching middle tip (12), held briefly
//   2. "release": shortly after, the two are apart AND the middle tip is much
//      closer to the wrist than it was while pinched (it landed on the palm)
// Opening the pinch moves the middle tip away from the wrist, so it does not
// fire. Slowly closing a pinch into a fist is too slow for the time window.

const WRIST = 0;
const THUMB_TIP = 4;
const INDEX_MCP = 5;
const MIDDLE_MCP = 9;
const MIDDLE_TIP = 12;
const PINKY_MCP = 17;

// Hands smaller than this (as a fraction of frame height) are too far away
// for the fingertip distances to be trustworthy.
const MIN_HAND_SCALE = 0.06;

function dist(a, b, aspect) {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
}

// All distances are divided by the palm size so they do not depend on how far
// the hand is from the camera.
export function handFeatures(lm, aspect) {
  if (!lm || lm.length < 21) return null;
  const scale = Math.max(
    dist(lm[WRIST], lm[MIDDLE_MCP], aspect),
    dist(lm[INDEX_MCP], lm[PINKY_MCP], aspect) * 1.3,
  );
  if (scale < 1e-5) return null;
  return {
    scale,
    pinch: dist(lm[THUMB_TIP], lm[MIDDLE_TIP], aspect) / scale,
    reach: dist(lm[MIDDLE_TIP], lm[WRIST], aspect) / scale,
  };
}

export function thresholdsFor(sensitivity) {
  const s = Math.min(1, Math.max(0, sensitivity));
  return {
    pinchOn: 0.26 + 0.12 * s, // pinch below this = fingers touching
    pinchOff: 0.65 - 0.2 * s, // pinch above this = fingers clearly apart
    drop: 0.26 - 0.16 * s, // how far the middle tip must fall toward the wrist
    holdMs: 140 - 100 * s, // how long the pinch must be held first
    windowMs: 300, // max time between last pinched frame and release
  };
}

export class SnapDetector {
  constructor() {
    this.sensitivity = 0.5;
    this.hands = new Map();
    this.lastFeatures = null;
  }

  reset() {
    this.hands.clear();
  }

  // hands: [{ key: string, landmarks: [{x, y}] }], coordinates normalised 0..1
  // now: milliseconds. aspect: frame width / height.
  // Returns true on the frame a snap completes.
  update(hands, now, aspect) {
    const th = thresholdsFor(this.sensitivity);
    let fired = false;
    this.lastFeatures = null;

    for (const hand of hands) {
      const f = handFeatures(hand.landmarks, aspect);
      if (!f || f.scale < MIN_HAND_SCALE) continue;
      if (!this.lastFeatures || f.scale > this.lastFeatures.scale) this.lastFeatures = f;

      let st = this.hands.get(hand.key);
      if (!st) {
        st = { primedSince: null, lastPrimed: 0, reach: 0, seen: now };
        this.hands.set(hand.key, st);
      }
      st.seen = now;

      if (f.pinch < th.pinchOn) {
        if (st.primedSince === null || now - st.lastPrimed > th.windowMs) {
          st.primedSince = now;
          st.reach = f.reach;
        } else {
          st.reach = st.reach * 0.5 + f.reach * 0.5;
        }
        st.lastPrimed = now;
      } else if (st.primedSince !== null) {
        if (now - st.lastPrimed > th.windowMs) {
          st.primedSince = null;
        } else if (
          f.pinch > th.pinchOff &&
          st.lastPrimed - st.primedSince >= th.holdMs &&
          f.reach < st.reach - th.drop
        ) {
          st.primedSince = null;
          fired = true;
        }
      }
      f.primed = st.primedSince !== null;
    }

    for (const [key, st] of this.hands) {
      if (now - st.seen > 1000) this.hands.delete(key);
    }
    return fired;
  }
}
