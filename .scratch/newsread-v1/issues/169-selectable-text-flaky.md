# 169: 可選取文字快取的測試在 Windows 上偶爾失敗

**What to build:** `tests/test_selectable_text.py::test_changed_source_invalidates_cache` 用同長度的字串改寫 PDF（packaging → selection），檔案大小不變；快取鍵是「大小 + mtime_ns」，兩次寫入落在同一個 mtime tick 時（Windows）鍵不變，拿到舊快取，測試偶爾失敗。

**Blocked by:** 無

**Status:** in-review

- [x] 測試裡改寫檔案後把 mtime 明確往後推
- [x] 確認原因：mtime 不變時確實回傳舊快取
- [x] 正式程式不改（實際使用不會在同一個 tick 內換成同大小的 PDF）
