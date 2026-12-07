// Public face of the engine, used by the content script (and the test bench).
import { Engine } from './engine.js';
import { wrapStream } from './pipeline.js';

// notify(type, data) receives: state, debug, captured, plate-save,
// plate-clear, room-changed.
export function createVanishify(notify) {
  const engine = new Engine(notify);
  return {
    configure: (settings, mlUrls) => engine.configure(settings, mlUrls),
    wrapStream: (stream) => wrapStream(stream, engine),
    toggle: () => engine.requestToggle(),
    capture: () => engine.requestCapture(),
    restorePlate: (dataUrl) => engine.restorePlate(dataUrl),
    micMuted: () => engine.micMuted(),
    publish: () => engine.publish(),
  };
}
