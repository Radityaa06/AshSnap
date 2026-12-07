// The two AI models (hand tracking and person segmentation), on MediaPipe.
// Used from two places, see src/engine/ml-client.js:
//   - the hidden extension frame (src/ml/index.js), the normal case
//   - directly in the content script's world (src/ml/local.js), for sites that
//     block the frame
//
// run() returns:
//   { type: 'result', hands: [{ key, landmarks: [{x, y}] }],
//     mask: { w, h, data: Uint8Array (255 = person), bbox | null } | null,
//     handMs, segMs }
import { HandLandmarker, ImageSegmenter } from '@mediapipe/tasks-vision';
import ModuleFactory from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_module_internal.js';

// Importing the MediaPipe runtime leaves a global behind; it is set again only
// for the moment MediaPipe needs it.
try {
  delete globalThis.ModuleFactory;
} catch {}

// MediaPipe prints its internal log through this global, as console warnings.
// Lines look like "W1129 02:14:02 gl_context.cc:1136] ...". Chrome lists every
// warning on the extension's Errors page, so keep only real errors (E, F).
globalThis.custom_dbg = (text) => {
  if (/^[EF]\d/.test(text)) console.error('[Vanishify models]', text);
};

let assetBase = '';
const asset = (path) => assetBase + path;
let hands = null;
let seg = null;
let handTs = 0;
let segTs = 0;

// base: URL of the extension's root folder, ending in a slash.
export async function loadModels(base) {
  assetBase = base;
  const fileset = { wasmBinaryPath: asset('wasm/vision_wasm_module_internal.wasm') };
  const make = async (Task, options) => {
    globalThis.ModuleFactory = ModuleFactory; // consumed and cleared by MediaPipe
    try {
      return await Task.createFromOptions(fileset, options);
    } finally {
      try {
        delete globalThis.ModuleFactory;
      } catch {}
    }
  };
  const withFallback = async (Task, options) => {
    try {
      return await make(Task, { ...options, baseOptions: { ...options.baseOptions, delegate: 'GPU' } });
    } catch (e) {
      console.warn('[Vanishify] GPU model failed, using CPU', e);
      return make(Task, { ...options, baseOptions: { ...options.baseOptions, delegate: 'CPU' } });
    }
  };
  hands = await withFallback(HandLandmarker, {
    baseOptions: { modelAssetPath: asset('models/hand_landmarker.task') },
    runningMode: 'VIDEO',
    numHands: 2,
  });
  seg = await withFallback(ImageSegmenter, {
    baseOptions: { modelAssetPath: asset('models/selfie_multiclass_256x256.tflite') },
    runningMode: 'VIDEO',
    outputConfidenceMasks: true,
    outputCategoryMask: false,
  });
}

function detectHands(bitmap) {
  handTs = Math.max(handTs + 1, performance.now());
  const res = hands.detectForVideo(bitmap, handTs);
  return (res.landmarks || []).map((landmarks, i) => ({
    key: res.handedness?.[i]?.[0]?.categoryName || String(i),
    landmarks: landmarks.map((p) => ({ x: p.x, y: p.y })),
  }));
}

function segment(bitmap) {
  segTs = Math.max(segTs + 1, performance.now());
  let out = null;
  seg.segmentForVideo(bitmap, segTs, (res) => {
    const masks = res.confidenceMasks;
    if (!masks || !masks.length) return;
    // The selfie-multiclass model returns one confidence mask per class:
    // 0 background, 1 hair, 2 body-skin, 3 face-skin, 4 clothes, 5 others.
    // Do not use 1 - background: that also treats furniture and room objects
    // as the person. Build the person matte from hair, skin, clothing and accessories.
    const first = masks[0];
    const w = first.width;
    const h = first.height;
    const data = new Uint8Array(w * h);
    const classData = masks.map(mask => mask.getAsFloat32Array());
    const multiClass = masks.length > 1;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        let v;
        if (multiClass) {
          v = 0;
          for (let k = 1; k <= Math.min(5, classData.length - 1); k++) {
            v += classData[k][i];
          }
          v = Math.min(1, v);
        } else {
          v = classData[0][i];
        }
        data[i] = Math.round(v * 255);
        if (v > 0.45) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    const bbox = x1 < 0 ? null : [x0 / w, y0 / h, (x1 - x0 + 1) / w, (y1 - y0 + 1) / h];
    out = { w, h, data, bbox };
  });
  return out;
}

// Runs the hand model, and the person model too when wantSeg is set.
// Closes the bitmap.
export function runModels(bitmap, wantSeg) {
  const result = { type: 'result', hands: [], mask: null, handMs: 0, segMs: 0 };
  try {
    let t = performance.now();
    result.hands = detectHands(bitmap);
    result.handMs = performance.now() - t;
    if (wantSeg) {
      t = performance.now();
      result.mask = segment(bitmap);
      result.segMs = performance.now() - t;
    }
  } catch (e) {
    console.warn('[Vanishify] model run failed', e);
  }
  bitmap.close();
  return result;
}
