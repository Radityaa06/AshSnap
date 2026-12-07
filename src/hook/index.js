// Runs inside the call page itself (MAIN world) at document_start, before the
// site's own code. It is deliberately tiny: it only swaps the camera stream the
// site receives for the one Vanishify has processed.
//
// The real work (models, WebGL) happens in the extension's content script,
// which lives in a separate JavaScript world where the site's security policy
// (no WebAssembly on Teams, no outside fetches on Zoom and WhatsApp) does not
// apply. The two worlds cannot pass objects to each other directly, but they
// see the same DOM. So the stream is handed over through the srcObject of a
// temporary <video> element.
import { EV } from '../shared/protocol.js';

const canProcess =
  typeof MediaStreamTrackProcessor === 'function' && typeof MediaStreamTrackGenerator === 'function';

// ---- video ------------------------------------------------------------------

async function processStream(stream) {
  const el = document.createElement('video');
  el.muted = true;
  el.style.display = 'none';
  el.srcObject = stream;

  let acked = false;
  el.addEventListener(EV.ack, () => (acked = true), { once: true });
  const done = new Promise((resolve) => {
    el.addEventListener(EV.wrapped, resolve, { once: true });
    setTimeout(resolve, 8000);
  });

  document.documentElement.append(el);
  el.dispatchEvent(new Event(EV.wrap, { bubbles: true }));
  // Events are delivered synchronously, so no ack means nobody is listening
  // (extension disabled or just reloaded): do not make the user wait.
  if (acked) await done;
  const out = el.srcObject;
  el.srcObject = null;
  el.remove();
  return out || stream;
}

// The processed track and its clones all feed from one camera. The camera is
// released when the last of them is stopped.
function linkTracks(processed, source) {
  let live = 0;
  const adopt = (track) => {
    live++;
    let stopped = false;
    const nativeStop = track.stop.bind(track);
    const nativeClone = track.clone.bind(track);
    track.stop = () => {
      if (stopped) return;
      stopped = true;
      nativeStop();
      if (--live === 0) source.stop();
    };
    track.clone = () => adopt(nativeClone());
    // Sites read device info and change resolution through the track, so
    // those calls must reach the real camera.
    track.getSettings = () => source.getSettings();
    track.getCapabilities = () => source.getCapabilities();
    track.getConstraints = () => source.getConstraints();
    track.applyConstraints = (c) => source.applyConstraints(c);
    Object.defineProperty(track, 'label', { configurable: true, get: () => source.label });
    source.addEventListener('ended', () => {
      if (stopped) return;
      track.stop();
      track.dispatchEvent(new Event('ended'));
    });
    return track;
  };
  adopt(processed);
}

// ---- audio ------------------------------------------------------------------

// While vanished the microphone is silenced by forcing `enabled` off on the
// real track, while the site keeps seeing the value it set itself.
let micMuted = false;
const micTracks = new Set();
const enabledDesc = Object.getOwnPropertyDescriptor(MediaStreamTrack.prototype, 'enabled');

function wrapAudioTrack(track, wanted = enabledDesc.get.call(track)) {
  const entry = {
    apply() {
      if (track.readyState === 'ended') micTracks.delete(entry);
      else enabledDesc.set.call(track, wanted && !micMuted);
    },
  };
  Object.defineProperty(track, 'enabled', {
    configurable: true,
    get: () => wanted,
    set: (v) => {
      wanted = !!v;
      entry.apply();
    },
  });
  const nativeStop = track.stop.bind(track);
  const nativeClone = track.clone.bind(track);
  track.stop = () => {
    micTracks.delete(entry);
    nativeStop();
  };
  track.clone = () => wrapAudioTrack(nativeClone(), wanted);
  micTracks.add(entry);
  entry.apply();
  return track;
}

const setMic = (muted) => {
  micMuted = muted;
  micTracks.forEach((entry) => entry.apply());
};
document.addEventListener(EV.micOff, () => setMic(true));
document.addEventListener(EV.micOn, () => setMic(false));

// ---- getUserMedia -----------------------------------------------------------

async function wrap(stream) {
  const sources = stream.getVideoTracks();
  stream.getAudioTracks().forEach((t) => wrapAudioTrack(t));
  if (!sources.length || !canProcess) return stream;

  const out = await processStream(stream);
  if (out === stream) return stream;
  const processed = out.getVideoTracks();
  if (processed.length !== sources.length) return stream;
  processed.forEach((track, i) => linkTracks(track, sources[i]));
  return out;
}

const proto = globalThis.MediaDevices?.prototype;
if (proto?.getUserMedia) {
  const original = proto.getUserMedia;
  proto.getUserMedia = async function getUserMedia(constraints) {
    const stream = await original.call(this, constraints);
    try {
      return await wrap(stream);
    } catch (e) {
      console.warn('[Vanishify] could not wrap camera, passing it through', e);
      return stream;
    }
  };
}
