// GLSL for the dust effect. Convention everywhere: uv (0,0) is the TOP-left of
// the image, and textures are stored with the top row first.

// Fullscreen triangle, no vertex buffers needed.
// uFlip = 1 when drawing to the canvas, 0 when drawing into a texture, so that
// "top row first" holds in both cases.
export const VS_FULLSCREEN = `#version 300 es
uniform float uFlip;
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p.x * 2.0 - 1.0, uFlip > 0.5 ? 1.0 - p.y * 2.0 : p.y * 2.0 - 1.0, 0.0, 1.0);
}`;

// Background plate ("empty room") learning. Alpha = 1 marks a known pixel.
// Rules, in order:
//   - near the person (dilated mask): never touch
//   - not known yet: take the live pixel
//   - known: only replace it when uOverwrite is on. It is off once the user has
//     captured their empty room, and off while vanished, so that a body part
//     the person model missed can never be painted into the room.
// Live pixels are divided by the exposure gain so the plate keeps one exposure.
export const FS_LEARN = `#version 300 es
precision highp float;
uniform sampler2D uPrev;
uniform sampler2D uFrame;
uniform sampler2D uMask;
uniform vec2 uRadius;
uniform vec3 uGain;
uniform float uForce;
uniform float uOverwrite;
in vec2 vUv;
out vec4 o;
void main() {
  vec3 live = textureLod(uFrame, vUv, 0.0).rgb;
  if (uForce > 0.5) { o = vec4(live, 1.0); return; }
  vec4 prev = textureLod(uPrev, vUv, 0.0);
  float m = texture(uMask, vUv).r;
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 0.5236;
    vec2 dir = vec2(cos(a), sin(a)) * uRadius;
    m = max(m, texture(uMask, vUv + dir).r);
    m = max(m, texture(uMask, vUv + dir * 0.5).r);
  }
  if (m < 0.1 && (prev.a < 0.5 || uOverwrite > 0.5)) {
    o = vec4(clamp(live / uGain, 0.0, 1.0), 1.0);
  } else {
    o = prev;
  }
}`;

// Second way of finding the person: anything that does not look like the empty
// room. Compared on blurred (mip) versions so camera noise does not count.
export const FS_DIFF = `#version 300 es
precision highp float;
uniform sampler2D uFrame;
uniform sampler2D uFilled;
uniform sampler2D uPlate;
uniform vec3 uGain;
uniform float uLodFrame;
uniform float uLodPlate;
in vec2 vUv;
out vec4 o;
void main() {
  vec3 live = textureLod(uFrame, vUv, uLodFrame).rgb;
  vec3 room = min(textureLod(uFilled, vUv, uLodPlate).rgb * uGain, vec3(1.0));
  float known = textureLod(uPlate, vUv, uLodPlate).a;
  float d = length(live - room);
  o = vec4(smoothstep(0.045, 0.11, d) * step(0.9, known));
}`;

// Cleans the difference mask: lone noisy specks vanish, small holes close.
export const FS_FG = `#version 300 es
precision highp float;
uniform sampler2D uDiff;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 o;
void main() {
  float s = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      s += texture(uDiff, vUv + vec2(float(x), float(y)) * 1.5 * uTexel).r;
    }
  }
  o = vec4(smoothstep(0.14, 0.36, s / 9.0));
}`;

// Person = person model OR "differs from the empty room".
export const FS_COMBINE = `#version 300 es
precision highp float;
uniform sampler2D uMask;
uniform sampler2D uFg;
uniform sampler2D uGuide;
in vec2 vUv;
out vec4 o;
void main() {
  // Joint-bilateral upsampling: the 256px semantic matte is refined on the
  // higher-resolution camera image. Colour edges guide the matte so it follows
  // hair, shoulders and clothing boundaries instead of forming a soft halo.
  vec2 texel = 1.0 / vec2(textureSize(uMask, 0));
  vec3 centerGuide = textureLod(uGuide, vUv, 0.0).rgb;
  float weightedAlpha = 0.0;
  float totalWeight = 0.0;
  float support = 0.0;
  float maximum = 0.0;
  for (int y = -2; y <= 2; y++) {
    for (int x = -2; x <= 2; x++) {
      vec2 offset = vec2(float(x), float(y)) * texel;
      float alpha = texture(uMask, vUv + offset).r;
      vec3 guide = textureLod(uGuide, vUv + offset, 0.0).rgb;
      vec3 colorDelta = guide - centerGuide;
      float colorDistance = dot(colorDelta, colorDelta);
      float spatialDistance = float(x * x + y * y);
      float weight = exp(-colorDistance * 34.0 - spatialDistance * 0.28);
      weightedAlpha += alpha * weight;
      totalWeight += weight;
      support += step(0.30, alpha);
      maximum = max(maximum, alpha);
    }
  }
  float guidedAlpha = weightedAlpha / max(totalWeight, 0.0001);

  // Use room difference only as a restrained repair close to an AI-positive
  // silhouette. It must not independently turn furniture or room changes into
  // foreground.
  float nearPerson = smoothstep(0.5, 2.5, support);
  float repair = texture(uFg, vUv).r * nearPerson * 0.18;
  float alpha = max(guidedAlpha, repair);
  alpha = max(alpha, smoothstep(0.25, 0.65, maximum) * guidedAlpha);
  o = vec4(clamp(alpha, 0.0, 1.0));
}`;

// The room without the person, as live video: live camera everywhere except on
// and around the person, where the empty-room plate shows instead.
export const FS_ROOM = `#version 300 es
precision highp float;
uniform sampler2D uFrame;
uniform sampler2D uFilled;
uniform sampler2D uPerson;
uniform vec3 uGain;
uniform vec2 uRadius;
uniform float uNoise; // camera grain strength, measured from the live video
uniform vec2 uSeed;   // changes every frame
in vec2 vUv;
out vec4 o;
float grain(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1030) + uSeed);
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x) - 0.5;
}
void main() {
  vec3 live = textureLod(uFrame, vUv, 0.0).rgb;
  vec3 room = min(textureLod(uFilled, vUv, 0.0).rgb * uGain, vec3(1.0));
  // The plate is a still image. Give it the same dancing grain as the camera,
  // or the hidden area would stand out as a patch that is too calm.
  room = clamp(room + grain(gl_FragCoord.xy) * uNoise, 0.0, 1.0);
  float h = texture(uPerson, vUv).r;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.7854;
    vec2 dir = vec2(cos(a), sin(a)) * uRadius;
    h = max(h, texture(uPerson, vUv + dir).r);
    h = max(h, texture(uPerson, vUv + dir * 0.5).r);
  }
  o = vec4(mix(live, room, smoothstep(0.08, 0.35, h)), 1.0);
}`;

// Per-pixel brightness difference between the live frame and the room plate.
// Averaged over cells where the room matches, this is the camera's grain.
export const FS_RESID = `#version 300 es
precision highp float;
uniform sampler2D uFrame;
uniform sampler2D uFilled;
uniform vec3 uGain;
in vec2 vUv;
out vec4 o;
void main() {
  vec3 w = vec3(0.3, 0.6, 0.1);
  float a = dot(textureLod(uFrame, vUv, 0.0).rgb, w);
  float b = dot(min(textureLod(uFilled, vUv, 0.0).rgb * uGain, vec3(1.0)), w);
  o = vec4(min(abs(a - b) * 4.0, 1.0));
}`;

// Tiny image used to measure exposure drift on the CPU: top half is the live
// frame (alpha = grain, see FS_RESID), bottom half is the plate (alpha = how
// much of that cell is known).
export const FS_STATS = `#version 300 es
precision highp float;
uniform sampler2D uFrame;
uniform sampler2D uPlate;
uniform sampler2D uResid;
uniform float uHasResid;
uniform float uLodFrame;
uniform float uLodPlate;
in vec2 vUv;
out vec4 o;
void main() {
  vec2 uv = vec2(vUv.x, fract(vUv.y * 2.0));
  if (vUv.y < 0.5) {
    float resid = uHasResid > 0.5 ? textureLod(uResid, uv, uLodPlate).r : 0.0;
    o = vec4(textureLod(uFrame, uv, uLodFrame).rgb, resid);
  } else {
    vec4 p = textureLod(uPlate, uv, uLodPlate);
    o = vec4(p.a > 0.01 ? p.rgb / p.a : vec3(0.0), p.a);
  }
}`;

// Fills plate pixels that were never seen (always behind the person) from
// coarser mip levels, which average only the known pixels around the hole.
export const FS_RESOLVE = `#version 300 es
precision highp float;
uniform sampler2D uPlate;
uniform float uLevels;
in vec2 vUv;
out vec4 o;
void main() {
  vec4 c = textureLod(uPlate, vUv, 0.0);
  for (int i = 1; i < 14; i++) {
    if (float(i) > uLevels) break;
    c += (1.0 - c.a) * textureLod(uPlate, vUv, float(i));
  }
  o = vec4(c.a > 0.004 ? c.rgb / c.a : vec3(0.08), 1.0);
}`;

export const FS_BLIT = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform float uAlpha;
in vec2 vUv;
out vec4 o;
void main() {
  o = vec4(texture(uTex, vUv).rgb * uAlpha, uAlpha);
}`;

// Shared by the person pass and the particle pass so that a pixel stops being
// drawn as "solid person" at the exact moment its dust particle is born.
const DISSOLVE = `
uniform vec4 uBBox;    // person bounds in uv: x, y, width, height
uniform vec2 uGrid;    // particle grid size
uniform float uTime;   // seconds into the effect
uniform float uSweep;  // seconds the dissolve front takes to cross the body
uniform float uAspect;
uniform float uDir;    // +1: dust blows right, -1: left

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  return 0.6 * vnoise(p) + 0.3 * vnoise(p * 2.1 + 7.0) + 0.1 * vnoise(p * 4.3 + 13.0);
}
// When this pixel turns to dust. The front starts on the downwind side of the
// body and eats across it, with a ragged, patchy edge.
float startTime(vec2 uv, vec2 cell) {
  vec2 q = clamp((uv - uBBox.xy) / max(uBBox.zw, vec2(0.001)), 0.0, 1.0);
  float side = uDir > 0.0 ? 1.0 - q.x : q.x;
  float sweep = 0.62 * side + 0.13 * q.y + 0.35 * fbm(uv * vec2(uAspect, 1.0) * 5.0) - 0.05;
  return uSweep * clamp(sweep, 0.0, 1.0) + 0.12 * hash21(cell);
}`;

export const FS_PERSON = `#version 300 es
precision highp float;
uniform sampler2D uSnap;
uniform sampler2D uMask;
${DISSOLVE}
in vec2 vUv;
out vec4 o;
void main() {
  float a = smoothstep(0.35, 0.65, texture(uMask, vUv).r);
  if (a <= 0.0) discard;
  float left = startTime(vUv, floor(vUv * uGrid)) - uTime;
  if (left <= 0.0) discard;
  vec3 col = textureLod(uSnap, vUv, 0.0).rgb;
  // Skin "dries out" to ash just before it breaks away.
  float lum = dot(col, vec3(0.3, 0.6, 0.1));
  vec3 ash = vec3(0.16, 0.16, 0.19) * (0.55 + lum * 0.45);
  col = mix(ash, col, smoothstep(0.0, 0.22, left));
  o = vec4(col * a, a);
}`;

export const VS_PARTICLES = `#version 300 es
precision highp float;
uniform sampler2D uSnap;
uniform sampler2D uMask;
uniform float uLife;
uniform float uPointPx;
${DISSOLVE}
out vec4 vColor;
void main() {
  int gw = int(uGrid.x);
  vec2 cell = vec2(float(gl_VertexID % gw), float(gl_VertexID / gw));
  vec2 uv = (cell + 0.5) / uGrid;
  float age = uTime - startTime(uv, cell);
  float h = hash21(cell + 3.7);
  float h2 = hash21(cell + 9.1);
  float life = uLife * (0.6 + 0.6 * h);
  float m = textureLod(uMask, uv, 0.0).r;
  if (m < 0.5 || age < 0.0 || age > life) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vColor = vec4(0.0);
    return;
  }
  float k = age / life;
  // Wind carries the dust sideways and up, faster the longer it has flown.
  vec2 wind = vec2(uDir * 0.20 / uAspect, -0.09);
  vec2 p = uv + wind * (age + 0.8 * age * age) * (0.5 + h2);
  float ph = h * 6.2832;
  p += 0.03 * age * vec2(sin(ph + age * 3.0 + uv.y * 20.0) / uAspect,
                         cos(ph * 1.7 + age * 2.5 + uv.x * 20.0));
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
  gl_PointSize = uPointPx * mix(1.35, 0.4, k);
  vec3 col = textureLod(uSnap, uv, 0.0).rgb;
  float lum = dot(col, vec3(0.3, 0.6, 0.1));
  vec3 ash = vec3(0.16, 0.16, 0.19) * (0.55 + lum * 0.45);
  col = mix(col, ash, 0.85 * smoothstep(0.0, 0.5, k) + 0.15);
  vColor = vec4(col, 1.0 - smoothstep(0.5, 1.0, k));
}`;

export const FS_PARTICLES = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 o;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = vColor.a * smoothstep(0.5, 0.3, d);
  o = vec4(vColor.rgb * a, a);
}`;
