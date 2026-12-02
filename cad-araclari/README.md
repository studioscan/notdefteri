# CAD Araçları (internetsiz HTML)

`dist/CAD_Araclari.html` tek dosyadır. Çift tıklayıp tarayıcıda açmanız yeterli. Kurulum ve internet gerekmez, dosyalar bilgisayardan dışarı gönderilmez.

| Sekme | Karşılığı | Ne yapar |
|---|---|---|
| HGM Mahal → Excel | `HGM_Mahal_Excel.lsp` | DXF'teki `*HGM*MAHAL*` bloklarından `BLOK` tag'i olanları `.xlsx` / `.csv` olarak verir. Dinamik blok adını çözer, tüm hücreleri metin biçiminde yazar. |
| DXF Birleştir | `Blok_Birlestir.lsp` | DXF'leri sırayla soldan sağa yerleştirir. Mesafeyi kapalı/donuk katmanlar hariç hesaplar ve blokları `P1_`, `P2_`… önekiyle ayırır. |
| DWG → DXF | `DwgTo2018Dxf.lsp` | Tarayıcı DWG okuyamaz. Düzeltilmiş LISP'i ve ODA File Converter için `.bat` üretecini sunar. |
| LISP Dosyaları | — | Güncel üç LISP'i indirir. |

## Sınırlar

- Yalnızca ASCII DXF, sürüm 2000 (AC1015) ve üzeri.
- Birleştirmede kağıt uzayı düzenleri yalnızca ilk dosyadan alınır.
- 2013+ DXF'lerde 3B katı ve bölgeler (ACIS) sonraki dosyalardan aktarılamaz, bunun için uyarı verilir.
- Çok oklu yazı gibi karmaşık nesneler `P#_DIGER` bloğu içinde doğru konuma konur.

## Geliştirme

```
node build.js                          # src/ + lisp/ -> dist/CAD_Araclari.html
python3 test/make_samples.py <klasor>  # ezdxf ile örnek DXF üret
node test/run_core.js <veri> <cikti>   # HGM + birleştirme
python3 test/validate.py <veri>        # ezdxf denetimi ve konum kontrolü
node test/browser_test.js <veri> <cikti>  # Playwright, ağ kapalı uçtan uca
```
