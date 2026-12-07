// Public engine adapter used by the content script.
import { LongpipeEngine } from './longpipe-engine.js';

export function createVanishify(notify) {
  const engine = new LongpipeEngine(notify);
  return {
    configure: (settings, mlUrls) => engine.configure(settings, mlUrls),
    wrapStream: (stream) => engine.wrapStream(stream),
    toggle: () => engine.requestToggle(),
    capture: () => engine.requestCapture(),
    restorePlate: (dataUrl) => engine.restorePlate(dataUrl),
    micMuted: () => engine.micMuted(),
    publish: () => engine.publishStatus(),
  };
}
