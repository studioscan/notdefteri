// DWG destegi uctan uca testi (ag kapali): node browser_dwg_test.js <veri> <cikti>
const { chromium } = require('playwright');
const path = require('path');

(async () => {
  const data = process.argv[2], out = process.argv[3];
  const html = path.resolve(__dirname, '../dist/CAD_Araclari.html');
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
  const blocked = [];
  await ctx.route('**/*', (r) => { const u = r.request().url(); if (u.startsWith('file:') || u.startsWith('blob:') || u.startsWith('data:')) return r.continue(); blocked.push(u); return r.abort(); });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  let t0 = Date.now();
  await page.goto('file://' + html);
  console.log('sayfa yuklendi', Date.now() - t0, 'ms');

  // DWG sekmesi
  await page.click('nav button[data-tab=dwg]');
  t0 = Date.now();
  await page.setInputFiles('#dwgInput', ['example_2018.dwg', 'example_2000.dwg', 'example_2013.dwg'].map((f) => path.join(data, f)));
  await page.waitForFunction(() => /DWG çevrildi|çevrilemedi|Hata/.test(document.getElementById('dwgStatus').textContent), null, { timeout: 120000 });
  console.log('DWG status:', await page.textContent('#dwgStatus'), (Date.now() - t0) + 'ms');
  console.log('liste:', await page.$$eval('#dwgFiles li', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' '))));
  let [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-dl="0"]')]);
  await dl.saveAs(path.join(out, 'ui_dwg_' + dl.suggestedFilename()));
  console.log('tekli indirme:', dl.suggestedFilename());
  [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dwgZip')]);
  await dl.saveAs(path.join(out, 'ui_dwg.zip'));
  console.log('zip:', dl.suggestedFilename());
  await page.screenshot({ path: path.join(out, 'ss_dwg2.png'), fullPage: true });

  // HGM: DWG dogrudan
  await page.click('nav button[data-tab=hgm]');
  await page.fill('#hgmPattern', '*');
  await page.fill('#hgmTag', '*');
  await page.setInputFiles('#hgmInput', [path.join(data, 'example_2018.dwg')]);
  await page.waitForFunction(() => /satır|bulunamadı|okunamadı/.test(document.getElementById('hgmStatus').textContent), null, { timeout: 60000 });
  console.log('HGM (DWG):', await page.textContent('#hgmStatus'));

  // Birlestirme: DWG + DXF karisik
  await page.click('nav button[data-tab=merge]');
  await page.setInputFiles('#mergeInput', [path.join(data, 'example_2018.dwg'), path.join(data, 'plan_A.dxf')]);
  [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.click('#mergeRun')]);
  await dl.saveAs(path.join(out, 'ui_merge_dwg.dxf'));
  console.log('merge status:', await page.textContent('#mergeStatus'));

  console.log('engellenen istekler:', blocked.length, blocked.slice(0, 3));
  console.log('hatalar:', errors);
  await browser.close();
})();
