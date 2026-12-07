// Build Longpipe's own worker entry as a static extension file.
//
// Longpipe's published npm bundle embeds its worker source in a Blob URL.
// Chrome Manifest V3 extension_pages cannot permit worker-src blob:. This
// script compiles the same upstream worker entry to a normal packaged file;
// LongpipeEngine redirects only Longpipe's Blob module worker to this file.
import { build } from 'esbuild';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const sourceRoot = process.argv[2] ? resolve(process.argv[2]) : null;
if (!sourceRoot || !existsSync(resolve(sourceRoot, 'pipeline/worker/index.ts'))) {
  throw new Error('Pass the path to the pinned Longpipe src directory.');
}

const tildeAlias = {
  name: 'longpipe-source-alias',
  setup(buildApi) {
    buildApi.onResolve({ filter: /^~\// }, (args) => ({
      path: resolve(sourceRoot, args.path.slice(2)),
    }));
  },
};

mkdirSync('assets', { recursive: true });
await build({
  entryPoints: [resolve(sourceRoot, 'pipeline/worker/index.ts')],
  outfile: 'assets/longpipe-worker.js',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  minify: true,
  logLevel: 'info',
  loader: { '.wgsl': 'text', '.glsl': 'text' },
  plugins: [tildeAlias],
});
