#!/usr/bin/env node
// Copies the third-party libraries from node_modules to extension/lib (versions
// are pinned in package.json / package-lock.json).
//   node scripts/vendor.mjs          update extension/lib
//   node scripts/vendor.mjs --check  fail if extension/lib differs from the packages

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildSync } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NM = path.join(ROOT, 'node_modules');
const LIB = path.join(ROOT, 'extension', 'lib');
const check = process.argv.includes('--check');
const out = check ? fs.mkdtempSync(path.join(os.tmpdir(), 'vendor-')) : LIB;

const copy = (from, to) => {
  fs.mkdirSync(path.dirname(path.join(out, to)), { recursive: true });
  fs.cpSync(path.join(NM, from), path.join(out, to), { recursive: true });
};

if (!check) for (const d of ['pdfjs', 'fonts']) fs.rmSync(path.join(LIB, d), { recursive: true, force: true });
copy('pdfjs-dist/build/pdf.min.mjs', 'pdfjs/pdf.min.mjs');
copy('pdfjs-dist/build/pdf.worker.min.mjs', 'pdfjs/pdf.worker.min.mjs');
copy('pdfjs-dist/LICENSE', 'pdfjs/LICENSE');
for (const d of ['cmaps', 'standard_fonts', 'iccs']) copy(`pdfjs-dist/${d}`, `pdfjs/${d}`);
// everything except the JavaScript sandbox for PDF scripts, which is never used
for (const f of fs.readdirSync(path.join(NM, 'pdfjs-dist/wasm'))) {
  if (!f.startsWith('quickjs')) copy(`pdfjs-dist/wasm/${f}`, `pdfjs/wasm/${f}`);
}
copy('pdf-lib/dist/pdf-lib.esm.min.js', 'pdf-lib.esm.min.js');
copy('pdf-lib/LICENSE.md', 'pdf-lib.LICENSE.md');
copy('qrcode-generator/dist/qrcode.mjs', 'qrcode.mjs');
copy('qrcode-generator/dist/qrcode_UTF8.mjs', 'qrcode-utf8.mjs');
for (const f of ['DejaVuSans.ttf', 'DejaVuSans-Bold.ttf']) copy(`dejavu-fonts-ttf/ttf/${f}`, `fonts/${f}`);
copy('dejavu-fonts-ttf/LICENSE', 'fonts/LICENSE-DejaVu.txt');
buildSync({
  stdin: { contents: "export { default } from '@pdf-lib/fontkit';", resolveDir: ROOT },
  bundle: true, format: 'esm', minify: true, legalComments: 'none',
  outfile: path.join(out, 'fontkit.esm.min.js'),
});

if (check) {
  const list = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile() && !f.endsWith('.DS_Store')).sort();
  const want = list(out);
  const have = list(LIB).filter((f) => f !== 'THIRD-PARTY-NOTICES.md');
  const bad = [...new Set([...want, ...have])].filter((f) => !want.includes(f) || !have.includes(f)
    || !fs.readFileSync(path.join(out, f)).equals(fs.readFileSync(path.join(LIB, f))));
  fs.rmSync(out, { recursive: true });
  if (bad.length) {
    console.error('extension/lib differs from the pinned packages (run: npm run vendor):\n  ' + bad.join('\n  '));
    process.exit(1);
  }
  console.log(`extension/lib matches the pinned packages (${want.length} files)`);
} else {
  console.log('extension/lib updated');
}
