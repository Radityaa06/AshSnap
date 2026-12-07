// Downloads the MediaPipe hand model used only for finger-snap recognition.
import { mkdirSync, writeFileSync } from 'node:fs';

const base = 'https://storage.googleapis.com/mediapipe-models';
const models = {
  'hand_landmarker.task': `${base}/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task`,
};
mkdirSync('assets/models', { recursive: true });
for (const [name, url] of Object.entries(models)) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  writeFileSync(`assets/models/${name}`, Buffer.from(await res.arrayBuffer()));
  console.log('downloaded', name);
}
