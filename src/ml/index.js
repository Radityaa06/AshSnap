// Runs the AI models in a hidden extension frame.
//
// This is an extension page that the content script embeds in the call page.
// It has to be a separate page: the models run on WebAssembly, and some call
// sites (Teams) forbid WebAssembly for everything running in their page,
// content scripts included. An extension page follows the extension's own
// policy instead. As a bonus the models run in their own process, off the
// call's main thread.
//
// Protocol, over a MessagePort handed in by the content script:
//   in:  { type: 'frame', bitmap: ImageBitmap, wantSeg: boolean }
//   out: { type: 'hello' } at once, then { type: 'ready' } or
//        { type: 'error', message }, then one 'result' per frame
import { loadModels, runModels } from './models.js';

const loading = loadModels(new URL('.', location.href).href, { handsOnly: true });

window.addEventListener('message', (event) => {
  const port = event.ports?.[0];
  if (event.data?.vanishify !== 'ml-init' || !port) return;
  port.onmessage = (e) => {
    if (e.data?.type !== 'frame') return;
    const result = runModels(e.data.bitmap, e.data.wantSeg);
    port.postMessage(result, result.mask ? [result.mask.data.buffer] : []);
  };
  port.postMessage({ type: 'hello' });
  loading.then(
    () => port.postMessage({ type: 'ready' }),
    (e) => {
      console.error('[Vanishify] could not load models', e);
      port.postMessage({ type: 'error', message: String(e?.message || e) });
    },
  );
});
