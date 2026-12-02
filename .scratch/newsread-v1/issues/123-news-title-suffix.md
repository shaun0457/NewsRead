# 123 — 匯入新聞時去掉標題的網站、版面後綴

**Status:** done（PR #125，2026-12-02）
**GitHub:** #123

## 為什麼

2026-12-02 端到端測試時，貼進來的新聞標題帶著網站後綴：

- 「台積電2,350元還是甜甜價！張錫喊明年3,750元 台股上看6萬點 | 財經 | 三立新聞網 SETN.COM」
- 「台積電鉅額交易再現！成交12張均價2440.63元 相當7.05％漲幅 - 財經」
- 「TSMC Stock (TSM) Rises 3.5% as Chip Stocks Rally (Dec 1) | Gotrade」

`split_title` 只拆 `<title>`，`og:title` 原樣用。

## 做法

`ingest.clean_title(title, publisher, url)`：結尾跟媒體名稱或主機名互相包含的段落先拿掉，接著結尾的常見版面名稱也拿掉；只有兩段時，結尾是版面名稱也拿。剩下少於 4 個字或只剩媒體名稱就照原樣。

## Done when

- [x] 上面三個標題匯入後沒有後綴（`tests/test_ingest.py`，加上實際抓這三頁確認）
- [x] 只是長得像後綴的標題不動（「Fed holds rates - again」、只剩媒體名稱、太短）
- [x] `docs/api.md` 4.65 寫明

## 不做

- 已經匯入的舊資料不補改標題（重新貼一次網址會換成新版本）
