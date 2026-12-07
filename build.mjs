// Builds the unpacked extension into dist/.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const out = 'dist';
rmSync(out, { recursive: true, force: true });
mkdirSync(out);

for (const f of ['assets/models/hand_landmarker.task', 'assets/models/selfie_multiclass_256x256.tflite', 'assets/longpipe-worker.js']) {
  if (!existsSync(f)) {
    console.error(`Missing ${f}. Run: npm run models`);
    process.exit(1);
  }
}

const dev = process.argv.includes('--dev'); // also run on http://localhost (tests)
const { SITE_PATTERNS } = await import('./src/shared/protocol.js');
const sites = dev ? [...SITE_PATTERNS, 'http://localhost/*'] : SITE_PATTERNS;
const hosts = [...sites, 'https://cdn.longpipe.dev/*'];

const common = { bundle: true, minify: false, target: 'chrome111', logLevel: 'warning' };
const bundle = (entry, name, format, extra = {}) =>
  build({ ...common, entryPoints: [entry], outfile: `${out}/${name}`, format, ...extra });
await bundle('src/hook/index.js', 'hook.js', 'iife'); // page world, tiny
await bundle('src/content/index.js', 'content.js', 'iife'); // extension world, includes the engine
await bundle('src/ml/index.js', 'ml.js', 'esm', { external: ['node:module'] }); // model frame
await bundle('src/ml/local.js', 'ml-local.js', 'esm', { external: ['node:module'] }); // same models, in-page fallback
await bundle('src/engine/index.js', 'engine.js', 'esm'); // only for the test bench in demo/
await bundle('src/background.js', 'background.js', 'esm');
await bundle('src/popup/popup.js', 'popup.js', 'esm', { external: ['node:module'] });
await bundle('src/popup/capture.js', 'capture.js', 'esm', { external: ['node:module'] });

// The list of supported sites lives in one place, src/shared/protocol.js.
const manifest = readFileSync('src/manifest.json', 'utf8')
  .replaceAll('"__SITES__"', JSON.stringify(sites))
  .replaceAll('"__HOSTS__"', JSON.stringify(hosts));
writeFileSync(`${out}/manifest.json`, manifest);
cpSync('src/popup/popup.html', `${out}/popup.html`);
cpSync('src/popup/capture.html', `${out}/capture.html`);
cpSync('src/popup/capture.css', `${out}/capture.css`);
cpSync('THIRD_PARTY_NOTICES.md', `${out}/THIRD_PARTY_NOTICES.md`);
cpSync('src/ml/ml.html', `${out}/ml.html`);
cpSync('src/popup/popup.css', `${out}/popup.css`);
cpSync('assets/icons', `${out}/icons`, { recursive: true });
cpSync('assets/models', `${out}/models`, { recursive: true });
cpSync('assets/longpipe-worker.js', `${out}/longpipe-worker.js`);
mkdirSync(`${out}/wasm`);
cpSync(
  'node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_module_internal.wasm',
  `${out}/wasm/vision_wasm_module_internal.wasm`,
);
console.log('Built extension in dist/');
