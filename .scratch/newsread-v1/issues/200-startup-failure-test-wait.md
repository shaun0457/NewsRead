# 200: 啟動失敗的測試在排程工作收工前就檢查

**What to build:** #196 的後續。main CI（windows-latest、Python 3.12）在 `test_runtime.ServeTest.test_startup_failure_releases_everything` 失敗：先印出「排程工作沒有在 5.0 秒內結束，直接退出」，接著這個測試自己的 `assertFalse(app.scheduler._thread.is_alive())` 不過，刪暫存目錄時 `home/newsread.sqlite3` 還開著（WinError 32）。#197 讓 `ServeBase.stop` 等被丟下的排程工作收工，但這個測試直接呼叫 `launch.serve`、serve 一回來就檢查，沒有經過那段等待（#197 的審查有提到它沒涵蓋到）。

**Blocked by:** —

**Status:** in-review

- [x] 這個測試先確認停止時有請排程停下，再等排程執行緒收工（同樣最多 `SCHEDULER_WAIT` 秒）才檢查它結束了
- [x] 測試：停止的時限設 0，模擬第一輪工作超過時限；沒有這段等待時會失敗（跟 CI 一樣的錯），加了就通過

## 範圍

- 只改測試。產品啟動失敗時的停止流程不變（最多等 `STOP_TIMEOUT` 秒）。
- 其他直接呼叫 `launch.serve` 的測試（`test_second_server_is_refused_and_points_at_the_first`）不建 App、不開排程，不受影響。
- CI 上第一輪工作為什麼會超過 5 秒還是沒查到（#196 一樣）。
