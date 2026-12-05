# 196: ServeTest 收尾時暫存目錄的帳本偶爾刪不掉

**What to build:** CI 的 windows-latest / Python 3.10 偶爾在 `tests/test_runtime.py` 的 `ServeTest` 收尾出錯：刪暫存目錄時 `home/newsread.sqlite3` 還開著（WinError 32）。出錯的兩次都在同一個測試先印出「排程工作沒有在 5.0 秒內結束，直接退出」：`launch._stop` 照設計最多等排程 `STOP_TIMEOUT` 秒，超過就丟下還在跑的工作（daemon 執行緒，正式執行時程序一結束系統就放掉它開著的檔）。第一輪的 AI 分類、RSS 工作會在新的帳本上建表；runner 慢的時候這一步超過 5 秒，連線還開著，測試的 cleanup 只等 serve 的執行緒，接著就刪暫存目錄。修法：測試的 cleanup 先等被丟下的排程工作收工（有上限），再刪暫存目錄。

**Blocked by:** —

**Status:** in-review

- [x] `ServeBase.stop` 停完服務後，等排程執行緒收工，最多 `SCHEDULER_WAIT`（30 秒，比帳本等鎖的 20 秒長）；超過就報錯，寫明是排程工作沒收工
- [x] 測試：排程工作開著帳本卡過停止的時限時，停止照樣在時限內完成；cleanup 之後工作已經收工，帳本檔改得了名。沒有這個修正時這個測試會失敗，收尾也刪不掉暫存目錄
- [x] 停止的行為不變：排程照樣最多等 `STOP_TIMEOUT` 秒（`test_stop_ends_background_threads_within_the_time_limit`）

## 範圍

- 只改測試的收尾。產品的停止流程不改：同一個程序裡沒辦法強制結束卡住的執行緒，正式執行時 serve 回來之後程序就結束，系統會放掉檔案；要讓停止多等到帳本關掉，就得拿掉 `STOP_TIMEOUT` 的上限。
- 第一輪建表在 CI 上為什麼會超過 5 秒沒有查到（本機重跑十幾輪，第一輪建表都在 0.3 秒內）；可能是 runner 的磁碟或防毒掃描。之後如果正式使用時也看到「排程工作沒有在 5.0 秒內結束」，再開 ticket 查。
- 不改 `ledger.shared`、`triage` / `feeds` 的 store 快取：它們只記路徑，每次操作開一條連線、用完就關，不會在停止後還開著檔。
