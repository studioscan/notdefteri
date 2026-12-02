;;; ============================================================================
;;; HGM_Mahal_Excel.lsp
;;; Isminde "HGM ... mahal" gecen (dinamik veya normal) bloklardan, icinde tag="BLOK" olan
;;; attribute setlerini okuyup Excel'e (1. satirda tag isimleri, izleyen
;;; satirlarda her blok bir satir olacak sekilde) aktarir.
;;; Excel bulunamazsa cizim klasorune ';' ayiricili CSV yazar.
;;; Komut: HGMEXCEL
;;; ============================================================================

(vl-load-com)

;;; ----------------------------------------------------------------------------
;;; CSV kacis yardimcisi: cift tirnaklari ikiler ve degeri tirnak icine alir
;;; ----------------------------------------------------------------------------
(defun _hgm-csv-escape (str / res i ch)
  (setq res "" i 1)
  (while (<= i (strlen str))
    (setq ch (substr str i 1))
    (if (= ch "\"")
      (setq res (strcat res "\"\""))
      (setq res (strcat res ch))
    )
    (setq i (1+ i))
  )
  (strcat "\"" res "\"")
)

;;; ----------------------------------------------------------------------------
;;; COM nesnelerini guvenli sekilde serbest birakir
;;; ----------------------------------------------------------------------------
(defun _hgm-release (objs)
  (foreach obj objs
    (if (and obj
             (= (type obj) 'VLA-OBJECT)
             (not (vlax-object-released-p obj)))
      (vl-catch-all-apply 'vlax-release-object (list obj))
    )
  )
)

;;; ----------------------------------------------------------------------------
;;; Ana komut
;;; ----------------------------------------------------------------------------
(defun c:HGMEXCEL ( / *error* oldErr opt ss i blk blkName attList
                      rowPairs tag val tagHeaders rowsData
                      xlApp xlBooks xlBook xlSheets xlSheet xlCells
                      numRows numCols sa r c pair c1 c2 fullRange hdrEnd hdrRange
                      csvPath fp lineStr )

  ;; Hata yakalayici: Excel acik kalirsa gorunur yap ve nesneleri temizle
  (defun *error* (msg)
    (if (and xlApp
             (= (type xlApp) 'VLA-OBJECT)
             (not (vlax-object-released-p xlApp)))
      (progn
        (vl-catch-all-apply 'vlax-put-property (list xlApp 'ScreenUpdating :vlax-true))
        (vl-catch-all-apply 'vlax-put-property (list xlApp 'Visible :vlax-true))
      )
    )
    (_hgm-release (list hdrRange hdrEnd fullRange c2 c1 xlCells xlSheet
                        xlSheets xlBook xlBooks xlApp))
    (if (and msg (not (wcmatch (strcase msg) "*CANCEL*,*EXIT*,*QUIT*")))
      (princ (strcat "\nHata: " msg))
    )
    (setq *error* oldErr)
    (princ)
  )

  (setq oldErr *error*)

  ;; 1. Secim yontemi: Tek tek secim veya tum cizim
  (initget "Sec Tumu")
  (setq opt (getkword "\nBlok secim yontemi [Sec/Tumu] <Tumu>: "))
  (if (= opt "Sec")
    (setq ss (ssget '((0 . "INSERT"))))
    (setq ss (ssget "_X" '((0 . "INSERT"))))
  )

  (if (null ss)
    (princ "\nHic blok secilmedi veya cizimde INSERT bulunamadi.")
    (progn
      (setq tagHeaders nil
            rowsData   nil
            i          0
      )

      ;; 2. Bloklari tara, EffectiveName ve tag="BLOK" kontrolu yap
      (repeat (sslength ss)
        (setq blk (vlax-ename->vla-object (ssname ss i)))
        (setq blkName
          (if (vlax-property-available-p blk 'EffectiveName)
            (vla-get-EffectiveName blk)
            (vla-get-Name blk)
          )
        )

        ;; Dinamik bloklarda *U... yerine EffectiveName kontrol edilir.
        ;; Isminin herhangi bir yerinde "HGM" ve ardindan "MAHAL" gecmesi yeterli
        ;; (buyuk/kucuk harf duyarsiz): "HGM mahal", "HGM_MAHAL_2", "A-HGM Mahal-01" ...
        (if (and (wcmatch (strcase blkName) "*HGM*MAHAL*")
                 (= (vla-get-HasAttributes blk) :vlax-true))
          (progn
            (setq attList  (vlax-invoke blk 'GetAttributes)
                  rowPairs nil
            )
            (foreach att attList
              (setq tag (strcase (vl-string-trim " " (vla-get-TagString att)))
                    val (vla-get-TextString att)
              )
              (setq rowPairs (append rowPairs (list (cons tag val))))
            )

            ;; Sadece icinde BLOK tag'i bulunan attribute setlerini al
            (if (assoc "BLOK" rowPairs)
              (progn
                ;; Yeni gorulen tag'leri sirayi bozmadan baslik listesine ekle
                (foreach pair rowPairs
                  (if (not (member (car pair) tagHeaders))
                    (setq tagHeaders (append tagHeaders (list (car pair))))
                  )
                )
                (setq rowsData (append rowsData (list rowPairs)))
              )
            )
          )
        )
        (setq i (1+ i))
      )

      ;; 3. Sonuc kontrolu ve Excel'e aktarma
      (if (null rowsData)
        (alert "Kosullara uyan (HGM mahal ve tag=BLOK) blok bulunamadi.")
        (progn
          (princ (strcat "\nToplam " (itoa (length rowsData))
                         " adet 'HGM mahal' blogu okundu. Excel'e aktariliyor..."))

          (setq xlApp (vl-catch-all-apply 'vlax-get-or-create-object
                                          (list "Excel.Application")))
          (if (or (vl-catch-all-error-p xlApp) (null xlApp))
            ;; ---------------------------------------------------------------
            ;; Excel COM yoksa CSV yedek cikti (Turkce Excel icin ';' ayirici)
            ;; ---------------------------------------------------------------
            (progn
              (setq xlApp nil)
              (setq csvPath (strcat (getvar "DWGPREFIX") "HGM_Mahal_Listesi.csv"))
              (setq fp (open csvPath "w"))
              (if fp
                (progn
                  ;; Baslik satiri
                  (setq lineStr "")
                  (foreach tag tagHeaders
                    (setq lineStr (strcat lineStr (if (= lineStr "") "" ";")
                                          (_hgm-csv-escape tag)))
                  )
                  (write-line lineStr fp)
                  ;; Veri satirlari
                  (foreach rowPairs rowsData
                    (setq lineStr "")
                    (foreach tag tagHeaders
                      (setq pair (assoc tag rowPairs))
                      (setq val (if pair (cdr pair) ""))
                      (setq lineStr (strcat lineStr (if (= lineStr "") "" ";")
                                            (_hgm-csv-escape val)))
                    )
                    (write-line lineStr fp)
                  )
                  (close fp)
                  (alert (strcat "Excel bulunamadi. Liste CSV olarak kaydedildi:\n" csvPath))
                )
                (alert (strcat "CSV dosyasi olusturulamadi: " csvPath))
              )
            )
            ;; ---------------------------------------------------------------
            ;; Excel COM ile dogrudan aktarim (SafeArray ile tek seferde)
            ;; ---------------------------------------------------------------
            (progn
              (vlax-put-property xlApp 'Visible :vlax-false)
              (vlax-put-property xlApp 'ScreenUpdating :vlax-false)

              (setq xlBooks  (vlax-get-property xlApp 'Workbooks)
                    xlBook   (vlax-invoke-method xlBooks 'Add)          ; metot!
                    xlSheets (vlax-get-property xlBook 'Worksheets)
                    xlSheet  (vlax-get-property xlSheets 'Item 1)
                    xlCells  (vlax-get-property xlSheet 'Cells)
              )
              (vl-catch-all-apply 'vlax-put-property
                                  (list xlSheet 'Name "HGM Mahal Listesi"))

              (setq numRows (1+ (length rowsData))
                    numCols (length tagHeaders)
                    sa      (vlax-make-safearray vlax-vbVariant
                                                 (cons 1 numRows) (cons 1 numCols))
              )

              ;; 1. Satir: Tag isimleri
              (setq c 1)
              (foreach tag tagHeaders
                (vlax-safearray-put-element sa 1 c (vlax-make-variant tag vlax-vbString))
                (setq c (1+ c))
              )

              ;; Izleyen satirlar: Her blok bir satir
              (setq r 2)
              (foreach rowPairs rowsData
                (setq c 1)
                (foreach tag tagHeaders
                  (setq pair (assoc tag rowPairs))
                  (setq val (if pair (cdr pair) ""))
                  (vlax-safearray-put-element sa r c (vlax-make-variant val vlax-vbString))
                  (setq c (1+ c))
                )
                (setq r (1+ r))
              )

              ;; Tum tabloyu Metin (@) biciminde tek seferde yaz
              (setq c1        (vlax-variant-value (vlax-get-property xlCells 'Item 1 1))
                    c2        (vlax-variant-value (vlax-get-property xlCells 'Item numRows numCols))
                    fullRange (vlax-get-property xlSheet 'Range c1 c2)
              )
              (vlax-put-property fullRange 'NumberFormat "@")
              (vlax-put-property fullRange 'Value2 (vlax-make-variant sa))

              ;; Baslik satirini kalin yap ve sutun genisliklerini otomatik ayarla
              (setq hdrEnd   (vlax-variant-value (vlax-get-property xlCells 'Item 1 numCols))
                    hdrRange (vlax-get-property xlSheet 'Range c1 hdrEnd)
              )
              (vlax-put-property (vlax-get-property hdrRange 'Font) 'Bold :vlax-true)
              (vlax-invoke-method (vlax-get-property fullRange 'Columns) 'AutoFit) ; metot!

              (vlax-put-property xlApp 'ScreenUpdating :vlax-true)
              (vlax-put-property xlApp 'Visible :vlax-true)

              ;; COM nesnelerini serbest birak (Excel acik kalir)
              (_hgm-release (list hdrRange hdrEnd fullRange c2 c1 xlCells xlSheet
                                  xlSheets xlBook xlBooks xlApp))
              (princ (strcat "\nTamamlandi: " (itoa (length rowsData))
                             " satir Excel'e aktarildi."))
            )
          )
        )
      )
    )
  )

  (setq *error* oldErr)
  (princ)
)

(princ "\nHGM_Mahal_Excel.lsp yuklendi. Calistirmak icin komut satirina HGMEXCEL yazin.")
(princ)
