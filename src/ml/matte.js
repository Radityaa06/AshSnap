// Convert MediaPipe Selfie Multiclass confidence channels into a person matte.
// Channel order: 0 background, 1 hair, 2 body-skin, 3 face-skin,
// 4 clothes, 5 accessories/others.
export function humanMatteFromConfidenceMasks(masks) {
  if (!Array.isArray(masks) || masks.length === 0) return null;
  const width = masks[0].width;
  const height = masks[0].height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return null;
  const channels = masks.map((mask) => mask.data);
  if (channels.some((channel) => !channel || channel.length !== width * height)) return null;

  const data = new Uint8Array(width * height);
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      let confidence = 0;
      if (channels.length > 1) {
        // Sum the mutually-exclusive human classes, including accessories.
        for (let k = 1; k <= Math.min(5, channels.length - 1); k++) {
          confidence += channels[k][i];
        }
        confidence = Math.min(1, confidence);
      } else {
        confidence = channels[0][i];
      }
      data[i] = Math.round(Math.max(0, Math.min(1, confidence)) * 255);
      if (confidence > 0.45) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  const bbox = x1 < 0 ? null : [x0 / width, y0 / height, (x1 - x0 + 1) / width, (y1 - y0 + 1) / height];
  return { w: width, h: height, data, bbox };
}
