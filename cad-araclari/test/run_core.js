// Node test surucusu: node run_core.js <veri_klasoru> <cikti_klasoru>
const fs = require('fs');
const path = require('path');
const C = require('../src/cad-core.js');

const dataDir = process.argv[2];
const outDir = process.argv[3] || dataDir;
const load = (f) => {
  const bytes = new Uint8Array(fs.readFileSync(path.join(dataDir, f)));
  const dec = C.decodeDxfBytes(bytes);
  return { name: f, doc: C.parseDxf(dec.text) };
};

// --- HGM
for (const f of ['plan_A.dxf', 'plan_B.dxf']) {
  const r = C.extractHgm(load(f).doc, { pattern: '*HGM*MAHAL*', requiredTag: 'BLOK' }, f);
  console.log('HGM', f, 'scanned', r.scanned, 'matched', r.matched, 'rows', r.rows.length);
  for (const row of r.rows) console.log('   ', row.name, JSON.stringify(row.pairs));
}
const rows = [];
for (const f of ['plan_A.dxf', 'plan_B.dxf']) rows.push(...C.extractHgm(load(f).doc, {}, f).rows);
const tbl = C.hgmTable(rows, true);
fs.writeFileSync(path.join(outDir, 'hgm.xlsx'), C.buildXlsx(tbl.head, tbl.data, 'HGM Mahal Listesi'));
fs.writeFileSync(path.join(outDir, 'hgm.csv'), C.buildCsv(tbl.head, tbl.data));
console.log('XLSX head', tbl.head.join('|'));

// --- Birlestirme senaryolari
const scenarios = {
  merge_AB: ['plan_A.dxf', 'plan_B.dxf'],
  merge_ABX: ['plan_A.dxf', 'plan_B.dxf', 'example_2018.dxf'],
  merge_XX: ['example_2018.dxf', 'example_2018.dxf'],
  merge_2000: ['example_2000.dxf', 'example_2000.dxf']
};
for (const [name, list] of Object.entries(scenarios)) {
  const t0 = Date.now();
  const res = C.mergeDocs(list.map(load), { gap: 5000, prefixBlocks: true });
  const text = C.writeDxf(res.doc);
  fs.writeFileSync(path.join(outDir, name + '.dxf'), text);
  console.log('MERGE', name, (Date.now() - t0) + 'ms');
  for (const f of res.report.files) console.log('   ', f.name, 'dx=' + f.dx.toFixed(2), 'ent=' + f.entities, 'wrap=' + f.wrapped, 'acis=' + f.droppedAcis, f.box ? [f.box.minx, f.box.maxx].map((v) => v.toFixed(1)).join('..') : '');
  for (const w of res.report.warnings) console.log('    !', w);
}
