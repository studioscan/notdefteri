# LibreDWG (WebAssembly)

- Paket: `@mlightcad/libredwg-web` 0.9.7 (npm), https://github.com/mlightcad/libredwg-web
- Kaynak kütüphane: GNU LibreDWG, https://www.gnu.org/software/libredwg/
- Lisans: GPL-3.0-or-later (https://www.gnu.org/licenses/gpl-3.0.html)
- `libredwg-web.js`: Emscripten yapıştırıcı kodu, değiştirilmeden alındı. Build sırasında `export default` satırı global atamaya çevrilir.
- `libredwg-web.wasm.gz`: paketteki `wasm/libredwg-web.wasm` dosyasının gzip ile sıkıştırılmış hali (sha256 öneki 3444c72e3ac15153).

Uygulama, DWG dosyasını `dwg_write_dxf` ile tarayıcı içinde DXF'e çevirir. Çıktı, DWG'nin kendi sürümünde yazılır.
