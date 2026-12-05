# 212: 今日新聞：空狀態的按鈕置中

**What to build:** 今日新聞的空狀態（今天還沒有資料）和載入失敗的畫面，標題和說明置中（`text-align: center`），按鈕卻靠左：`.acts` 是 flex 列，沒設 `justify-content`。#211 的 E2E 截圖看到「＋ 貼網址」在置中的「今天還沒有資料」左下方。

**Blocked by:** —

**Status:** in-review

- [x] `.empty .acts` 置中（今日新聞的空狀態、篩選沒有資料、載入失敗）
- [x] 實際畫面截圖確認

## 範圍

- 只改今日新聞頁的 CSS。說明卡（`.banner`）裡的按鈕不受影響（選擇器只到 `.empty`）。
