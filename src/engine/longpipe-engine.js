import { EffectsPipeline } from 'longpipe';
import { SnapDetector } from './snap-detector.js';
import { MlClient } from './ml-client.js';
import { MatteCompositor } from './matte-compositor.js';

const SNAP_COOLDOWN_MS = 1200;

let staticWorkerBridgeInstalled = false;

// Longpipe's npm build normally starts its bundled worker from a Blob URL.
// Chrome Manifest V3 forbids blob: in extension_pages.worker-src. The build
// now packages that exact worker bundle as longpipe-worker.js; redirect only
// Longpipe's module-blob worker to the extension-owned static worker resource.
function installStaticLongpipeWorkerBridge() {
  if (staticWorkerBridgeInstalled) return;
  const NativeWorker = globalThis.Worker;
  const workerUrl = chrome.runtime.getURL('longpipe-worker.js');
  globalThis.Worker = new Proxy(NativeWorker, {
    construct(target, args) {
      const [url, options] = args;
      const isBundledModuleWorker =
        options?.type === 'module' && String(url).startsWith('blob:');
      return Reflect.construct(
        target,
        isBundledModuleWorker ? [workerUrl, options] : args,
        target,
      );
    },
  });
  staticWorkerBridgeInstalled = true;
}

// Longpipe produces a temporally-stabilised matte-only stream. AshSnap then
// composites the saved empty-room plate into the person region while keeping
// the remaining camera pixels live. MediaPipe is retained only for snap hands.
export class LongpipeEngine {
  constructor(notify) {
    this.notify = notify;
    this.settings = { enabled: true, muteMic: true, sensitivity: 0.5 };
    this.mlUrls = null;
    this.ml = null;
    this.pipeline = null;
    this.compositor = null;
    this.pipelineReady = false;
    this.pipelineInfo = null;
    this.error = null;
    this.state = 'visible';
    this.plateDataUrl = null;
    this.platePromise = Promise.resolve();
    this.snap = new SnapDetector();
    this.handPipes = new Set();
    this.cooldownUntil = 0;
    this.aspect = 16 / 9;
  }

  configure(settings, mlUrls) {
    this.settings = { ...this.settings, ...settings };
    if (mlUrls) this.mlUrls = mlUrls;
    this.snap.sensitivity = this.settings.sensitivity;
    if (!this.settings.enabled && this.state !== 'visible') void this.showCamera();
    this.publish();
  }

  publish() {
    this.notify('state', {
      state: this.state,
      ready: this.pipelineReady && !!this.compositor?.matteReady,
      camera: !!this.pipeline,
      error: this.error,
      room: this.plateDataUrl ? 'captured' : 'missing',
      capturePending: false,
      models: this.pipelineInfo?.preset || 'longpipe-matting',
      backend: this.pipelineInfo?.backend || null,
    });
  }

  restorePlate(dataUrl) {
    this.plateDataUrl = typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')
      ? dataUrl
      : null;
    if (this.compositor && this.plateDataUrl) {
      this.platePromise = this.compositor.setPlate(this.plateDataUrl)
        .then(() => this.publish())
        .catch((err) => {
          this.error = err?.message || 'Could not load saved room background';
          this.notify('matting-error', { message: this.error });
          this.publish();
        });
    }
    this.publish();
  }

  wrapStream(inputStream) {
    installStaticLongpipeWorkerBridge();
    const cameraTrack = inputStream.getVideoTracks()[0];
    if (!cameraTrack) throw new Error('AshSnap could not find a camera video track.');

    // Longpipe receives its own clone and emits only the white alpha matte.
    // The raw camera is retained separately for AshSnap's final compositor.
    const matteInputTrack = cameraTrack.clone();
    const matteInput = new MediaStream([matteInputTrack]);
    let pipeline;
    try {
      pipeline = new EffectsPipeline(matteInput, {
        model: 'longpipe',
        background: 'matte',
        preset: 'auto',
        adaptive: true,
        audio: 'passthrough',
        onError: (err) => {
          if (this.pipeline !== pipeline) return;
          if (err?.type === 'camera-ended') {
            this.stopHandAnalysis();
            this.compositor?.stop();
            this.compositor = null;
            this.pipeline = null;
            this.pipelineReady = false;
            this.pipelineInfo = null;
            this.state = 'visible';
            this.publish();
            return;
          }
          this.error = err?.message || 'Longpipe matting error';
          this.compositor?.setMatteReady(false);
          this.notify('matting-error', { message: this.error });
          this.publish();
        },
        onRecovered: (info) => {
          if (this.pipeline !== pipeline) return;
          this.pipelineInfo = { ...this.pipelineInfo, backend: info.backend };
          this.compositor?.setMatteReady(info.backend !== 'none');
          this.error = info.backend === 'none' ? 'No supported GPU backend.' : null;
          this.publish();
        },
      });
    } catch (err) {
      matteInputTrack.stop();
      throw err;
    }

    const matteTrack = pipeline.stream.getVideoTracks()[0];
    if (!matteTrack) {
      pipeline.destroy();
      throw new Error('Longpipe did not create a matte video track.');
    }

    let compositor;
    try {
      compositor = new MatteCompositor(
        cameraTrack.clone(),
        matteTrack,
        (err) => {
          if (err) {
            this.error = err.message || 'Matte compositor stopped unexpectedly.';
            this.notify('matting-error', { message: this.error });
          }
          if (this.pipeline === pipeline) {
            this.pipeline = null;
            this.pipelineReady = false;
            this.pipelineInfo = null;
            this.compositor = null;
            this.state = 'visible';
            this.stopHandAnalysis();
            pipeline.destroy();
            this.publish();
          }
        },
      );
    } catch (err) {
      pipeline.destroy();
      throw err;
    }

    this.pipeline = pipeline;
    this.compositor = compositor;
    this.pipelineReady = false;
    this.pipelineInfo = null;
    this.error = null;
    if (this.plateDataUrl) {
      this.platePromise = compositor.setPlate(this.plateDataUrl)
        .catch((err) => {
          this.error = err?.message || 'Could not load saved room background';
          this.notify('matting-error', { message: this.error });
        });
    }

    // Do not treat the pipeline's boot-time raw passthrough as a matte.
    // Its 'ready' promise resolves only when a supported backend and the
    // Longpipe model are active and the 'matte' compositor is rendering.
    pipeline.ready.then((info) => {
      if (this.pipeline !== pipeline) return;
      this.pipelineInfo = info;
      if (info.backend === 'none') {
        this.error = 'No supported GPU backend. AshSnap needs WebGPU or WebGL2.';
        compositor.setMatteReady(false);
      } else {
        this.error = null;
        compositor.setMatteReady(true);
      }
      this.pipelineReady = info.backend !== 'none';
      this.publish();
    }).catch((err) => {
      if (this.pipeline !== pipeline) return;
      this.error = err?.message || 'Could not initialise Longpipe matting';
      compositor.setMatteReady(false);
      this.notify('matting-error', { message: this.error });
      this.publish();
    });

    this.startHandAnalysis(cameraTrack);
    const audioTracks = inputStream.getAudioTracks();
    return new MediaStream([compositor.outputTrack, ...audioTracks]);
  }

  startHandAnalysis(sourceTrack) {
    const track = sourceTrack.clone();
    const processor = new MediaStreamTrackProcessor({ track });
    const reader = processor.readable.getReader();
    const pipe = { track, reader };
    this.handPipes.add(pipe);
    this.publish();

    const pump = async () => {
      try {
        while (true) {
          const { value: frame, done } = await reader.read();
          if (done) break;
          try {
            this.onFrame(frame);
          } finally {
            frame.close();
          }
        }
      } catch (err) {
        if (track.readyState !== 'ended') console.warn('[AshSnap] hand-analysis stream stopped', err);
      } finally {
        try { reader.releaseLock(); } catch {}
        if (track.readyState !== 'ended') track.stop();
        this.handPipes.delete(pipe);
        this.publish();
      }
    };
    void pump();
  }

  stopHandAnalysis() {
    for (const pipe of this.handPipes) {
      try { pipe.track.stop(); } catch {}
      try { void pipe.reader.cancel(); } catch {}
    }
    this.handPipes.clear();
    this.ml?.destroy?.();
    this.ml = null;
  }

  ensureHandModel() {
    if (this.ml || !this.mlUrls) return;
    this.ml = new MlClient(this.mlUrls, (result) => this.onMlResult(result), () => this.publish());
    this.ml.start();
  }

  onFrame(frame) {
    if (!this.settings.enabled) return;
    this.aspect = frame.displayWidth / Math.max(1, frame.displayHeight);
    this.ensureHandModel();
    if (!this.ml) return;
    this.ml.watchdog(performance.now());
    // Hand landmarks only; Longpipe alone creates the person alpha matte.
    this.ml.send(frame, false);
  }

  onMlResult(result) {
    const now = performance.now();
    const fired = this.snap.update(result.hands || [], now, this.aspect);
    if (fired && now > this.cooldownUntil) void this.toggle();
  }

  isHidden() {
    return this.state !== 'visible';
  }

  micMuted() {
    return !!this.settings.muteMic && (this.state === 'vanishing' || this.state === 'vanished');
  }

  async toggle() {
    if (!this.settings.enabled || !this.pipeline || !this.compositor) return;
    if (!this.pipelineReady || !this.compositor.matteReady) {
      this.notify('matting-error', { message: this.error || 'Longpipe is still loading its matting model. Try again shortly.' });
      return;
    }
    if (this.state === 'visible') {
      if (!this.plateDataUrl) {
        this.notify('needs-background', { message: 'Capture your empty room in AshSnap before using vanish.' });
        return;
      }
      try {
        await this.platePromise;
        if (this.error) throw new Error(this.error);
        await this.compositor.setPlate(this.plateDataUrl);
        this.compositor.setReplace(true, this.settings.speed);
        this.state = 'vanished';
      } catch (err) {
        this.error = err?.message || 'Could not load the saved room background';
        this.notify('matting-error', { message: this.error });
      }
    } else {
      this.compositor.setReplace(false, this.settings.speed);
      this.state = 'visible';
    }
    this.cooldownUntil = performance.now() + SNAP_COOLDOWN_MS;
    this.publish();
  }

  requestToggle() {
    void this.toggle();
  }

  async showCamera() {
    if (!this.compositor || this.state === 'visible') return;
    this.compositor.setReplace(false);
    this.state = 'visible';
    this.publish();
  }

  requestCapture() {
    this.notify('needs-background', { message: 'Capture your empty room in the AshSnap dashboard before the call.' });
  }

  publishStatus() {
    this.publish();
  }
}
