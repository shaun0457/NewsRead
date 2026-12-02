# 131 — 閱讀頁對新聞用新聞的說法

**Status:** in-review
**GitHub:** #131

## 為什麼

2026-12-02 端到端測試時，新聞（沒有 PDF 的資料，`meta.kind === "text"`）的閱讀頁還是論文的說法：
- 「全文 22 頁」（一段算一頁）
- 筆記面板的「論文筆記」「第 6 頁 · 論文開頭」
- 選字工具列的「論文筆記」
- 問 AI 的建議問題是「公式中每個符號各代表什麼？作者如何推導出這個公式？」

## 做法

`common/features.js` 加 `PR.art(論文說法, 文章說法)` 和 `PR.pageLabel(n)`：沒有 PDF 時用文章說法、「第 N 段」。以下地方改用它們：
- 頁首（render.js）
- 筆記面板（notespanel.js）
- 選字工具列（anchor.js）
- 文章筆記編輯器（paper-note-editor.js）
- 讀到哪裡（progress.js）
- 匯出標題（export.js、notespanel.js）

問 AI 對新聞改問重點、對公司或產業的影響、依據和缺的資訊（chat.js）。

只換文字，版面不動；PDF 論文照舊。

## Done when

- [x] 新聞的閱讀頁顯示「全文 22 段」「文章筆記」「第 6 段 · 文章開頭」，問 AI 是新聞的建議問題（實際在閱讀頁看過）
- [x] PDF 論文照舊（`tests/test_news_wording.cjs`）

## 不做

- 資料庫、今日新聞、第一次打開的改版（等 mockup 核准）
- 匯出對話框的勾選項目名稱「論文筆記（整篇的感悟）」（模組載入時就決定，還沒有資料）
