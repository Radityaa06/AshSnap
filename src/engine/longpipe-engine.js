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
    // Keep one matting pipeline per getUserMedia stream. Longpipe owns
    // camera-frame transport, neural matting, temporal flow stabilisation,
    // and image compositing. The initial 'none' mode is the untouched camera.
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

    const videoTracks = pipeline.stream.getVideoTracks();
    const monitored = videoTracks.map((track) => this.monitorTrack(track));
    return new MediaStream([
      ...pipeline.stream.getAudioTracks(),
      ...monitored,
    ]);
  }

  monitorTrack(source) {
    const processor = new MediaStreamTrackProcessor({ track: source });
    const generator = new MediaStreamTrackGenerator({ kind: 'video' });
    const pipe = { id: this.nextPipeId++, lastSeen: 0 };
    this.pipes.add(pipe);
    this.publish();

    const transformer = new TransformStream({
      transform: (frame, controller) => {
        try {
          this.onFrame(frame, pipe);
          controller.enqueue(frame);
        } catch (err) {
          console.warn('[AshSnap] hand-snap analysis failed; passing video through', err);
          if (this.state === 'visible') controller.enqueue(frame);
        }
      },
    });

    const finish = () => {
      this.pipes.delete(pipe);
      if (source.readyState !== 'ended') source.stop();
      if (this.pipes.size === 0) {
        const old = this.pipeline;
        this.pipeline = null;
        this.pipelineReady = false;
        this.pipelineInfo = null;
        old?.destroy();
        this.ml?.destroy?.();
        this.ml = null;
        this.state = 'visible';
      }
      this.publish();
    };

    processor.readable.pipeThrough(transformer).pipeTo(generator.writable).then(finish, finish);
    return generator;
  }

  ensureHandModel() {
    if (this.ml || !this.mlUrls) return;
    this.ml = new MlClient(this.mlUrls, (result) => this.onMlResult(result), () => this.publish());
    this.ml.start();
  }

  onFrame(frame, pipe) {
    if (!this.settings.enabled) return;
    pipe.lastSeen = performance.now();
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
    const response = await fetch(this.plateDataUrl);
    if (!response.ok) throw new Error('Could not read the saved room image.');
    const blob = await response.blob();
    return { image: { data: blob, type: blob.type || 'image/jpeg' } };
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
