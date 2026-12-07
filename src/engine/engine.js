import { DEFAULT_SETTINGS } from '../shared/protocol.js';
import { Renderer, EFFECT_SECONDS, STATS_W, STATS_H } from './renderer.js';
import { measureExposure } from './exposure.js';
import { SnapDetector } from './snap-detector.js';
import { MlClient } from './ml-client.js';
import { isEmptyRoomMask } from './capture-quality.js';

const SNAP_COOLDOWN_MS = 1200;
const CROSSFADE_SECONDS = 0.4;
const NO_PERSON_SECONDS = 0.5;

// States: 'visible' -> 'vanishing' -> 'vanished' -> 'appearing' -> 'visible'
export class Engine {
  constructor(notify) {
    this.notify = notify;
    this.settings = { ...DEFAULT_SETTINGS };
    this.mlUrls = null;
    this.ml = null; // the AI models, running in a hidden extension frame
    this.mask = null; // latest person mask from the models
    this.maskFresh = false;
    this.aspect = 16 / 9;
    this.state = 'visible';
    this.renderer = null;
    this.snap = new SnapDetector();
    this.pipes = new Set();
    this.primary = null;
    this.lastPipeGone = 0;

    this.pendingToggle = false;
    this.snapWaitingForMask = false;
    this.pendingSegFrame = null;
    this.maskFrame = null;
    this.latestMaskFrame = null;
    this.justStartedTransition = false;
    this.pendingCapture = false;
    this.captureCleanFrames = 0;
    this.captureNoticeAt = 0;
    this.captureStartedAt = 0;
    this.animStart = 0;
    this.animTotal = EFFECT_SECONDS;
    this.cooldownUntil = 0;
    this.lastSegAt = 0;
    this.segCost = 0;
    this.uploadedStamp = null;
    // trusted = the user captured the empty room, so it must never be repainted
    this.trusted = false;
    this.validating = null;
    this.lowScoreRun = 0;
    this.pendingPlate = null;
    this.lastDebug = 0;
  }

  // ---- settings, commands -------------------------------------------------

  // mlUrls: where the models live, see MlClient.
  configure(settings, mlUrls) {
    this.settings = { ...DEFAULT_SETTINGS, ...settings };
    if (mlUrls) this.mlUrls = mlUrls;
    this.snap.sensitivity = this.settings.sensitivity;
    if (!this.settings.enabled && this.state !== 'visible') this.setState('visible');
    this.publish();
  }

  requestToggle() {
    // Wait for a fresh segmentation result so the frozen person frame and
    // its matte always come from the exact same camera timestamp.
    this.snapWaitingForMask = true;
  }

  requestCapture() {
    if (this.state !== 'visible') {
      this.notify('capture-rejected', { reason: 'Return to the visible state before capturing the room.' });
      return;
    }
    this.pendingCapture = true;
    this.captureCleanFrames = 0;
    this.captureStartedAt = performance.now();
    this.notify('capture-checking', { message: 'Checking that the camera view is empty and steady...' });
  }

  isHidden() {
    return this.state !== 'visible';
  }

  micMuted() {
    return this.settings.muteMic && (this.state === 'vanishing' || this.state === 'vanished');
  }

  setState(state) {
    if (this.state === state) return;
    this.state = state;
    this.publish();
  }

  publish() {
    this.notify('state', {
      state: this.state,
      ready: !!this.ml?.ready,
      camera: this.pipes.size > 0,
      error: this.ml?.error || null,
      room: this.trusted && !this.validating ? 'captured' : 'auto',
      capturePending: this.pendingCapture,
      models: this.ml?.mode || null,
    });
  }

  // ---- camera pipelines ---------------------------------------------------

  addPipe(pipe) {
    // A fresh camera after a long gap is a new call: never start it hidden.
    if (this.pipes.size === 0 && this.lastPipeGone && performance.now() - this.lastPipeGone > 60000) {
      this.setState('visible');
    }
    this.pipes.add(pipe);
    this.publish();
  }

  removePipe(pipe) {
    this.pipes.delete(pipe);
    if (this.primary === pipe) this.primary = null;
    if (this.pipes.size === 0) this.lastPipeGone = performance.now();
    this.publish();
  }

  // ---- models -------------------------------------------------------------

  // Sends the frame to the models, unless they are still busy with the last
  // one. The hand model runs on every frame sent, the heavier person model
  // only a few times a second. While hidden, the per-frame "differs from the
  // room" check in the renderer covers the gaps.
  requestMl(frame, now) {
    if (this.ml.busy) return;
    const every = { visible: 150, vanishing: 100, vanished: 100, appearing: 0 }[this.state];
    const wantSeg = this.snapWaitingForMask || now - this.lastSegAt >= every;
    const alignedFrame = wantSeg ? frame.clone() : null;
    if (!this.ml.send(frame, wantSeg)) {
      alignedFrame?.close();
      return;
    }
    if (wantSeg) {
      this.lastSegAt = now;
      // Keep a clone of the exact frame sent with this segmentation request.
      // Never composite a fresh frame using a mask predicted for an older one.
      this.pendingSegFrame?.close();
      this.pendingSegFrame = alignedFrame;
      if (this.state === 'visible') this.ensureFrame(frame);
    }
  }

  onMlResult(res) {
    const now = performance.now();
    const fired = this.snap.update(res.hands, now, this.aspect);
    if (fired && now > this.cooldownUntil) this.snapWaitingForMask = true;
    if (res.mask) {
      this.maskFrame?.close();
      this.maskFrame = this.pendingSegFrame;
      this.pendingSegFrame = null;
      this.mask = res.mask;
      this.maskFresh = true;
      this.segCost = res.segMs;
      if (this.snapWaitingForMask) {
        this.pendingToggle = true;
        this.snapWaitingForMask = false;
      }
      if (this.pendingCapture) {
        const clean = isEmptyRoomMask(res.mask);
        this.captureCleanFrames = clean ? this.captureCleanFrames + 1 : 0;
        if (!clean && now - this.captureNoticeAt > 1200) {
          this.captureNoticeAt = now;
          this.notify('capture-waiting', { message: 'A person or movement is still detected. Keep the camera view empty and still.' });
        }
        if (this.captureCleanFrames >= 4) this.notify('capture-ready', { message: 'Empty view confirmed. Saving background...' });
      }
    } else if (this.pendingSegFrame) {
      this.pendingSegFrame.close();
      this.pendingSegFrame = null;
    }
    if (this.settings.debug && now - this.lastDebug > 100) {
      this.lastDebug = now;
      this.notify('debug', {
        hands: res.hands.length,
        features: this.snap.lastFeatures,
        fired,
        gain: this.renderer?.gain,
        roomScore: this.roomScore,
        segMs: Math.round(this.segCost),
        handMs: Math.round(res.handMs),
        noise: this.renderer?.noise,
      });
    }
  }
  ensureFrame(frame) {
    if (this.uploadedStamp === frame.timestamp) return;
    this.uploadedStamp = frame.timestamp;
    this.renderer.uploadFrame(frame);
  }

  // Runs when a new person mask has arrived: track the camera's exposure and
  // learn more of the empty room.
  applyMask() {
    const r = this.renderer;
    const mask = this.mask;
    if (!r.hasFrame) return;
    r.uploadMask(mask);

    const stats = r.readStats();
    if (stats) {
      const e = measureExposure(stats, STATS_W, STATS_H, mask);
      if (e.gain) {
        r.gain = r.gain.map((g, i) => g + (e.gain[i] - g) * 0.35);
        this.roomScore = e.score;
        if (e.noise !== null && r.filledReady) r.noise += (e.noise - r.noise) * 0.3;
        this.onRoomScore(e.score);
      }
    }
    const visible = this.state === 'visible';
    r.learn({ overwrite: !this.trusted && visible, wide: !visible });
    if (!visible) r.resolvePlate();
  }

  // score: share of the visible room that still looks like the empty-room plate.
  onRoomScore(score) {
    if (this.validating) {
      // A room restored from an earlier call must prove it is the same room.
      this.validating.push(score);
      if (this.validating.length < 5) return;
      const median = this.validating.sort((a, b) => a - b)[2];
      this.validating = null;
      if (median < 0.55) this.forgetRoom(false);
      else this.publish();
      return;
    }
    if (!this.trusted || this.state !== 'visible') return;
    // Camera moved or the room changed a lot: the captured room is useless now.
    this.lowScoreRun = score < 0.35 ? this.lowScoreRun + 1 : 0;
    if (this.lowScoreRun >= 15) this.forgetRoom(true);
  }

  forgetRoom(tellUser) {
    this.trusted = false;
    this.validating = null;
    this.lowScoreRun = 0;
    this.renderer.resetPlate();
    this.notify('plate-clear', {});
    if (tellUser) this.notify('room-changed', {});
    this.publish();
  }

  // Saves the captured room so the next call starts with it.
  async savePlate() {
    try {
      const { w, h, data } = this.renderer.readPlate();
      const canvas = new OffscreenCanvas(w, h);
      canvas.getContext('2d').putImageData(new ImageData(data, w, h), 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      this.notify('plate-save', { dataUrl });
    } catch (e) {
      console.warn('[Vanishify] could not save the empty room', e);
    }
  }

  // A room saved in an earlier call (data URL of a JPEG).
  async restorePlate(dataUrl) {
    try {
      const blob = await (await fetch(dataUrl)).blob();
      this.pendingPlate = await createImageBitmap(blob);
    } catch (e) {
      console.warn('[Vanishify] could not restore the empty room', e);
    }
  }

  // ---- per-frame entry point ----------------------------------------------

  // Called for every camera frame. Returns the frame to send to the call:
  // either the same frame (untouched) or a new one. Never closes `frame`.
  onFrame(frame, pipe) {
    const now = performance.now();
    if (!this.settings.enabled) return frame;
    if (!this.ml) {
      if (!this.mlUrls) return frame;
      this.ml = new MlClient(this.mlUrls, (res) => this.onMlResult(res), () => this.publish());
      this.ml.start();
    }
    this.ml.watchdog(now);
    // Before the models are up nothing can have vanished, so pass through.
    if (!this.ml.ready && this.state === 'visible') return frame;
    if (!this.primary || !this.pipes.has(this.primary) || now - this.primary.lastSeen > 500) {
      this.primary = pipe;
    }
    const w = frame.displayWidth;
    const h = frame.displayHeight;

    if (this.primary === pipe) {
      pipe.lastSeen = now;
      if (!this.renderer || this.renderer.lost) {
        this.renderer = new Renderer();
        this.trusted = false;
        this.validating = null;
        if (this.state !== 'visible') this.setState('vanished');
      }
      const r = this.renderer;
      if (r.ensurePlate(w, h)) {
        this.trusted = false;
        this.validating = null;
      }
      if (this.pendingPlate && this.state === 'visible') {
        const saved = this.pendingPlate;
        this.pendingPlate = null;
        if (!this.trusted && Math.abs(saved.width / saved.height - w / h) < 0.02) {
          r.installPlate(saved);
          this.trusted = true;
          this.validating = [];
        }
        saved.close();
      }
      if (this.state !== 'visible' && !r.filledReady) r.resolvePlate();
      this.aspect = w / h;
      // Upload and apply each matte against the precise source frame that
      // generated it, before scheduling inference on a newer camera frame.
      if (this.maskFresh && this.maskFrame) {
        this.ensureFrame(this.maskFrame);
        this.applyMask();
        this.maskFresh = false;
        this.latestMaskFrame?.close();
        this.latestMaskFrame = this.maskFrame;
        this.maskFrame = null;
      }
      this.step(frame, now);
      this.requestMl(frame, now);
      this.latestMaskFrame?.close();
      this.latestMaskFrame = null;
    }

    if (this.state === 'visible' || !this.renderer) return frame;

    const t = ((now - this.animStart) / 1000) * this.settings.speed;
    if (this.state === 'vanishing') {
      this.renderer.render(w, h, { person: 'snap', time: t });
    } else if (this.state === 'appearing') {
      const fade = Math.min(1, Math.max(0, (t - (this.animTotal - CROSSFADE_SECONDS)) / CROSSFADE_SECONDS));
      this.renderer.render(w, h, {
        person: this.animPerson ? 'live' : null,
        time: this.animTotal - t,
        liveMix: fade,
      });
    } else {
      this.renderer.render(w, h, {});
    }
    return new VideoFrame(this.renderer.canvas, {
      timestamp: frame.timestamp,
      duration: frame.duration ?? undefined,
      alpha: 'discard',
    });
  }

  // State machine. Runs once per frame of the primary camera pipeline.
  step(frame, now) {
    const r = this.renderer;

    if (this.pendingCapture && now - this.captureStartedAt > 10000) {
      this.pendingCapture = false;
      this.captureCleanFrames = 0;
      this.notify('capture-rejected', { reason: 'Could not confirm an empty, steady camera view. Please try again with nobody in frame.' });
      this.publish();
    }

    if (this.pendingCapture && this.captureCleanFrames >= 4 && this.latestMaskFrame && this.state === 'visible') {
      // Capture the same timestamp that the empty-frame AI result validated.
      this.pendingCapture = false;
      this.captureCleanFrames = 0;
      this.ensureFrame(this.latestMaskFrame);
      r.gain = [1, 1, 1];
      r.learn({ force: true });
      this.trusted = true;
      this.validating = null;
      this.lowScoreRun = 0;
      r.resolvePlate();
      this.savePlate();
      this.notify('captured', {});
      this.publish();
    }

    if (this.pendingToggle) {
      // Keep the command queued while the dust transition is running.
      // The old implementation cleared pendingToggle in every state, which
      // silently lost a second snap received during vanishing/appearing.
      if (this.state === 'visible' && this.latestMaskFrame) {
        this.pendingToggle = false;
        this.startVanish(this.latestMaskFrame, now);
        this.justStartedTransition = true;
      } else if (this.state === 'vanished' && this.latestMaskFrame) {
        this.pendingToggle = false;
        this.startAppear(this.latestMaskFrame, now);
        this.justStartedTransition = true;
      }
      // For 'vanishing' and 'appearing', leave it pending. It will be
      // consumed on the first frame after the current transition completes.
    }

    if (this.state !== 'visible' && !this.justStartedTransition) {
      this.ensureFrame(frame);
      r.updatePerson();
    }
    this.justStartedTransition = false;

    const t = ((now - this.animStart) / 1000) * this.settings.speed;
    if (this.state === 'vanishing' && t >= this.animTotal) {
      this.cooldownUntil = now + SNAP_COOLDOWN_MS;
      this.setState('vanished');
    } else if (this.state === 'appearing' && t >= this.animTotal) {
      this.cooldownUntil = now + SNAP_COOLDOWN_MS;
      this.setState('visible');
    }
  }

  startVanish(frame, now) {
    const r = this.renderer;
    const mask = this.mask;
    this.ensureFrame(frame);
    // Everything well away from the person is the room as of this instant.
    if (mask) r.learn({ overwrite: !this.trusted, wide: true });
    r.resolvePlate();
    r.updatePerson(frame); // freezes this frame: it is what turns to dust
    r.setBBox(mask?.bbox || [0, 0, 1, 1]);
    this.animTotal = EFFECT_SECONDS;
    this.animStart = now;
    this.setState('vanishing');
  }

  startAppear(frame, now) {
    const r = this.renderer;
    const mask = this.mask;
    this.ensureFrame(frame);
    r.updatePerson();
    this.animPerson = !!mask?.bbox;
    if (this.animPerson) r.setBBox(mask.bbox);
    this.animTotal = this.animPerson ? EFFECT_SECONDS : NO_PERSON_SECONDS;
    this.animStart = now;
    this.setState('appearing');
  }
}
