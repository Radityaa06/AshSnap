// Compares a tiny version of the live frame with the empty-room plate to find
//   gain:  how much brighter/darker the camera is now than when the plate was
//          made (webcams change exposure when a person enters or leaves)
//   score: the share of the room that still looks like the plate, 0..1
//   noise: camera grain strength (0..1 colour units), from matching cells
// Cells on or next to the person are left out.
//
// stats: Uint8Array RGBA, w x (2 * h). Rows 0..h-1 live (alpha = mean per-pixel
//        brightness difference to the plate, times 4), rows h..2h-1 plate
//        (alpha = how much of the cell is known).
// mask:  { w, h, data: Uint8Array } with 255 = person, or null.
export function measureExposure(stats, w, h, mask) {
  const ratios = [[], [], []];
  const cells = [];
  for (let cy = 0; cy < h; cy++) {
    for (let cx = 0; cx < w; cx++) {
      const li = (cy * w + cx) * 4;
      const pi = ((cy + h) * w + cx) * 4;
      if (stats[pi + 3] < 242) continue; // plate not fully known here
      if (mask && nearPerson(mask, cx, cy, w, h)) continue;
      let ok = true;
      for (let c = 0; c < 3; c++) {
        const l = stats[li + c];
        const p = stats[pi + c];
        if (p < 12 || p > 245 || l > 245) ok = false; // too dark or clipped to trust
      }
      if (!ok) continue;
      for (let c = 0; c < 3; c++) ratios[c].push(stats[li + c] / stats[pi + c]);
      cells.push(li, pi);
    }
  }
  const valid = cells.length / 2;
  if (valid < 24) return { valid, gain: null, score: null, noise: null };

  const gain = ratios.map((r) => {
    r.sort((a, b) => a - b);
    return Math.min(2.5, Math.max(0.4, r[r.length >> 1]));
  });
  let matching = 0;
  const resid = [];
  for (let i = 0; i < cells.length; i += 2) {
    let d = 0;
    for (let c = 0; c < 3; c++) {
      const diff = (stats[cells[i] + c] - Math.min(255, stats[cells[i + 1] + c] * gain[c])) / 255;
      d += diff * diff;
    }
    if (Math.sqrt(d) < 0.1) {
      matching++;
      resid.push(stats[cells[i] + 3]);
    }
  }
  resid.sort((a, b) => a - b);
  // The difference of two noisy images is about 1.4x the grain of one; grain()
  // in the shader spans -0.5..0.5, so scale to an equivalent spread.
  const noise = resid.length ? Math.min(0.12, (resid[resid.length >> 1] / 255 / 4) * 2.2) : null;
  return { valid, gain, score: matching / valid, noise };
}

// True when the person mask is set anywhere in this cell or its neighbours.
function nearPerson(mask, cx, cy, w, h) {
  for (let dy = -1; dy <= 1; dy += 0.5) {
    for (let dx = -1; dx <= 1; dx += 0.5) {
      const x = Math.floor(((cx + 0.5 + dx) / w) * mask.w);
      const y = Math.floor(((cy + 0.5 + dy) / h) * mask.h);
      if (x < 0 || y < 0 || x >= mask.w || y >= mask.h) continue;
      if (mask.data[y * mask.w + x] > 50) return true;
    }
  }
  return false;
}
