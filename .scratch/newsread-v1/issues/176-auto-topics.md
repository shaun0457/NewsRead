# 176: 自動分類：AI 匯入時順便把新聞放進主題

**What to build:** 資料庫側欄多一區「自動分類」，在「我的分類」上面。AI 分類（triage）同一次呼叫順便給這則新聞一個主題，從固定的清單裡挑；使用者可以把它換到別的主題。「我的分類」照舊，一則可以兩邊都有。

**Blocked by:** 無（畫面等使用者看過 mockup）

**Status:** in-review（後端）；畫面等 mockup 核准

主題：市場行情 `markets`、公司與財報 `company`、產業與科技 `industry`、政策與政治 `policy`、總經與利率 `macro`、併購與資金 `deals`、理財與生活 `personal`、其他 `other`；沒有的算「未分類」。

- [x] prompt 升到 `triage-v2`，多一個 `topic` 欄位；程式檢查是不是清單裡的代號
- [x] 給錯或沒給：程式先修（空白、大小寫、中文名稱），還是不對就是未分類，不重問，其他欄位照用
- [x] 使用者放的主題存在 item.json 的 `topic`；`/api/library` 每則多 `topic`、`topic_ai`
- [x] 小樣本 20 則，跑之前定好門檻，由程式比對
- [ ] 側欄「自動分類」、右鍵「換主題」、詳情的「改／交回 AI 判斷」（等 mockup 核准）
- [ ] Out of scope：使用者自訂或改名主題、一則多個主題、用 AI 補分類這個功能之前匯入的舊資料
