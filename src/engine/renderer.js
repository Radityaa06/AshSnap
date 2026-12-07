import {
  VS_FULLSCREEN,
  FS_LEARN,
  FS_DIFF,
  FS_FG,
  FS_COMBINE,
  FS_ROOM,
  FS_RESID,
  FS_STATS,
  FS_RESOLVE,
  FS_BLIT,
  FS_PERSON,
  VS_PARTICLES,
  FS_PARTICLES,
} from './shaders.js';

// Effect timing in seconds (at speed 1).
export const SWEEP_SECONDS = 2.0;
export const LIFE_SECONDS = 1.3;
// Last particle is born at SWEEP + 0.12 and lives at most LIFE * 1.2.
export const EFFECT_SECONDS = SWEEP_SECONDS + 0.12 + LIFE_SECONDS * 1.2;

const MAX_PLATE_DIM = 1280;
export const STATS_W = 32;
export const STATS_H = 18;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error('Vanishify shader: ' + gl.getShaderInfoLog(sh));
  }
  return sh;
}

function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error('Vanishify program: ' + gl.getProgramInfoLog(p));
  }
  const uniforms = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const name = gl.getActiveUniform(p, i).name;
    uniforms[name] = gl.getUniformLocation(p, name);
  }
  return { p, u: uniforms };
}

const lodFor = (size, target) => Math.max(0, Math.log2(size / target));

// Owns the WebGL canvas and everything drawn with it:
//   - the plate: the learned or captured "empty room"
//   - the person mask: person model OR "differs from the empty room"
//   - the output: live room with the person removed, plus the dust effect
export class Renderer {
  constructor() {
    this.canvas = new OffscreenCanvas(16, 16);
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error('Vanishify: WebGL2 is not available');
    this.gl = gl;
    this.lost = false;
    this.canvas.addEventListener('webglcontextlost', () => {
      this.lost = true;
    });

    const fs = (src) => program(gl, VS_FULLSCREEN, src);
    this.progLearn = fs(FS_LEARN);
    this.progDiff = fs(FS_DIFF);
    this.progFg = fs(FS_FG);
    this.progCombine = fs(FS_COMBINE);
    this.progRoom = fs(FS_ROOM);
    this.progResid = fs(FS_RESID);
    this.progStats = fs(FS_STATS);
    this.progResolve = fs(FS_RESOLVE);
    this.progBlit = fs(FS_BLIT);
    this.progPerson = fs(FS_PERSON);
    this.progParticles = program(gl, VS_PARTICLES, FS_PARTICLES);

    this.vao = gl.createVertexArray();
    this.fbo = gl.createFramebuffer();
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);

    this.frameTex = this.makeTexture(true); // live camera frame, with mips
    this.maskTex = this.makeTexture(); // person model output
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(1));
    this.snapTex = this.makeTexture(); // frozen frame that turns to dust
    this.hasFrame = false;
    this.frameW = 0;
    this.frameH = 0;

    this.plateW = 0;
    this.plateH = 0;
    this.plates = null; // two textures, ping-ponged while learning
    this.plateCur = 0;
    this.filledTex = null; // plate with unknown holes filled in
    this.filledReady = false;
    this.personReady = false;
    this.gain = [1, 1, 1]; // live exposure relative to the plate
    this.noise = 0; // camera grain strength
    this.statsTex = this.makeTexture();
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, STATS_W, STATS_H * 2);
    this.statsBuf = new Uint8Array(STATS_W * STATS_H * 2 * 4);

    this.bbox = [0, 0, 1, 1];
    this.dir = 1;
  }

  makeTexture(mip = false) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_NEAREST : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  // Starts drawing into a texture (or the canvas when tex is null).
  target(tex, w, h) {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, tex ? this.fbo : null);
    if (tex) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
  }

  use(prog, flip = 0) {
    this.gl.useProgram(prog.p);
    this.gl.uniform1f(prog.u.uFlip, flip);
    return prog.u;
  }

  bind(unit, tex, loc) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(loc, unit);
  }

  draw() {
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
  }

  // (Re)allocates the plate when the camera's aspect ratio changes.
  // Returns true when the plate was reset.
  ensurePlate(w, h) {
    const k = Math.min(1, MAX_PLATE_DIM / Math.max(w, h));
    const pw = Math.max(2, Math.round(w * k));
    const ph = Math.max(2, Math.round(h * k));
    if (this.plates && Math.abs(pw / ph - this.plateW / this.plateH) < 0.01) return false;
    const gl = this.gl;
    for (const t of [...(this.plates || []), this.filledTex, this.diffTex, this.fgTex, this.livePersonTex, this.snapPersonTex, this.residTex]) {
      if (t) gl.deleteTexture(t);
    }
    this.plateW = pw;
    this.plateH = ph;
    this.plateLevels = Math.floor(Math.log2(Math.max(pw, ph))) + 1;
    const alloc = (format, tw, th, levels = 1) => {
      const t = this.makeTexture(levels > 1);
      gl.texStorage2D(gl.TEXTURE_2D, levels, format, tw, th);
      return t;
    };
    this.plates = [0, 1].map(() => alloc(gl.RGBA8, pw, ph, this.plateLevels));
    this.filledTex = alloc(gl.RGBA8, pw, ph, this.plateLevels);
    this.residTex = alloc(gl.R8, pw, ph, this.plateLevels);
    this.fgW = Math.max(2, Math.round(pw / 4));
    this.fgH = Math.max(2, Math.round(ph / 4));
    this.diffTex = alloc(gl.R8, this.fgW, this.fgH);
    this.fgTex = alloc(gl.R8, this.fgW, this.fgH);
    this.personW = Math.max(2, Math.round(pw / 2));
    this.personH = Math.max(2, Math.round(ph / 2));
    this.livePersonTex = alloc(gl.R8, this.personW, this.personH);
    this.snapPersonTex = alloc(gl.R8, this.personW, this.personH);
    this.resetPlate();
    return true;
  }

  // Forgets the empty room.
  resetPlate() {
    const gl = this.gl;
    for (const t of this.plates) {
      this.target(t, this.plateW, this.plateH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    this.plateCur = 0;
    this.filledReady = false;
    this.personReady = false;
    this.gain = [1, 1, 1];
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  uploadFrame(frame) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.frameTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.frameW = frame.displayWidth || frame.width;
    this.frameH = frame.displayHeight || frame.height;
    this.hasFrame = true;
  }

  // mask: { w, h, data: Uint8Array } where 255 = person.
  uploadMask(mask) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, mask.w, mask.h, 0, gl.RED, gl.UNSIGNED_BYTE, mask.data);
  }

  // Updates the plate from the last uploaded frame and mask.
  //   force:     take the whole image as the empty room
  //   overwrite: known pixels may be replaced (see FS_LEARN)
  //   wide:      keep further away from the person
  //   source:    texture to learn from (default: the live frame)
  learn({ force = false, overwrite = false, wide = false, source = this.frameTex } = {}) {
    if (!this.plates || (source === this.frameTex && !this.hasFrame)) return;
    const gl = this.gl;
    const next = 1 - this.plateCur;
    this.target(this.plates[next], this.plateW, this.plateH);
    const u = this.use(this.progLearn);
    const r = wide ? 0.09 : 0.05;
    gl.uniform1f(u.uForce, force ? 1 : 0);
    gl.uniform1f(u.uOverwrite, overwrite ? 1 : 0);
    gl.uniform2f(u.uRadius, (r * this.plateH) / this.plateW, r);
    gl.uniform3fv(u.uGain, this.gain);
    this.bind(0, this.plates[this.plateCur], u.uPrev);
    this.bind(1, source, u.uFrame);
    this.bind(2, this.maskTex, u.uMask);
    this.draw();
    this.plateCur = next;
    gl.bindTexture(gl.TEXTURE_2D, this.plates[next]);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // Uses a still image (ImageBitmap / VideoFrame) as the whole empty room.
  installPlate(image) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.snapTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    this.gain = [1, 1, 1];
    this.learn({ force: true, source: this.snapTex });
    this.filledReady = false;
  }

  // Reads the plate back so it can be saved for the next call.
  readPlate() {
    const gl = this.gl;
    const data = new Uint8ClampedArray(this.plateW * this.plateH * 4);
    this.target(this.plates[this.plateCur], this.plateW, this.plateH);
    gl.readPixels(0, 0, this.plateW, this.plateH, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { w: this.plateW, h: this.plateH, data };
  }

  // Bakes the plate, with never-seen holes filled in, into filledTex.
  resolvePlate() {
    if (!this.plates) return;
    const gl = this.gl;
    this.target(this.filledTex, this.plateW, this.plateH);
    const u = this.use(this.progResolve);
    gl.uniform1f(u.uLevels, this.plateLevels - 1);
    this.bind(0, this.plates[this.plateCur], u.uPlate);
    this.draw();
    gl.bindTexture(gl.TEXTURE_2D, this.filledTex);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.filledReady = true;
  }

  // Works out where the person is in the last uploaded frame:
  // person model OR "does not look like the empty room".
  // Pass the frame to also freeze it, and its mask, for the dust effect.
  updatePerson(frame = null) {
    if (!this.filledReady || !this.hasFrame) return;
    const gl = this.gl;

    this.target(this.diffTex, this.fgW, this.fgH);
    let u = this.use(this.progDiff);
    gl.uniform3fv(u.uGain, this.gain);
    gl.uniform1f(u.uLodFrame, lodFor(this.frameH, this.fgH));
    gl.uniform1f(u.uLodPlate, lodFor(this.plateH, this.fgH));
    this.bind(0, this.frameTex, u.uFrame);
    this.bind(1, this.filledTex, u.uFilled);
    this.bind(2, this.plates[this.plateCur], u.uPlate);
    this.draw();

    this.target(this.fgTex, this.fgW, this.fgH);
    u = this.use(this.progFg);
    gl.uniform2f(u.uTexel, 1 / this.fgW, 1 / this.fgH);
    this.bind(0, this.diffTex, u.uDiff);
    this.draw();

    for (const tex of frame ? [this.livePersonTex, this.snapPersonTex] : [this.livePersonTex]) {
      this.target(tex, this.personW, this.personH);
      u = this.use(this.progCombine);
      this.bind(0, this.maskTex, u.uMask);
      this.bind(1, this.fgTex, u.uFg);
      this.bind(2, this.frameTex, u.uGuide);
      this.draw();
    }
    if (frame) {
      gl.bindTexture(gl.TEXTURE_2D, this.snapTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.personReady = true;
  }

  // Reads a tiny version of the live frame and of the plate. Returns
  // Uint8Array RGBA, STATS_W x (2 * STATS_H): live rows first (alpha = grain),
  // then plate rows (alpha = how much of that cell is known). Top to bottom.
  readStats() {
    if (!this.plates || !this.hasFrame) return null;
    const gl = this.gl;
    if (this.filledReady) {
      this.target(this.residTex, this.plateW, this.plateH);
      const ur = this.use(this.progResid);
      gl.uniform3fv(ur.uGain, this.gain);
      this.bind(0, this.frameTex, ur.uFrame);
      this.bind(1, this.filledTex, ur.uFilled);
      this.draw();
      gl.bindTexture(gl.TEXTURE_2D, this.residTex);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    this.target(this.statsTex, STATS_W, STATS_H * 2);
    const u = this.use(this.progStats);
    gl.uniform1f(u.uHasResid, this.filledReady ? 1 : 0);
    this.bind(2, this.residTex, u.uResid);
    gl.uniform1f(u.uLodFrame, lodFor(this.frameW, STATS_W));
    gl.uniform1f(u.uLodPlate, lodFor(this.plateW, STATS_W));
    this.bind(0, this.frameTex, u.uFrame);
    this.bind(1, this.plates[this.plateCur], u.uPlate);
    this.draw();
    gl.readPixels(0, 0, STATS_W, STATS_H * 2, gl.RGBA, gl.UNSIGNED_BYTE, this.statsBuf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return this.statsBuf;
  }

  setBBox(bbox) {
    this.bbox = bbox;
  }

  // Draws one output frame into this.canvas: the live room without the person,
  // then optionally the dissolving person on top.
  //   person:  null | 'snap' (frozen snapshot) | 'live' (current frame)
  //   time:    seconds into the dust effect
  //   liveMix: 0..1 crossfade to the untouched live frame
  render(w, h, { person = null, time = 0, liveMix = 0 }) {
    const gl = this.gl;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.target(null, w, h);
    gl.clearColor(0.08, 0.08, 0.08, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (this.filledReady && this.hasFrame && this.personReady) {
      const u = this.use(this.progRoom, 1);
      gl.uniform3fv(u.uGain, this.gain);
      // Keep background replacement close to the actual silhouette. The old 5% radius expanded to dozens of pixels and made a visible halo.\n      gl.uniform2f(u.uRadius, (0.008 * h) / w, 0.008);
      gl.uniform1f(u.uNoise, this.noise);
      gl.uniform2f(u.uSeed, Math.random(), Math.random());
      this.bind(0, this.frameTex, u.uFrame);
      this.bind(1, this.filledTex, u.uFilled);
      this.bind(2, this.livePersonTex, u.uPerson);
      this.draw();
    } else if (this.filledReady) {
      this.blit(this.filledTex, 1);
    }

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    if (person && this.personReady) {
      const snap = person === 'live' ? this.frameTex : this.snapTex;
      const mask = person === 'live' ? this.livePersonTex : this.snapPersonTex;
      // 2px dust grains at 360p, 3px at 720p and up.
      const cellPx = Math.max(2, Math.round(w / 480));
      const gw = Math.ceil(w / cellPx);
      const gh = Math.ceil(h / cellPx);
      for (const prog of [this.progPerson, this.progParticles]) {
        const u = prog.u;
        gl.useProgram(prog.p);
        if (u.uFlip) gl.uniform1f(u.uFlip, 1);
        gl.uniform4fv(u.uBBox, this.bbox);
        gl.uniform2f(u.uGrid, gw, gh);
        gl.uniform1f(u.uTime, time);
        gl.uniform1f(u.uSweep, SWEEP_SECONDS);
        gl.uniform1f(u.uAspect, w / h);
        gl.uniform1f(u.uDir, this.dir);
        this.bind(0, snap, u.uSnap);
        this.bind(1, mask, u.uMask);
        if (prog === this.progPerson) {
          this.draw();
        } else {
          gl.uniform1f(u.uLife, LIFE_SECONDS);
          gl.uniform1f(u.uPointPx, cellPx);
          gl.drawArrays(gl.POINTS, 0, gw * gh);
        }
      }
    }

    if (liveMix > 0 && this.hasFrame) this.blit(this.frameTex, liveMix);
  }

  blit(tex, alpha) {
    const gl = this.gl;
    const u = this.use(this.progBlit, 1);
    gl.uniform1f(u.uAlpha, alpha);
    this.bind(0, tex, u.uTex);
    this.draw();
  }
}
