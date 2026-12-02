// Tek bir DWG'yi gomulu LibreDWG (vendor) ile DXF'e cevirir; LibreDWG uyarilarini kaydeder.
// Kullanim: node dwg_one.mjs <girdi.dwg> <cikti.dxf> <log.txt>
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath, pathToFileURL } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const vend = path.join(here, '../vendor/libredwg-web');
const [inp, out, logf] = process.argv.slice(2);
const { default: createModule } = await import(pathToFileURL(path.join(vend, 'libredwg-web.js')).href);
const wasmBinary = zlib.gunzipSync(fs.readFileSync(path.join(vend, 'libredwg-web.wasm.gz')));
const logs = [];
const M = await createModule({ wasmBinary, print: (t) => logs.push('OUT ' + t), printErr: (t) => logs.push('ERR ' + t) });
M.FS.writeFile('in.dwg', fs.readFileSync(inp));
const code = M.dwg_write_dxf('in.dwg', 'out.dxf');
const ok = M.FS.analyzePath('out.dxf').exists;
if (ok) fs.writeFileSync(out, M.FS.readFile('out.dxf'));
fs.writeFileSync(logf, logs.join('\n'));
console.log('kod', code, 'cikti', ok, 'log satiri', logs.length);
