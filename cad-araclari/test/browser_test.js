// Playwright ile uctan uca test: node browser_test.js <veri_klasoru> <cikti_klasoru>
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

(async () => {
  const data = process.argv[2], out = process.argv[3];
  const html = path.resolve(__dirname, '../dist/CAD_Araclari.html');
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
  // internetsiz: file:// disindaki tum istekleri engelle
  const blocked = [];
  await ctx.route('**/*', (r) => { const u = r.request().url(); if (u.startsWith('file:')) return r.continue(); blocked.push(u); return r.abort(); });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto('file://' + html);

  // HGM
  await page.setInputFiles('#hgmInput', [path.join(data, 'plan_A.dxf'), path.join(data, 'plan_B.dxf')]);
  await page.waitForSelector('#hgmTableWrap:not([hidden])');
  console.log('HGM status:', await page.textContent('#hgmStatus'));
  await page.screenshot({ path: path.join(out, 'ss_hgm.png'), fullPage: true });
  let [dl] = await Promise.all([page.waitForEvent('download'), page.click('#hgmXlsx')]);
  await dl.saveAs(path.join(out, 'ui_hgm.xlsx'));
  console.log('indirilen:', dl.suggestedFilename());

  // Birlestirme
  await page.click('nav button[data-tab=merge]');
  await page.setInputFiles('#mergeInput', [path.join(data, 'plan_B.dxf'), path.join(data, 'plan_A.dxf'), path.join(data, 'example_2018.dxf')]);
  // siralama: A, B, example (A->Z sonrasi) ; example'i en basa al
  await page.click('[data-up="2"]');
  await page.click('[data-up="1"]');
  console.log('sira:', (await page.$$eval('#mergeFiles .nm', (els) => els.map((e) => e.textContent))).join(' | '));
  [dl] = await Promise.all([page.waitForEvent('download'), page.click('#mergeRun')]);
  await dl.saveAs(path.join(out, 'ui_merge.dxf'));
  console.log('merge status:', await page.textContent('#mergeStatus'));
  console.log('uyarilar:', await page.$$eval('#mergeWarns li', (els) => els.map((e) => e.textContent)));
  await page.screenshot({ path: path.join(out, 'ss_merge.png'), fullPage: true });

  // DWG sekmesi + LISP indirme
  await page.click('nav button[data-tab=dwg]');
  await page.fill('#odaIn', 'D:\\Proje\\DWG');
  console.log('ODA komutu:', await page.textContent('#odaCmd'));
  [dl] = await Promise.all([page.waitForEvent('download'), page.click('#tab-dwg [data-lisp="DwgTo2018Dxf.lsp"]')]);
  await dl.saveAs(path.join(out, 'ui_DwgTo2018Dxf.lsp'));
  await page.screenshot({ path: path.join(out, 'ss_dwg.png'), fullPage: true });
  await page.click('nav button[data-tab=lisp]');
  await page.screenshot({ path: path.join(out, 'ss_lisp.png'), fullPage: true });

  // koyu tema + mobil genislik
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.click('nav button[data-tab=merge]');
  await page.setViewportSize({ width: 390, height: 900 });
  await page.screenshot({ path: path.join(out, 'ss_merge_dark_mobile.png'), fullPage: true });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  console.log('yatay tasma (px):', overflow);

  console.log('engellenen istekler:', blocked.length, blocked.slice(0, 3));
  console.log('hatalar:', errors);
  await browser.close();
})();
