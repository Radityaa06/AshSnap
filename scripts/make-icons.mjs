// Draws the Vanishify icon (a violet disc whose right side is blowing away as
// dust) and writes it as PNGs. No image libraries needed.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, sum]);
};
function png(size, rgba) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const hash = (x, y) => {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

// Returns [r, g, b, a] for a point in the unit square.
function shade(u, v) {
  const dx = u - 0.42, dy = v - 0.52;
  const d = Math.hypot(dx, dy);
  let a = 0;
  let r = 165, g = 107, b = 255;
  const t = (v - 0.1) / 0.85;
  r = 190 - 70 * t; g = 140 - 70 * t; b = 255 - 30 * t;
  if (d < 0.36) {
    // Solid on the left, eaten away toward the right.
    const cells = 9;
    const cx = Math.floor(u * cells), cy = Math.floor(v * cells);
    const keep = 1.25 - (u - 0.3) * 2.6;
    a = hash(cx, cy) < keep ? 1 : 0;
    if (u < 0.4) a = 1;
  } else {
    // Loose dust drifting up and to the right.
    const cells = 9;
    const cx = Math.floor(u * cells), cy = Math.floor(v * cells);
    const fu = u * cells - cx - 0.5, fv = v * cells - cy - 0.5;
    const drift = u - 0.5 + (0.6 - v) * 0.5;
    if (drift > 0 && d < 0.62 && hash(cx + 7, cy + 3) < 0.42 - drift * 0.35) {
      const rad = 0.34 - drift * 0.25;
      a = Math.hypot(fu, fv) < rad ? 0.9 - drift * 0.6 : 0;
    }
  }
  return [r, g, b, a];
}

mkdirSync('assets/icons', { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const px = Buffer.alloc(size * size * 4);
  const ss = 4; // supersampling
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let j = 0; j < ss; j++) {
        for (let i = 0; i < ss; i++) {
          const c = shade((x + (i + 0.5) / ss) / size, (y + (j + 0.5) / ss) / size);
          r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
        }
      }
      const o = (y * size + x) * 4;
      if (a > 0) px.set([r / a, g / a, b / a, (a / (ss * ss)) * 255], o);
    }
  }
  writeFileSync(`assets/icons/icon${size}.png`, png(size, px));
}
console.log('icons written to assets/icons');
