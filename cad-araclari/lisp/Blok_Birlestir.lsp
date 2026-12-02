;;; ============================================================================
;;; Blok_Birlestir.lsp
;;; Kullanicinin coklu secim ve siralama penceresiyle sectigi DXF dosyalarini
;;; belirlenen siraya gore soldan saga (varsayilan 5000 birim aralikla)
;;; tek cizimde birlestirir ve dosyalarin bulundugu klasore 2018 DXF olarak kaydeder.
;;;
;;; Mimari (v2 - script'siz):
;;; - Siralama destekli ozel Windows secim penceresi (Yukari/Asagi/A-Z).
;;; - Komut, calistirildigi (bos) cizimi HEDEF olarak kullanir.
;;; - Her DXF, vla-Open ile acilir; LISP hedef cizimde calismaya devam eder,
;;;   nesneler hedefe kopyalanir, kaynak DXF hemen kapatilir.
;;;   (Script + ._OPEN zinciri yoktur; MDI belge gecisinde akis kopmaz.)
;;; - Dondurulmus/kapali katmanlardaki nesneleri sinir hesabindan dislar;
;;;   gorunur planlar arasinda tam istenen mesafeyi birakir.
;;; - Her plandan gelen bloklari P1_, P2_... onekiyle yeniden adlandirir;
;;;   ayni isimli bloklarin cakismasini onler.
;;; - Bir DXF acilamaz/kopyalanamazsa atlanir, digerleriyle devam edilir.
;;;
;;; Kullanim: Yeni bos bir cizim acin (QNEW), BIRLESTIR yazin.
;;; Komut: BIRLESTIR
;;; ============================================================================

(vl-load-com)

;;; ----------------------------------------------------------------------------
;;; Tek bir DXF'i acar, gorunur sinirini olcer, hedef ModelSpace'e kopyalar,
;;; kaydirir, yeni gelen bloklari onekler ve kaynagi kapatir.
;;; Donus: (basarili-mi . yeniSagKenar)
;;; ----------------------------------------------------------------------------
(defun _blk-merge-one (acad tgtDoc tgtMs dxf pPrefix gap curRight
                       / docs srcDoc srcMs prevBlocks visLayers allObjs
                         visMinX visMaxX allMinX allMaxX p1 p2 x1 x2 res
                         dx sa cp copied bName newName suffix ok newRight)
  (setq ok nil newRight curRight)
  (setq docs (vla-get-Documents acad))

  ;; Salt okunur ac; olmazsa normal ac
  (setq srcDoc (vl-catch-all-apply 'vla-Open (list docs dxf :vlax-true)))
  (if (vl-catch-all-error-p srcDoc)
    (setq srcDoc (vl-catch-all-apply 'vla-Open (list docs dxf :vlax-false)))
  )

  (if (vl-catch-all-error-p srcDoc)
    (princ (strcat "\n  ! Acilamadi, atlandi: " dxf
                   "\n    (" (vl-catch-all-error-message srcDoc) ")"))
    (progn
      (setq srcMs (vla-get-ModelSpace srcDoc))

      ;; Hedefte kopyalamadan onceki blok isimleri
      (setq prevBlocks nil)
      (vlax-for b (vla-get-Blocks tgtDoc)
        (setq prevBlocks (cons (strcase (vla-get-Name b)) prevBlocks))
      )

      ;; Acik ve dondurulmamis katmanlar
      (setq visLayers nil)
      (vlax-for lyr (vla-get-Layers srcDoc)
        (if (and (= (vla-get-LayerOn lyr) :vlax-true)
                 (= (vla-get-Freeze lyr) :vlax-false))
          (setq visLayers (cons (strcase (vla-get-Name lyr)) visLayers))
        )
      )

      ;; Nesneleri topla, sinirlari olc
      (setq allObjs nil visMinX nil visMaxX nil allMinX nil allMaxX nil)
      (vlax-for ent srcMs
        (setq allObjs (cons ent allObjs))
        (setq res (vl-catch-all-apply 'vla-GetBoundingBox (list ent 'p1 'p2)))
        (if (not (vl-catch-all-error-p res))
          (progn
            (setq x1 (car (vlax-safearray->list p1))
                  x2 (car (vlax-safearray->list p2)))
            (if (or (null allMinX) (< x1 allMinX)) (setq allMinX x1))
            (if (or (null allMaxX) (> x2 allMaxX)) (setq allMaxX x2))
            (if (member (strcase (vla-get-Layer ent)) visLayers)
              (progn
                (if (or (null visMinX) (< x1 visMinX)) (setq visMinX x1))
                (if (or (null visMaxX) (> x2 visMaxX)) (setq visMaxX x2))
              )
            )
          )
        )
      )
      (if (null visMinX) (setq visMinX allMinX visMaxX allMaxX))

      (if (not (and allObjs visMinX visMaxX))
        (princ (strcat "\n  ! Bos veya olculemeyen cizim, atlandi: " dxf))
        (progn
          (setq allObjs (reverse allObjs))

          ;; Kaydirma miktari
          (if (null curRight)
            (setq dx 0.0
                  newRight visMaxX)
            (setq dx       (- (+ curRight gap) visMinX)
                  newRight (+ visMaxX dx))
          )

          ;; Toplu kopyalama
          (setq sa (vlax-make-safearray vlax-vbObject (cons 0 (1- (length allObjs)))))
          (vlax-safearray-fill sa allObjs)
          (setq cp (vl-catch-all-apply 'vla-CopyObjects (list srcDoc sa tgtMs)))
          (setq copied nil)
          (if (not (vl-catch-all-error-p cp))
            (setq copied (vlax-safearray->list (vlax-variant-value cp)))
            ;; Toplu kopyalama basarisizsa tek tek dene
            (foreach o allObjs
              (setq sa (vlax-make-safearray vlax-vbObject '(0 . 0)))
              (vlax-safearray-put-element sa 0 o)
              (setq cp (vl-catch-all-apply 'vla-CopyObjects (list srcDoc sa tgtMs)))
              (if (not (vl-catch-all-error-p cp))
                (setq copied (append copied
                                     (vlax-safearray->list (vlax-variant-value cp))))
              )
            )
          )

          ;; Kopyalari saga kaydir
          (if (/= dx 0.0)
            (foreach o copied
              (vl-catch-all-apply 'vla-Move
                (list o (vlax-3d-point 0.0 0.0 0.0) (vlax-3d-point dx 0.0 0.0)))
            )
          )

          ;; Yeni gelen bloklari P#_ onekiyle yeniden adlandir
          (vlax-for b (vla-get-Blocks tgtDoc)
            (setq bName (vla-get-Name b))
            (if (and (/= (substr bName 1 1) "*")
                     (= (vla-get-IsLayout b) :vlax-false)
                     (= (vla-get-IsXRef b) :vlax-false)
                     (not (member (strcase bName) prevBlocks)))
              (progn
                (setq newName (strcat pPrefix bName) suffix 1)
                (while (member (strcase newName) prevBlocks)
                  (setq newName (strcat pPrefix (itoa suffix) "_" bName)
                        suffix  (1+ suffix))
                )
                (if (not (vl-catch-all-error-p
                           (vl-catch-all-apply 'vla-put-Name (list b newName))))
                  (setq prevBlocks (cons (strcase newName) prevBlocks))
                )
              )
            )
          )

          (setq ok (> (length copied) 0))
          (princ (strcat "\n  + " (vl-filename-base dxf) ".dxf: "
                         (itoa (length copied)) "/" (itoa (length allObjs))
                         " nesne kopyalandi."))
        )
      )

      ;; Kaynak DXF'i kaydetmeden kapat
      (vl-catch-all-apply 'vla-Close (list srcDoc :vlax-false))
    )
  )
  (cons ok newRight)
)

;;; ----------------------------------------------------------------------------
;;; Ana komut
;;; ----------------------------------------------------------------------------
(defun c:BIRLESTIR ( / *error* oldErr oldCmd oldProxy
                        tmpTxt tmpPs fp cmd sh line lines ans
                        gap outName dxfList outDir outDxf dxfVer
                        pIdx acad tgtDoc tgtMs openList curRight res nOk sv )

  (setq oldErr   *error*
        oldCmd   (getvar "CMDECHO")
        oldProxy (getvar "PROXYNOTICE")
  )

  (defun *error* (msg)
    (setvar "CMDECHO" oldCmd)
    (setvar "PROXYNOTICE" oldProxy)
    (if (and msg (not (wcmatch (strcase msg) "*CANCEL*,*EXIT*,*QUIT*")))
      (princ (strcat "\nHata: " msg))
    )
    (setq *error* oldErr)
    (princ)
  )

  ;; 0. On kontroller: MDI modu ve hedef cizim
  (setq acad   (vlax-get-acad-object)
        tgtDoc (vla-get-ActiveDocument acad)
        tgtMs  (vla-get-ModelSpace tgtDoc)
  )
  (if (= (getvar "SDI") 1)
    (progn
      (alert "Bu komut coklu belge modunda calisir.\nSDI degiskenini 0 yapip tekrar deneyin.")
      (exit)
    )
  )
  (if (> (vla-get-Count tgtMs) 0)
    (progn
      (initget "Evet Hayir")
      (setq ans (getkword
        "\nMevcut cizim bos degil; planlar BU cizime eklenecek ve cizim DXF olarak farkli kaydedilecek. Devam? [Evet/Hayir] <Hayir>: "))
      (if (/= ans "Evet")
        (progn
          (princ "\nIptal edildi. Yeni bos bir cizim acip (QNEW) BIRLESTIR'i orada calistirin.")
          (exit)
        )
      )
    )
  )

  ;; 1. Siralama destekli Windows coklu DXF secim penceresi
  (setq tmpTxt (vl-filename-mktemp "dxflist" nil ".txt"))
  (setq tmpPs  (vl-filename-mktemp "dxfpick" nil ".ps1"))

  (setq fp (open tmpPs "w"))
  (write-line "Add-Type -AssemblyName System.Windows.Forms" fp)
  (write-line "Add-Type -AssemblyName System.Drawing" fp)
  (write-line "[System.Windows.Forms.Application]::EnableVisualStyles()" fp)
  (write-line "$form = New-Object System.Windows.Forms.Form" fp)
  (write-line "$form.Text = 'DXF Plan Birlestirici - Sira ve Ayarlar'" fp)
  (write-line "$form.Size = New-Object System.Drawing.Size(640, 480)" fp)
  (write-line "$form.StartPosition = 'CenterScreen'" fp)
  (write-line "$form.TopMost = $true" fp)
  (write-line "$form.FormBorderStyle = 'FixedDialog'" fp)
  (write-line "$form.MaximizeBox = $false" fp)

  (write-line "$lblInfo = New-Object System.Windows.Forms.Label" fp)
  (write-line "$lblInfo.Text = 'Soldan saga birlestirilecek DXF dosyalari (sirayi Yukari/Asagi ile duzenleyin):'" fp)
  (write-line "$lblInfo.Location = New-Object System.Drawing.Point(14, 12)" fp)
  (write-line "$lblInfo.Size = New-Object System.Drawing.Size(590, 20)" fp)
  (write-line "$form.Controls.Add($lblInfo)" fp)

  (write-line "$lst = New-Object System.Windows.Forms.ListBox" fp)
  (write-line "$lst.Location = New-Object System.Drawing.Point(14, 36)" fp)
  (write-line "$lst.Size = New-Object System.Drawing.Size(470, 265)" fp)
  (write-line "$lst.HorizontalScrollbar = $true" fp)
  (write-line "$form.Controls.Add($lst)" fp)

  (write-line "$script:paths = New-Object System.Collections.Generic.List[string]" fp)
  (write-line "function Refresh-List($selIdx) {" fp)
  (write-line "  $lst.Items.Clear()" fp)
  (write-line "  for ($i=0; $i -lt $script:paths.Count; $i++) {" fp)
  (write-line "    $name = [System.IO.Path]::GetFileName($script:paths[$i])" fp)
  (write-line "    $lst.Items.Add(($i+1).ToString() + '. ' + $name + '   (' + $script:paths[$i] + ')') | Out-Null" fp)
  (write-line "  }" fp)
  (write-line "  if ($selIdx -ge 0 -and $selIdx -lt $lst.Items.Count) { $lst.SelectedIndex = $selIdx }" fp)
  (write-line "}" fp)

  (write-line "$btnAdd = New-Object System.Windows.Forms.Button" fp)
  (write-line "$btnAdd.Text = 'DXF Ekle (Coklu)...'" fp)
  (write-line "$btnAdd.Location = New-Object System.Drawing.Point(496, 36)" fp)
  (write-line "$btnAdd.Size = New-Object System.Drawing.Size(118, 34)" fp)
  (write-line "$btnAdd.Add_Click({" fp)
  (write-line "  $dlg = New-Object System.Windows.Forms.OpenFileDialog" fp)
  (write-line "  $dlg.Title = 'DXF Dosyalarini Secin'" fp)
  (write-line "  $dlg.Filter = 'DXF Dosyalari (*.dxf)|*.dxf'" fp)
  (write-line "  $dlg.Multiselect = $true" fp)
  (write-line "  if ($dlg.ShowDialog($form) -eq 'OK') {" fp)
  (write-line "    $sorted = $dlg.FileNames | Sort-Object" fp)
  (write-line "    foreach ($f in $sorted) {" fp)
  (write-line "      if (-not $script:paths.Contains($f)) { $script:paths.Add($f) }" fp)
  (write-line "    }" fp)
  (write-line "    Refresh-List ($script:paths.Count - 1)" fp)
  (write-line "  }" fp)
  (write-line "})" fp)
  (write-line "$form.Controls.Add($btnAdd)" fp)

  (write-line "$btnUp = New-Object System.Windows.Forms.Button" fp)
  (write-line "$btnUp.Text = 'Yukari'" fp)
  (write-line "$btnUp.Location = New-Object System.Drawing.Point(496, 82)" fp)
  (write-line "$btnUp.Size = New-Object System.Drawing.Size(118, 30)" fp)
  (write-line "$btnUp.Add_Click({" fp)
  (write-line "  $idx = $lst.SelectedIndex" fp)
  (write-line "  if ($idx -gt 0) {" fp)
  (write-line "    $tmp = $script:paths[$idx]; $script:paths[$idx] = $script:paths[$idx-1]; $script:paths[$idx-1] = $tmp" fp)
  (write-line "    Refresh-List ($idx - 1)" fp)
  (write-line "  }" fp)
  (write-line "})" fp)
  (write-line "$form.Controls.Add($btnUp)" fp)

  (write-line "$btnDn = New-Object System.Windows.Forms.Button" fp)
  (write-line "$btnDn.Text = 'Asagi'" fp)
  (write-line "$btnDn.Location = New-Object System.Drawing.Point(496, 118)" fp)
  (write-line "$btnDn.Size = New-Object System.Drawing.Size(118, 30)" fp)
  (write-line "$btnDn.Add_Click({" fp)
  (write-line "  $idx = $lst.SelectedIndex" fp)
  (write-line "  if ($idx -ge 0 -and $idx -lt ($script:paths.Count - 1)) {" fp)
  (write-line "    $tmp = $script:paths[$idx]; $script:paths[$idx] = $script:paths[$idx+1]; $script:paths[$idx+1] = $tmp" fp)
  (write-line "    Refresh-List ($idx + 1)" fp)
  (write-line "  }" fp)
  (write-line "})" fp)
  (write-line "$form.Controls.Add($btnDn)" fp)

  (write-line "$btnSort = New-Object System.Windows.Forms.Button" fp)
  (write-line "$btnSort.Text = 'A -> Z Sirala'" fp)
  (write-line "$btnSort.Location = New-Object System.Drawing.Point(496, 154)" fp)
  (write-line "$btnSort.Size = New-Object System.Drawing.Size(118, 30)" fp)
  (write-line "$btnSort.Add_Click({" fp)
  (write-line "  $s = $script:paths | Sort-Object { [System.IO.Path]::GetFileName($_) }" fp)
  (write-line "  $script:paths.Clear(); foreach ($x in $s) { $script:paths.Add($x) }" fp)
  (write-line "  Refresh-List 0" fp)
  (write-line "})" fp)
  (write-line "$form.Controls.Add($btnSort)" fp)

  (write-line "$btnDel = New-Object System.Windows.Forms.Button" fp)
  (write-line "$btnDel.Text = 'Secileni Kaldir'" fp)
  (write-line "$btnDel.Location = New-Object System.Drawing.Point(496, 190)" fp)
  (write-line "$btnDel.Size = New-Object System.Drawing.Size(118, 30)" fp)
  (write-line "$btnDel.Add_Click({" fp)
  (write-line "  $idx = $lst.SelectedIndex" fp)
  (write-line "  if ($idx -ge 0) { $script:paths.RemoveAt($idx); Refresh-List ([Math]::Min($idx, $script:paths.Count-1)) }" fp)
  (write-line "})" fp)
  (write-line "$form.Controls.Add($btnDel)" fp)

  (write-line "$lblGap = New-Object System.Windows.Forms.Label" fp)
  (write-line "$lblGap.Text = 'Planlar arasi mesafe:'" fp)
  (write-line "$lblGap.Location = New-Object System.Drawing.Point(14, 318)" fp)
  (write-line "$lblGap.Size = New-Object System.Drawing.Size(140, 22)" fp)
  (write-line "$form.Controls.Add($lblGap)" fp)

  (write-line "$txtGap = New-Object System.Windows.Forms.TextBox" fp)
  (write-line "$txtGap.Text = '5000'" fp)
  (write-line "$txtGap.Location = New-Object System.Drawing.Point(160, 315)" fp)
  (write-line "$txtGap.Size = New-Object System.Drawing.Size(110, 24)" fp)
  (write-line "$form.Controls.Add($txtGap)" fp)

  (write-line "$lblOut = New-Object System.Windows.Forms.Label" fp)
  (write-line "$lblOut.Text = 'Kaydedilecek DXF adi:'" fp)
  (write-line "$lblOut.Location = New-Object System.Drawing.Point(14, 354)" fp)
  (write-line "$lblOut.Size = New-Object System.Drawing.Size(140, 22)" fp)
  (write-line "$form.Controls.Add($lblOut)" fp)

  (write-line "$txtOut = New-Object System.Windows.Forms.TextBox" fp)
  (write-line "$txtOut.Text = 'D_BLOK_MIMARI'" fp)
  (write-line "$txtOut.Location = New-Object System.Drawing.Point(160, 351)" fp)
  (write-line "$txtOut.Size = New-Object System.Drawing.Size(324, 24)" fp)
  (write-line "$form.Controls.Add($txtOut)" fp)

  (write-line "$btnOk = New-Object System.Windows.Forms.Button" fp)
  (write-line "$btnOk.Text = 'Birlestir ve DXF Kaydet'" fp)
  (write-line "$btnOk.Location = New-Object System.Drawing.Point(320, 396)" fp)
  (write-line "$btnOk.Size = New-Object System.Drawing.Size(164, 34)" fp)
  (write-line "$btnOk.Add_Click({" fp)
  (write-line "  if ($script:paths.Count -eq 0) { [System.Windows.Forms.MessageBox]::Show('En az 1 DXF dosyasi ekleyin.'); return }" fp)
  (write-line "  $outLines = New-Object System.Collections.Generic.List[string]" fp)
  (write-line "  $outLines.Add($txtGap.Text.Trim())" fp)
  (write-line "  $outLines.Add($txtOut.Text.Trim())" fp)
  (write-line "  foreach ($p in $script:paths) { $outLines.Add($p) }" fp)
  (write-line (strcat "  $outLines | Out-File -FilePath '" tmpTxt "' -Encoding Default") fp)
  (write-line "  $form.DialogResult = 'OK'" fp)
  (write-line "  $form.Close()" fp)
  (write-line "})" fp)
  (write-line "$form.Controls.Add($btnOk)" fp)

  (write-line "$btnCancel = New-Object System.Windows.Forms.Button" fp)
  (write-line "$btnCancel.Text = 'Iptal'" fp)
  (write-line "$btnCancel.Location = New-Object System.Drawing.Point(496, 396)" fp)
  (write-line "$btnCancel.Size = New-Object System.Drawing.Size(118, 34)" fp)
  (write-line "$btnCancel.Add_Click({ $form.Close() })" fp)
  (write-line "$form.Controls.Add($btnCancel)" fp)

  (write-line "$form.ShowDialog() | Out-Null" fp)
  (close fp)

  (princ "\nDXF secim ve siralama penceresi aciliyor...")
  (setq sh (vlax-create-object "WScript.Shell"))
  (setq cmd (strcat "powershell.exe -NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File \"" tmpPs "\""))
  (vlax-invoke sh 'Run cmd 0 :vlax-true)
  (vlax-release-object sh)

  ;; Secilen ayarlari ve DXF listesini oku
  (setq lines nil)
  (if (findfile tmpTxt)
    (progn
      (setq fp (open tmpTxt "r"))
      (while (setq line (read-line fp))
        (setq line (vl-string-trim " \t\r\n" line))
        (if (/= line "")
          (setq lines (append lines (list line)))
        )
      )
      (close fp)
    )
  )
  (if (findfile tmpTxt) (vl-file-delete tmpTxt))
  (if (findfile tmpPs)  (vl-file-delete tmpPs))

  (if (or (null lines) (< (length lines) 3))
    (princ "\nIslem iptal edildi veya dosya secilmedi.")
    (progn
      (setq gap (atof (nth 0 lines)))
      (if (<= gap 0.0) (setq gap 5000.0))
      (setq outName (nth 1 lines))
      (if (= outName "") (setq outName "BIRLESMIS_BLOK"))
      (if (not (wcmatch (strcase outName) "*.DXF"))
        (setq outName (strcat outName ".dxf"))
      )
      (setq dxfList (cddr lines))
      (setq outDir  (strcat (vl-filename-directory (car dxfList)) "\\"))
      (setq outDxf  (strcat outDir outName))
      (setq dxfVer  (if (boundp 'ac2018_dxf) ac2018_dxf 65))

      ;; Secilen DXF'lerden AutoCAD'de acik olan varsa uyar
      (setq openList nil)
      (vlax-for d (vla-get-Documents acad)
        (if (member (strcase (vla-get-FullName d)) (mapcar 'strcase dxfList))
          (setq openList (cons (vla-get-Name d) openList))
        )
      )

      (if openList
        (alert (strcat "Lutfen once AutoCAD'de acik olan su DXF dosyalarini kapatin:\n"
                       (apply 'strcat (mapcar '(lambda (n) (strcat "\n- " n)) openList))))
        (progn
          (setvar "CMDECHO" 0)
          (setvar "PROXYNOTICE" 0)

          ;; 2. DXF'leri sirayla ac -> kopyala -> kapat
          (princ (strcat "\n" (itoa (length dxfList)) " adet DXF birlestiriliyor..."))
          (setq pIdx 0 nOk 0 curRight nil)
          (foreach dxf dxfList
            (setq pIdx (1+ pIdx))
            (princ (strcat "\n[" (itoa pIdx) "/" (itoa (length dxfList)) "] "
                           (vl-filename-base dxf) ".dxf aciliyor..."))
            (setq res (vl-catch-all-apply '_blk-merge-one
                        (list acad tgtDoc tgtMs dxf
                              (strcat "P" (itoa pIdx) "_") gap curRight)))
            (if (vl-catch-all-error-p res)
              (princ (strcat "\n  ! Hata, atlandi: " (vl-catch-all-error-message res)))
              (progn
                (if (car res) (setq nOk (1+ nOk)))
                (setq curRight (cdr res))
              )
            )
          )

          ;; 3. Hedef cizimi one al, zoom yap ve DXF 2018 olarak kaydet
          (if (not (equal (vla-get-ActiveDocument acad) tgtDoc))
            (vl-catch-all-apply 'vla-Activate (list tgtDoc))
          )
          (vl-catch-all-apply 'vla-ZoomExtents (list acad))

          (setvar "CMDECHO" oldCmd)
          (setvar "PROXYNOTICE" oldProxy)

          (if (= nOk 0)
            (alert "Hicbir DXF kopyalanamadi. Komut satirindaki mesajlari kontrol edin.")
            (progn
              (setq sv (vl-catch-all-apply 'vla-SaveAs (list tgtDoc outDxf dxfVer)))
              (if (vl-catch-all-error-p sv)
                (alert (strcat "Birlestirme tamamlandi ancak DXF kaydedilemedi:\n"
                               (vl-catch-all-error-message sv)
                               "\n\nCizimi elle kaydedin (SAVEAS)."))
                (alert (strcat "Birlestirme tamamlandi!\n"
                               (itoa nOk) "/" (itoa (length dxfList)) " DXF birlestirildi."
                               "\n\nKaydedilen DXF:\n" outDxf))
              )
            )
          )
        )
      )
    )
  )

  (setq *error* oldErr)
  (princ)
)

(princ "\nBlok_Birlestir.lsp yuklendi. Bos bir cizimde BIRLESTIR yazin.")
(princ)
