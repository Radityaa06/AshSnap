// Combines Longpipe's matte-only video output with the raw camera and the
// saved empty room. The alpha mask is used in reverse: replace the person
// region with the room plate, and keep every other pixel live.
const VERTEX = [
  "#version 300 es",
  "const vec2 P[6] = vec2[6](",
  "  vec2(-1.0,-1.0), vec2(1.0,-1.0), vec2(-1.0,1.0),",
  "  vec2(-1.0,1.0), vec2(1.0,-1.0), vec2(1.0,1.0)",
  ");",
  "out vec2 vUv;",
  "void main() {",
  "  vec2 p = P[gl_VertexID];",
  "  vUv = p * 0.5 + 0.5;",
  "  gl_Position = vec4(p, 0.0, 1.0);",
  "}"
].join("\n");

const FRAGMENT = [
  "#version 300 es",
  "precision highp float;",
  "uniform sampler2D uLive;",
  "uniform sampler2D uMatte;",
  "uniform sampler2D uPlate;",
  "uniform float uReplace;",
  "uniform float uMatteReady;",
  "in vec2 vUv;",
  "out vec4 fragColor;",
  "void main() {",
  "  vec3 live = texture(uLive, vUv).rgb;",
  "  vec3 plate = texture(uPlate, vUv).rgb;",
  "  float alpha = clamp(texture(uMatte, vUv).r, 0.0, 1.0);",
  "  float replace = clamp(uReplace * uMatteReady, 0.0, 1.0);",
  "  fragColor = vec4(mix(live, plate, alpha * replace), 1.0);",
  "}"
].join("\n");

export class MatteCompositor {
  constructor(sourceTrack, matteTrack, onEnded = () => {}) {
    this.sourceTrack = sourceTrack;
    this.matteTrack = matteTrack;
    this.onEnded = onEnded;
    this.canvas = document.createElement('canvas');
    const gl = this.canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      preserveDrawingBuffer: true, premultipliedAlpha: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('AshSnap needs WebGL2 to composite the saved room.');
    this.gl = gl;
    this.program = this.createProgram();
    this.textures = [0,1,2].map(() => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    });
    this.frameTextureSizes = [null, null];
    this.uniforms = {
      live: gl.getUniformLocation(this.program,'uLive'),
      matte: gl.getUniformLocation(this.program,'uMatte'),
      plate: gl.getUniformLocation(this.program,'uPlate'),
      replace: gl.getUniformLocation(this.program,'uReplace'),
      matteReady: gl.getUniformLocation(this.program,'uMatteReady'),
    };
    this.replaceTarget = 0;
    this.replaceMix = 0;
    this.transitionStep = 0.125;
    this.matteReady = false;
    this.plateBitmap = null;
    this.plateDirty = false;
    this.stopped = false;
    this.outputStream = this.canvas.captureStream(30);
    this.outputTrack = this.outputStream.getVideoTracks()[0];
    this.ready = this.start();
  }

  createProgram() {
    const gl = this.gl;
    const compile = (type, source) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const message = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error('AshSnap compositor shader failed: ' + message);
      }
      return shader;
    };
    const vertex = compile(gl.VERTEX_SHADER, VERTEX);
    const fragment = compile(gl.FRAGMENT_SHADER, FRAGMENT);
    const program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error('AshSnap compositor link failed: ' + gl.getProgramInfoLog(program));
    }
    return program;
  }

  async setPlate(dataUrl) {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(dataUrl || '');
    if (!match) throw new Error('Saved room image is invalid. Capture it again.');
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i=0;i<binary.length;i++) bytes[i] = binary.charCodeAt(i);
    const bitmap = await createImageBitmap(new Blob([bytes], {type:match[1]}));
    this.plateBitmap?.close();
    this.plateBitmap = bitmap;
    this.plateDirty = true;
  }

  setMatteReady(ready) { this.matteReady = !!ready; }
  setReplace(enabled, speed = 1) {
    this.replaceTarget = enabled ? 1 : 0;
    this.transitionStep = Math.max(0.04, Math.min(0.25, 0.125 * Number(speed || 1)));
  }

  render(liveFrame, matteFrame) {
    if (this.stopped || !liveFrame || !matteFrame) return;
    const width = liveFrame.displayWidth || liveFrame.codedWidth;
    const height = liveFrame.displayHeight || liveFrame.codedHeight;
    if (!width || !height) return;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    const gl = this.gl;
    if (gl.isContextLost()) throw new Error('AshSnap WebGL2 context was lost.');
    gl.viewport(0,0,width,height);
    gl.useProgram(this.program);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);

    // Allocate each stream texture only when its dimensions change, then
    // update in place. Recreating 1080p textures on every camera frame adds
    // avoidable GPU allocation and can worsen edge jitter on integrated GPUs.
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D,this.textures[0]);
    if (!this.frameTextureSizes[0] || this.frameTextureSizes[0].w !== width || this.frameTextureSizes[0].h !== height) {
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,width,height,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
      this.frameTextureSizes[0] = {w:width,h:height};
    }
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,liveFrame);
    gl.uniform1i(this.uniforms.live,0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D,this.textures[1]);
    if (!this.frameTextureSizes[1] || this.frameTextureSizes[1].w !== width || this.frameTextureSizes[1].h !== height) {
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,width,height,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
      this.frameTextureSizes[1] = {w:width,h:height};
    }
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,matteFrame);
    gl.uniform1i(this.uniforms.matte,1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D,this.textures[2]);
    if (this.plateBitmap && this.plateDirty) {
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,this.plateBitmap);
      this.plateDirty = false;
    }
    gl.uniform1i(this.uniforms.plate,2);

    const delta = this.replaceTarget - this.replaceMix;
    this.replaceMix += Math.max(-this.transitionStep,Math.min(this.transitionStep,delta));
    gl.uniform1f(this.uniforms.replace,this.replaceMix);
    gl.uniform1f(this.uniforms.matteReady,this.matteReady && this.plateBitmap ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES,0,6);
  }

  async start() {
    let rawReader = null, matteReader = null;
    let raw = null, matte = null, failure = null;
    try {
      const rawProcessor = new MediaStreamTrackProcessor({track:this.sourceTrack});
      const matteProcessor = new MediaStreamTrackProcessor({track:this.matteTrack});
      rawReader = rawProcessor.readable.getReader();
      matteReader = matteProcessor.readable.getReader();
      this.rawReader = rawReader;
      this.matteReader = matteReader;

      while (!this.stopped) {
        if (!raw) raw = await rawReader.read();
        if (!matte) matte = await matteReader.read();
        if (raw.done || matte.done) break;
        const delta = raw.value.timestamp - matte.value.timestamp;
        if (Math.abs(delta) > 50000) {
          // Never apply a matte to a visibly different camera moment.
          if (delta < 0) { raw.value.close(); raw = null; }
          else { matte.value.close(); matte = null; }
          continue;
        }
        this.render(raw.value,matte.value);
        raw.value.close(); matte.value.close();
        raw = null; matte = null;
      }
    } catch (error) {
      failure = error;
    } finally {
      raw?.value?.close?.();
      matte?.value?.close?.();
      try { rawReader?.releaseLock(); } catch {}
      try { matteReader?.releaseLock(); } catch {}
      if (!this.stopped) {
        this.stopped = true;
        this.outputStream.getTracks().forEach(t=>t.stop());
        this.onEnded(failure);
      }
    }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    try { this.sourceTrack?.stop(); } catch {}
    this.rawReader?.cancel().catch(()=>{});
    this.matteReader?.cancel().catch(()=>{});
    this.outputStream?.getTracks().forEach(t=>t.stop());
    this.plateBitmap?.close();
    this.textures?.forEach(t=>this.gl.deleteTexture(t));
    if (this.program) this.gl.deleteProgram(this.program);
  }
}
