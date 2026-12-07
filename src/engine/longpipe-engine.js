import { EffectsPipeline } from 'longpipe';
import { SnapDetector } from './snap-detector.js';
import { MlClient } from './ml-client.js';

const SNAP_COOLDOWN_MS = 1200;

// AshSnap's camera path: Longpipe supplies the temporally-stabilised person
// matte and background compositor. MediaPipe is retained only for hand snaps;
// its low-resolution person mask is no longer involved in video compositing.
export class LongpipeEngine {
  constructor(notify) {
    this.notify = notify;
    this.settings = { enabled: true, muteMic: true, sensitivity: 0.5 };
    this.mlUrls = null;
    this.ml = null;
    this.pipeline = null;
    this.pipelineReady = false;
    this.pipelineInfo = null;
    this.error = null;
    this.state = 'visible';
    this.plateDataUrl = null;
    this.snap = new SnapDetector();
    this.pipes = new Set();
    this.nextPipeId = 1;
    this.cooldownUntil = 0;
    this.toggleInFlight = false;
    this.queuedToggle = false;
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
      ready: this.pipelineReady,
      camera: this.pipes.size > 0,
      error: this.error,
      room: this.plateDataUrl ? 'captured' : 'missing',
      capturePending: false,
      models: this.pipelineInfo?.preset || 'longpipe',
      backend: this.pipelineInfo?.backend || null,
    });
  }

  restorePlate(dataUrl) {
    this.plateDataUrl = typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')
      ? dataUrl
      : null;
    this.publish();
  }

  wrapStream(inputStream) {
    // Longpipe exclusively owns the outgoing processed stream. A separate
    // clone of the raw camera is analysed only for hand gestures, so snap-to-
    // reappear still works while the person's outgoing image is fully removed.
    const pipeline = new EffectsPipeline(inputStream, {
      model: 'longpipe',
      background: 'none',
      preset: 'auto',
      adaptive: true,
      audio: 'passthrough',
      onReady: (info) => {
        if (this.pipeline !== pipeline) return;
        this.pipelineReady = true;
        this.pipelineInfo = info;
        this.error = info.backend === 'none'
          ? 'No supported GPU backend. AshSnap needs WebGPU or WebGL2.'
          : null;
        this.publish();
      },
      onError: (err) => {
        if (this.pipeline !== pipeline) return;
        if (err?.type === 'camera-ended') {
          this.stopHandAnalysis();
          this.pipeline = null;
          this.pipelineReady = false;
          this.pipelineInfo = null;
          this.state = 'visible';
          this.publish();
          return;
        }
        this.error = err?.message || 'Longpipe matting error';
        this.notify('matting-error', { message: this.error });
        this.publish();
      },
      onRecovered: (info) => {
        if (this.pipeline !== pipeline) return;
        this.pipelineInfo = { ...this.pipelineInfo, backend: info.backend };
        this.error = null;
        this.publish();
      },
    });

    this.pipeline = pipeline;
    this.pipelineReady = false;
    this.pipelineInfo = null;
    this.error = null;
    pipeline.ready.then((info) => {
      if (this.pipeline !== pipeline) return;
      this.pipelineReady = true;
      this.pipelineInfo = info;
      this.error = info.backend === 'none'
        ? 'No supported GPU backend. AshSnap needs WebGPU or WebGL2.'
        : null;
      this.publish();
    }).catch((err) => {
      if (this.pipeline !== pipeline) return;
      this.error = err?.message || 'Could not initialise Longpipe matting';
      this.notify('matting-error', { message: this.error });
      this.publish();
    });

    for (const track of inputStream.getVideoTracks()) this.startHandAnalysis(track);
    return pipeline.stream;
  }

  startHandAnalysis(sourceTrack) {
    const track = sourceTrack.clone();
    const processor = new MediaStreamTrackProcessor({ track });
    const reader = processor.readable.getReader();
    const pipe = { track, reader };
    this.pipes.add(pipe);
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
        if (track.readyState !== 'ended') {
          console.warn('[AshSnap] hand-analysis stream stopped', err);
        }
      } finally {
        try { reader.releaseLock(); } catch {}
        if (track.readyState !== 'ended') track.stop();
        this.pipes.delete(pipe);
        this.publish();
      }
    };
    void pump();
  }

  stopHandAnalysis() {
    for (const pipe of this.pipes) {
      try { pipe.track.stop(); } catch {}
      try { void pipe.reader.cancel(); } catch {}
    }
    this.pipes.clear();
    this.ml?.destroy?.();
    this.ml = null;
    this.publish();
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
    // Hand landmarks only; Longpipe is the sole person-matting engine.
    this.ml.send(frame, false);
  }

  onMlResult(result) {
    const fired = this.snap.update(result.hands || [], performance.now(), this.aspect);
    if (fired && performance.now() > this.cooldownUntil) void this.toggle();
  }

  isHidden() {
    return this.state !== 'visible';
  }

  micMuted() {
    return !!this.settings.muteMic && (this.state === 'vanishing' || this.state === 'vanished');
  }

  async loadPlateInput() {
    if (!this.plateDataUrl) throw new Error('Capture an empty-room background in AshSnap first.');
    const match = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(this.plateDataUrl);
    if (!match) throw new Error('The saved room image is invalid. Capture it again in AshSnap.');
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: match[1] });
    return { image: { data: blob, type: blob.type } };
  }

  async toggle() {
    if (!this.settings.enabled || !this.pipeline) return;
    if (this.toggleInFlight) {
      this.queuedToggle = true;
      return;
    }
    this.toggleInFlight = true;
    const pipeline = this.pipeline;
    try {
      if (this.state === 'visible') {
        if (!this.plateDataUrl) {
          this.notify('needs-background', { message: 'Capture your empty room in AshSnap before using vanish.' });
          return;
        }
        this.state = 'vanishing';
        this.publish();
        const plate = await this.loadPlateInput();
        await pipeline.setBackground(plate);
        if (this.pipeline !== pipeline) return;
        this.state = 'vanished';
      } else {
        this.state = 'appearing';
        this.publish();
        await pipeline.setBackground('none');
        if (this.pipeline !== pipeline) return;
        this.state = 'visible';
      }
      this.cooldownUntil = performance.now() + SNAP_COOLDOWN_MS;
      this.error = null;
    } catch (err) {
      this.error = err?.message || 'Could not change the background';
      this.notify('matting-error', { message: this.error });
      this.state = this.state === 'vanishing' ? 'visible' : 'vanished';
    } finally {
      this.toggleInFlight = false;
      this.publish();
      if (this.queuedToggle && this.pipeline) {
        this.queuedToggle = false;
        if (performance.now() > this.cooldownUntil) void this.toggle();
      }
    }
  }

  requestToggle() {
    void this.toggle();
  }

  async showCamera() {
    if (!this.pipeline || this.state === 'visible') return;
    try {
      await this.pipeline.setBackground('none');
      this.state = 'visible';
      this.publish();
    } catch (err) {
      this.error = err?.message || 'Could not restore the camera';
      this.publish();
    }
  }

  requestCapture() {
    this.notify('needs-background', { message: 'Capture your empty room in the AshSnap dashboard before the call.' });
  }

  publishStatus() {
    this.publish();
  }
}
