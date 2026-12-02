// Tek dosyalik, internetsiz HTML uretir: node build.js
const fs = require('fs');
const path = require('path');
const root = __dirname;
const core = fs.readFileSync(path.join(root, 'src/cad-core.js'), 'utf8');
const lisp = {};
for (const f of ['HGM_Mahal_Excel.lsp', 'Blok_Birlestir.lsp', 'DwgTo2018Dxf.lsp']) {
  lisp[f] = fs.readFileSync(path.join(root, 'lisp', f), 'utf8');
}
// LibreDWG (GPL-3.0): Emscripten ES modul yapistirici kodu + gzip'li wasm (base64)
let glue = fs.readFileSync(path.join(root, 'vendor/libredwg-web/libredwg-web.js'), 'utf8');
const exp = 'export default createModule;';
if (!glue.includes(exp)) throw new Error('libredwg-web.js beklenen export satirini icermiyor');
glue = glue.replace(exp, 'window.LibreDwgCreate = createModule;');
const wasmB64 = fs.readFileSync(path.join(root, 'vendor/libredwg-web/libredwg-web.wasm.gz')).toString('base64');

let html = fs.readFileSync(path.join(root, 'src/app.html'), 'utf8');
const safe = (s) => s.replace(/<\/(script)/gi, '<\\/$1');
const put = (marker, value) => {
  if (!html.includes(marker)) throw new Error('isaret bulunamadi: ' + marker);
  html = html.replace(marker, () => value);
};
put('/*__LDWG_WASM__*/', wasmB64);
put('/*__LDWG_GLUE__*/', safe(glue));
put('/*__CORE__*/', safe(core));
put('/*__LISP__*/', safe(JSON.stringify(lisp)));
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const out = path.join(root, 'dist/CAD_Araclari.html');
fs.writeFileSync(out, html);
console.log('yazildi:', out, (html.length / 1048576).toFixed(2) + ' MB');
