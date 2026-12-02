// LibreDWG (WebAssembly) ile DWG -> DXF donusum testi
// Kullanim: node dwg_convert_test.mjs <libredwg-web paket klasoru> <veri klasoru> <cikti klasoru>
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

const [pkgDir, dataDir, outDir] = process.argv.slice(2);
const { default: createModule } = await import(pathToFileURL(path.join(pkgDir, 'wasm/libredwg-web.js')).href);
const wasmBinary = fs.readFileSync(path.join(pkgDir, 'wasm/libredwg-web.wasm'));
const M = await createModule({ wasmBinary });

for (const f of ['example_2000', 'example_2004', 'example_2007', 'example_2010', 'example_2013', 'example_2018']) {
  const src = path.join(dataDir, f + '.dwg');
  if (!fs.existsSync(src)) continue;
  const t0 = Date.now();
  M.FS.writeFile('in.dwg', fs.readFileSync(src));
  const err = M.dwg_write_dxf('in.dwg', 'out.dxf');
  let size = 0;
  if (M.FS.analyzePath('out.dxf').exists) {
    const b = M.FS.readFile('out.dxf');
    size = b.length;
    fs.writeFileSync(path.join(outDir, 'ldwg_' + f + '.dxf'), b);
    M.FS.unlink('out.dxf');
  }
  console.log(f, 'hata kodu', err, 'boyut', size, (Date.now() - t0) + 'ms');
}
