// Tek dosyalik, internetsiz HTML uretir: node build.js
const fs = require('fs');
const path = require('path');
const root = __dirname;
const core = fs.readFileSync(path.join(root, 'src/cad-core.js'), 'utf8');
const lisp = {};
for (const f of ['HGM_Mahal_Excel.lsp', 'Blok_Birlestir.lsp', 'DwgTo2018Dxf.lsp']) {
  lisp[f] = fs.readFileSync(path.join(root, 'lisp', f), 'utf8');
}
let html = fs.readFileSync(path.join(root, 'src/app.html'), 'utf8');
const safe = (s) => s.replace(/<\/(script)/gi, '<\\/$1');
html = html.replace('/*__CORE__*/', () => safe(core));
html = html.replace('/*__LISP__*/', () => safe(JSON.stringify(lisp)));
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const out = path.join(root, 'dist/CAD_Araclari.html');
fs.writeFileSync(out, html);
console.log('yazildi:', out, (html.length / 1024).toFixed(0) + ' KB');
