;;; ============================================================================
;;; DwgTo2018Dxf.lsp  (v2 - script'siz)
;;; Coklu dosya secimi ile secilen tum DWG dosyalarini AutoCAD 2018 DXF
;;; formatinda ayni klasore kaydeder.
;;;
;;; v2 degisikligi:
;;; - Eski surum bir .scr script'i icinde her dosyayi ._OPEN ile acip
;;;   vla-Close ile kapatiyordu. Script'in calistigi belge kapaninca AutoCAD
;;;   script'i durdurdugu icin islem ilk dosyadan sonra yarim kalabiliyordu.
;;; - Bu surum her DWG'yi vla-Open ile acar, vla-SaveAs ile DXF 2018 olarak
;;;   kaydeder ve vla-Close ile kapatir. LISP, komutun calistirildigi cizimde
;;;   kalir; akis kopmaz. Acilamayan dosya atlanir, sonunda ozet verilir.
;;;
;;; Komut: DWG2DXF
;;; ============================================================================

(vl-load-com)

;;; Once salt okunur, olmazsa normal acmayi dener
(defun _d2d-open (docs path / d)
  (setq d (vl-catch-all-apply 'vla-Open (list docs path :vlax-true)))
  (if (vl-catch-all-error-p d)
    (setq d (vl-catch-all-apply 'vla-Open (list docs path :vlax-false)))
  )
  d
)

(defun c:DWG2DXF ( / *error* oldErr oldCmd oldProxy
                     dwgList tmpTxt tmpPs cmd sh fp line
                     acad docs curDoc verCode dxfPath doc sv
                     openNames nOk errList idx )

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

  (if (= (getvar "SDI") 1)
    (progn
      (alert "Bu komut coklu belge modunda calisir.\nSDI degiskenini 0 yapip tekrar deneyin.")
      (exit)
    )
  )

  ;; 1. Windows coklu dosya secim penceresi (.NET OpenFileDialog - Multiselect)
  (setq tmpTxt (vl-filename-mktemp "dwglist" nil ".txt"))
  (setq tmpPs  (vl-filename-mktemp "dwgpick" nil ".ps1"))

  (setq fp (open tmpPs "w"))
  (write-line "Add-Type -AssemblyName System.Windows.Forms" fp)
  (write-line "$owner = New-Object System.Windows.Forms.Form" fp)
  (write-line "$owner.TopMost = $true" fp)
  (write-line "$dlg = New-Object System.Windows.Forms.OpenFileDialog" fp)
  (write-line "$dlg.Title = '2018 DXF Yapilacak DWG Dosyalarini Secin (Coklu Secim)'" fp)
  (write-line "$dlg.Filter = 'AutoCAD Drawing (*.dwg)|*.dwg'" fp)
  (write-line "$dlg.Multiselect = $true" fp)
  (write-line "if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {" fp)
  (write-line (strcat "  $dlg.FileNames | Out-File -FilePath '" tmpTxt "' -Encoding Default") fp)
  (write-line "}" fp)
  (write-line "$owner.Dispose()" fp)
  (close fp)

  (princ "\nLutfen acilan pencereden DWG dosyalarini secin (Ctrl/Shift ile coklu secim)...")
  (setq sh (vlax-create-object "WScript.Shell"))
  (setq cmd (strcat "powershell.exe -NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File \"" tmpPs "\""))
  (vlax-invoke sh 'Run cmd 0 :vlax-true)
  (vlax-release-object sh)

  ;; Secilen dosyalari oku
  (setq dwgList nil)
  (if (findfile tmpTxt)
    (progn
      (setq fp (open tmpTxt "r"))
      (while (setq line (read-line fp))
        (setq line (vl-string-trim " \t\r\n" line))
        (if (/= line "")
          (setq dwgList (append dwgList (list line)))
        )
      )
      (close fp)
    )
  )
  (if (findfile tmpTxt) (vl-file-delete tmpTxt))
  (if (findfile tmpPs)  (vl-file-delete tmpPs))

  (if (null dwgList)
    (princ "\nHic DWG dosyasi secilmedi.")
    (progn
      (setq acad     (vlax-get-acad-object)
            docs     (vla-get-Documents acad)
            curDoc   (vla-get-ActiveDocument acad)
            verCode  (if (boundp 'ac2018_dxf) ac2018_dxf 65)
            openNames nil
            nOk      0
            errList  nil
            idx      0
      )
      ;; AutoCAD'de zaten acik olan dosyalar (bunlar atlanir)
      (vlax-for d docs
        (setq openNames (cons (strcase (vla-get-FullName d)) openNames))
      )

      (setvar "CMDECHO" 0)
      (setvar "PROXYNOTICE" 0)

      ;; 2. Her DWG: ac -> DXF 2018 olarak kaydet -> kapat
      (foreach dwg dwgList
        (setq idx (1+ idx))
        (princ (strcat "\n[" (itoa idx) "/" (itoa (length dwgList)) "] " (vl-filename-base dwg) ".dwg"))
        (setq dxfPath (strcat (vl-filename-directory dwg) "\\" (vl-filename-base dwg) ".dxf"))
        (cond
          ((member (strcase dwg) openNames)
           (setq errList (cons (strcat (vl-filename-base dwg) ".dwg: AutoCAD'de acik, atlandi") errList))
           (princ " -> acik, atlandi")
          )
          (t
           (setq doc (_d2d-open docs dwg))
           (if (vl-catch-all-error-p doc)
             (progn
               (setq errList (cons (strcat (vl-filename-base dwg) ".dwg: acilamadi ("
                                           (vl-catch-all-error-message doc) ")") errList))
               (princ " -> acilamadi")
             )
             (progn
               (setq sv (vl-catch-all-apply 'vla-SaveAs (list doc dxfPath verCode)))
               (if (vl-catch-all-error-p sv)
                 (progn
                   (setq errList (cons (strcat (vl-filename-base dwg) ".dwg: kaydedilemedi ("
                                               (vl-catch-all-error-message sv) ")") errList))
                   (princ " -> kaydedilemedi")
                 )
                 (progn
                   (setq nOk (1+ nOk))
                   (princ " -> tamam")
                 )
               )
               (vl-catch-all-apply 'vla-Close (list doc :vlax-false))
             )
           )
          )
        )
      )

      ;; 3. Baslangic cizimine don ve ozet ver
      (if (not (equal (vla-get-ActiveDocument acad) curDoc))
        (vl-catch-all-apply 'vla-Activate (list curDoc))
      )
      (setvar "CMDECHO" oldCmd)
      (setvar "PROXYNOTICE" oldProxy)

      (alert (strcat "Islem tamamlandi.\n"
                     (itoa nOk) "/" (itoa (length dwgList)) " dosya 2018 DXF olarak kaydedildi."
                     (if errList
                       (strcat "\n\nSorunlu dosyalar:"
                               (apply 'strcat (mapcar '(lambda (s) (strcat "\n- " s)) (reverse errList))))
                       "")))
    )
  )

  (setq *error* oldErr)
  (princ)
)

(princ "\nDwgTo2018Dxf.lsp (v2) yuklendi. Calistirmak icin komut satirina DWG2DXF yazin.")
(princ)
