// Capture safety checks for the person-segmentation output.
// A capture is accepted only when the model reports no person bounding box
// and fewer than 0.5% of mask pixels have meaningful foreground confidence.
export function isEmptyRoomMask(mask) {
  if (!mask?.data || mask.bbox) return false;
  let foreground = 0;
  for (let i = 0; i < mask.data.length; i++) {
    if (mask.data[i] > 80) foreground++;
  }
  return foreground / Math.max(1, mask.data.length) < 0.005;
}
