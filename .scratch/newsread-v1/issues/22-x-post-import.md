# 22: X 貼文匯入

**What to build:** 貼上 X 貼文連結就能匯入。

**Blocked by:** 14（AI 分類寫進帳本）

**Status:** in-review

- [x] 先驗證 fxtwitter / vxtwitter / 官方 oEmbed 的可用性和使用條款，結果記在這張 ticket 裡
- [x] 貼 X 連結之後得到：全文、作者、發文時間、被引用的推文
- [x] 第三方服務失效時，讓使用者改成手動貼全文
- [ ] 作者建成一個 Source，之後可以當作 KOL（還沒有 Source 模型；這次先把作者帳號記在 `meta.x_author`）
- [x] fixture 測試

## 驗證結果（2026-12-05）

用一則公開貼文試三個服務，都回 200：

| 服務 | 端點 | 給什麼 | 條款 |
|---|---|---|---|
| FxTwitter | `api.fxtwitter.com/<帳號>/status/<編號>` | 全文、作者、`created_timestamp`（到秒）、`quote`（被引用的貼文） | FxEmbed 專案，MIT 開源；文件寫明公開 API 可以拿來做自己的專案 |
| vxTwitter | `api.vxtwitter.com/<帳號>/status/<編號>` | 全文、作者、`date_epoch`、`qrt`（被引用的貼文） | BetterTwitFix 專案，開源 |
| X oEmbed | `publish.twitter.com/oembed?url=…` | 內文（HTML）、作者、只有日期（「November 10, 2026」） | X 官方的嵌入 API |

兩個第三方服務都接受 `i/status/<編號>`（不知道帳號時）。

## 做法

- 照順序問 FxTwitter → vxTwitter → oEmbed，第一個拿到內文的就用；oEmbed 沒有時刻，發布時間記成不明，日期留在 `published_raw`。
- 三個都失敗：新的回錯誤（對話框有「改成手動貼全文」）；已經匯入過的保留原本的。
- 一行一段；被引用的貼文接在最後一段「↪ @帳號: 內文」。標題用第一段（最多 80 字）。媒體欄寫「名字 (@帳號)」。
- ID 和原始連結用 `https://x.com/<帳號>/status/<編號>`；貼的網址（twitter.com、帶 `?s=20` 的）記成別名。
