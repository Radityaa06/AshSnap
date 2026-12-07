// Runs the AI models for the engine. One request at a time: the next camera
// frame is only sent once the result for the previous one is back, so a slow
// machine simply analyses fewer frames.
//
// The models can run in two places, because call sites restrict different
// things:
//   'frame': a hidden extension frame (src/ml/index.js). Preferred: it is its
//            own process, and the only way on sites that forbid WebAssembly
//            in their page (Teams).
//   'local': loaded into this world (src/ml/local.js). The fallback for sites
//            that block the frame (WhatsApp Web's cross-origin isolation).
// The frame is tried first; if it does not answer, the local copy takes over.

const MAX_INPUT_DIM = 640; // frames are downscaled to this before analysis
const HELLO_TIMEOUT_MS = 2500; // frame must say hello this soon after starting
const LOAD_TIMEOUT_MS = 30000;
const REPLY_TIMEOUT_MS = 4000;

export class MlClient {
  // urls: { frame: ml.html, local: ml-local.js, base: extension root folder }
  // onResult(result). onStatus(): ready or error changed.
  constructor(urls, onResult, onStatus) {
    this.urls = urls;
    this.onResult = onResult;
    this.onStatus = onStatus;
    this.mode = 'frame';
    this.ready = false;
    this.busy = false;
    this.error = null;
    this.frame = null;
    this.port = null;
    this.local = null;
    this.hello = false;
    this.sentAt = 0;
    this.startedAt = 0;
    this.frameFailures = 0;
  }

  start() {
    this.startedAt = performance.now();
    if (this.mode === 'local') this.startLocal();
    else this.startFrame();
  }

  startFrame() {
    this.stopFrame();
    this.hello = false;
    const frame = document.createElement('iframe');
    // Invisible, but not display:none, so the browser keeps it running.
    Object.assign(frame.style, {
      position: 'fixed',
      width: '1px',
      height: '1px',
      left: '-10px',
      top: '-10px',
      border: '0',
      opacity: '0',
      pointerEvents: 'none',
    });
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.addEventListener('load', () => {
      if (this.frame !== frame) return;
      const channel = new MessageChannel();
      this.port = channel.port1;
      this.port.onmessage = (e) => this.onMessage(e.data);
      try {
        frame.contentWindow.postMessage({ vanishify: 'ml-init' }, new URL(this.urls.frame).origin, [channel.port2]);
      } catch {
        // A blocked frame shows an error page of another origin; the hello
        // timeout below handles it.
      }
    });
    frame.src = this.urls.frame;
    this.frame = frame;
    document.documentElement.append(frame);
  }

  stopFrame() {
    this.port?.close();
    this.frame?.remove();
    this.port = null;
    this.frame = null;
    this.ready = false;
    this.busy = false;
  }

  async startLocal() {
    this.stopFrame();
    this.mode = 'local';
    try {
      const mod = await import(this.urls.local);
      await mod.loadModels(this.urls.base, { handsOnly: true });
      this.local = mod;
      this.ready = true;
      this.error = null;
    } catch (e) {
      console.error('[Vanishify] could not load models', e);
      this.error = String(e?.message || e);
    }
    this.onStatus();
  }

  destroy() {
    this.stopFrame();
    this.local?.closeModels?.();
    this.local = null;
    this.ready = false;
    this.busy = false;
  }

  onMessage(msg) {
    if (msg.type === 'hello') {
      this.hello = true;
    } else if (msg.type === 'ready') {
      this.ready = true;
      this.error = null;
      this.onStatus();
    } else if (msg.type === 'error') {
      // The frame is alive but the models cannot run there: try locally.
      this.startLocal();
    } else if (msg.type === 'result') {
      this.busy = false;
      this.onResult(msg);
    }
  }

  // Called on every camera frame. Notices a model frame that was blocked,
  // removed by the site, or stopped answering.
  watchdog(now) {
    if (this.mode === 'local') return;
    if (!this.frame) return;
    const age = now - this.startedAt;
    if (!this.hello && age > HELLO_TIMEOUT_MS) {
      this.startLocal(); // blocked by the site
    } else if (!this.ready && age > LOAD_TIMEOUT_MS) {
      this.startLocal();
    } else if (!this.frame.isConnected || (this.busy && now - this.sentAt > REPLY_TIMEOUT_MS)) {
      // Removed or hung. Restart it, but give up on frames if it keeps dying.
      if (++this.frameFailures > 3) this.startLocal();
      else this.start();
      this.onStatus();
    }
  }

  // Sends a downscaled copy of the frame for hand-snap analysis.
  send(frame, wantSeg) {
    if (!this.ready || this.busy) return false;
    const w = frame.displayWidth;
    const h = frame.displayHeight;
    const k = Math.min(1, MAX_INPUT_DIM / Math.max(w, h));
    this.busy = true;
    this.sentAt = performance.now();
    const port = this.port;
    const local = this.local;
    // The analysis reader closes its source VideoFrame immediately after this
    // call, so create an owned clone and release it only after bitmap decode.
    const sourceFrame = typeof frame.clone === 'function' ? frame.clone() : frame;
    createImageBitmap(sourceFrame, {
      resizeWidth: Math.round(w * k),
      resizeHeight: Math.round(h * k),
      resizeQuality: 'low',
    }).then(
      (bitmap) => {
        if (sourceFrame !== frame) sourceFrame.close();
        if (local) {
          this.busy = false;
          this.onResult(local.runModels(bitmap, wantSeg));
        } else if (port && port === this.port) {
          port.postMessage({ type: 'frame', bitmap, wantSeg }, [bitmap]);
        } else {
          bitmap.close();
          this.busy = false;
        }
      },
      () => {
        if (sourceFrame !== frame) sourceFrame.close();
        this.busy = false;
      },
    );
    return true;
  }
}
