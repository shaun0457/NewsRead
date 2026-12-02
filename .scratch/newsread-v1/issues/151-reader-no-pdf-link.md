# 151: 閱讀頁對新聞仍顯示「打开原 PDF」並開到 404

**What to build:** 閱讀頁「關於」面板和原頁面板的「打开原 PDF」用 `PR.pdfUrl`，固定給 `/p/<id>/source.pdf`。新聞（沒有 PDF，kind = text）沒有這個檔，按下去開到 404。（#150 審查時發現）

**Blocked by:** 無

**Status:** in-review

- [x] 沒有 PDF 的資料，閱讀頁不顯示「打开原 PDF」（原文連結已在標題下的來源行，#148）
- [x] 有 PDF 的資料照舊
