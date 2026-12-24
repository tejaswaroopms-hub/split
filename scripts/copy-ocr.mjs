import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// The receipt reader is large, so it comes from its packages at build time instead of living in the repository.
const need = createRequire(import.meta.url);
const core = dirname(need.resolve('tesseract.js-core/package.json', { paths: [dirname(need.resolve('tesseract.js/package.json'))] }));
const js = dirname(need.resolve('tesseract.js/package.json'));
const eng = dirname(need.resolve('@tesseract.js-data/eng/package.json'));
const out = 'public/ocr';
mkdirSync(out, { recursive: true });
const files = [
  [join(js, 'dist/worker.min.js'), 'worker.min.js'],
  ...['lstm', 'simd-lstm', 'relaxedsimd-lstm'].map(k => [join(core, `tesseract-core-${k}.wasm.js`), `tesseract-core-${k}.wasm.js`]),
  [join(eng, '4.0.0_best_int/eng.traineddata.gz'), 'eng.traineddata.gz'],
];
for (const [from, name] of files) {
  const to = join(out, name);
  if (!existsSync(to) || statSync(to).size !== statSync(from).size) copyFileSync(from, to);
}
console.log('receipt reader ready');
