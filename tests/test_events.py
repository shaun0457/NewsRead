"""Ticket 186：大事月曆。Fed FOMC 日程頁、央行新聞稿列表和「預定日期」新聞稿的解析，抓不到時保留舊的或用內建的，
月曆 API 的日期範圍、決議公布的台灣日期、每天新聞則數，和伺服器的路由。fixture 都是照官網結構編的範例。"""
from __future__ import annotations

import json
import sqlite3
import tempfile
import threading
import types
import unittest
from contextlib import closing
from datetime import date, datetime, timezone
from pathlib import Path
from unittest import mock

from easyread import events, fetch
from easyread.library import Library
from tests.doubles import ApiTestCase, FakeResponse, FakeTransport, fixture

NOW = datetime(2026, 12, 5, 2, 0, tzinfo=timezone.utc)  # 台北 2026-12-05 10:00
RELEASE = "https://www.cbc.gov.tw/tw/cp-302-100001-1a2b3-1.html"


def read(name: str) -> str:
    return (Path(__file__).resolve().parent / "fixtures" / name).read_text(encoding="utf-8")


def make_app(root: Path, *steps):
    return types.SimpleNamespace(
        lib=Library(root / "lib"), ledger_path=root / "newsread.sqlite3",
        fetch_options={"transport": FakeTransport(*steps), "budget": fetch.Budget(), "sleep": lambda s: None,
                       "checker": lambda url: url})


def temp_root(case: unittest.TestCase) -> Path:
    tmp = tempfile.TemporaryDirectory()
    case.addCleanup(tmp.cleanup)
    return Path(tmp.name)


class ParseTest(unittest.TestCase):
    def test_fomc_page(self):
        got = events.parse_fomc(read("fomc-calendar.html"))
        self.assertEqual([(e["start"], e["end"], e["sep"]) for e in got], [
            ("2026-01-27", "2026-01-28", False),
            ("2026-03-17", "2026-03-18", True),
            ("2026-04-30", "2026-05-01", False),   # 跨月的 Apr/May 30-1
            ("2026-12-08", "2026-12-09", True),
            ("2027-01-31", "2027-02-01", False),
            ("2027-11-02", "2027-11-03", False),
        ])  # notation vote、不存在的日期（6 月 31 日）不收
        self.assertEqual(got[0]["id"], "fomc-2026-01-28")
        self.assertEqual(got[0]["source"], events.FOMC_URL)

    def test_fomc_decision_time_follows_us_daylight_saving(self):
        got = {e["end"]: e["decision_at"] for e in events.parse_fomc(read("fomc-calendar.html"))}
        self.assertEqual(got["2026-01-28"], "2026-01-28T14:00:00-05:00")
        self.assertEqual(got["2026-03-18"], "2026-03-18T14:00:00-04:00")   # 2026-03-08 起日光節約
        self.assertEqual(got["2026-12-09"], "2026-12-09T14:00:00-05:00")
        self.assertEqual(got["2027-11-03"], "2027-11-03T14:00:00-04:00")   # 2027 年 11 月 7 日才結束
        self.assertFalse(events._us_dst(date(2026, 3, 7)))
        self.assertTrue(events._us_dst(date(2026, 3, 8)))
        self.assertTrue(events._us_dst(date(2026, 10, 31)))
        self.assertFalse(events._us_dst(date(2026, 11, 1)))

    def test_fomc_page_without_meetings(self):
        self.assertEqual(events.parse_fomc("<html><body>Page moved</body></html>"), [])

    def test_fomc_cap(self):
        row = '<div class="fomc-meeting__month"><strong>March</strong></div><div class="fomc-meeting__date">17-18</div>'
        html = "".join(f"<h4>{y} FOMC Meetings</h4>" + row for y in range(1950, 2050))
        self.assertEqual(len(events.parse_fomc(html)), events.MAX_PER_PAGE)

    def test_cbc_release(self):
        got = events.parse_cbc(read("cbc-release.html"), RELEASE)
        self.assertEqual([e["start"] for e in got], ["2026-03-19", "2026-06-18", "2026-12-17"])  # 2 月 30 日不收
        self.assertEqual(got[0], {"id": "cbc-2026-03-19", "kind": "cbc", "start": "2026-03-19", "end": "2026-03-19",
                                  "decision_at": None, "sep": False, "source": RELEASE})

    def test_cbc_release_publish_date_is_not_a_meeting(self):
        html = "<p>114年12月18日發布</p><p>115年中央銀行理監事聯席會議預定日期</p><p>沒有日期</p>"
        self.assertEqual(events.parse_cbc(html, RELEASE), [])

    def test_cbc_list_keeps_only_own_release_links(self):
        self.assertEqual(events.cbc_releases(read("cbc-list.html")), [RELEASE])
        self.assertEqual(events.cbc_releases("<a href=\"/tw/cp-302-1-1.html\">外匯存底</a>"), [])


class StoreTest(unittest.TestCase):
    def test_builtin_dates_when_nothing_stored(self):
        app = make_app(temp_root(self))
        got = events.events(app)
        self.assertIn("fomc-2026-12-09", [e["id"] for e in got])
        self.assertEqual([e["start"] for e in got if e["kind"] == "cbc"], ["2026-03-19", "2026-06-18", "2026-09-17", "2026-12-17"])
        self.assertEqual([e["start"] for e in got], sorted(e["start"] for e in got))

    def test_refresh_stores_both_sources(self):
        app = make_app(temp_root(self), fixture("fomc-calendar.html"), fixture("cbc-list.html"), fixture("cbc-release.html"))
        self.assertEqual(events.refresh(app, NOW), {"fomc": "ok", "cbc": "ok"})
        urls = [r["url"] for r in app.fetch_options["transport"].requests]
        self.assertEqual(urls, [events.FOMC_URL, events.CBC_LISTS[0], RELEASE])
        saved = events.load(app)
        self.assertEqual(saved["checked"], {"fomc": NOW.isoformat(), "cbc": NOW.isoformat()})
        got = events.events(app)
        # 抓到的 2026 年蓋過內建的：內建的 9 月 17 日和 2026 年的其他 FOMC 日期不再出現
        self.assertNotIn("cbc-2026-09-17", [e["id"] for e in got])
        self.assertNotIn("fomc-2026-06-17", [e["id"] for e in got])
        self.assertIn("fomc-2026-05-01", [e["id"] for e in got])

    def test_cbc_second_list_page_when_first_has_no_release(self):
        app = make_app(temp_root(self), fixture("fomc-calendar.html"), FakeResponse(body="<html></html>", headers={"Content-Type": "text/html"}),
                       fixture("cbc-list.html"), fixture("cbc-release.html"))
        self.assertEqual(events.refresh(app, NOW), {"fomc": "ok", "cbc": "ok"})
        self.assertEqual([r["url"] for r in app.fetch_options["transport"].requests][1:3], list(events.CBC_LISTS))

    def test_cbc_lists_without_release_count_as_checked(self):
        empty = {"body": "<html></html>", "headers": {"Content-Type": "text/html"}}
        app = make_app(temp_root(self), fixture("fomc-calendar.html"), FakeResponse(**empty), FakeResponse(**empty))
        self.assertEqual(events.refresh(app, NOW), {"fomc": "ok", "cbc": "ok"})
        self.assertEqual(events.load(app)["checked"]["cbc"], NOW.isoformat())
        self.assertIn("cbc-2026-09-17", [e["id"] for e in events.events(app)])  # 沒抓到 2026：還是內建的

    def test_failures_keep_what_was_stored(self):
        root = temp_root(self)
        app = make_app(root, fixture("fomc-calendar.html"), fixture("cbc-list.html"), fixture("cbc-release.html"))
        events.refresh(app, NOW)
        before = events.load(app)
        later = datetime(2026, 12, 6, 2, 0, tzinfo=timezone.utc)
        app = make_app(root, FakeResponse(body="<html>moved</html>", headers={"Content-Type": "text/html"}),
                       FakeResponse(status=404))
        self.assertEqual(events.refresh(app, later), {"fomc": "no_events", "cbc": "not_found"})
        self.assertEqual(events.load(app), before)  # 事件和檢查時間都沒變

    def test_unexpected_parse_error_is_logged_by_type_only(self):
        app = make_app(temp_root(self), fixture("fomc-calendar.html"))
        with mock.patch.object(events, "_fetch_cbc", side_effect=RuntimeError("secret upstream text")), \
                self.assertLogs("easyread", "WARNING") as logs:
            self.assertEqual(events.refresh(app, NOW), {"fomc": "ok", "cbc": "internal"})
        self.assertNotIn("secret", "\n".join(logs.output))
        self.assertNotIn("cbc", events.load(app)["checked"])

    def test_run_raises_on_temporary_failures_so_the_scheduler_retries(self):
        app = make_app(temp_root(self), fixture("fomc-calendar.html"), FakeResponse(status=503))
        with self.assertLogs("easyread", "WARNING"), self.assertRaises(events.NotRefreshed):
            events.run(app)
        self.assertIn("fomc", events.load(app)["checked"])  # 抓到的那個照樣存
        app = make_app(temp_root(self), fixture("fomc-calendar.html"), FakeResponse(status=404))
        with self.assertLogs("easyread", "WARNING"):
            self.assertEqual(events.run(app), {"fomc": "ok", "cbc": "not_found"})  # 不是暫時的：照常記成跑完

    def test_fetch_does_not_retry_by_itself(self):
        app = make_app(temp_root(self), FakeResponse(status=503), FakeResponse(status=503))
        with self.assertLogs("easyread", "WARNING"):
            self.assertEqual(events.refresh(app, NOW), {"fomc": "upstream", "cbc": "upstream"})
        self.assertEqual(len(app.fetch_options["transport"].requests), 2)  # 每個來源一次

    def test_shutdown_skips_the_sources_not_started(self):
        app = make_app(temp_root(self))
        app.scheduler = types.SimpleNamespace(stopping=threading.Event())
        app.scheduler.stopping.set()
        self.assertEqual(events.refresh(app, NOW), {"fomc": "stopped", "cbc": "stopped"})
        self.assertEqual(app.fetch_options["transport"].requests, [])

    def test_broken_or_hostile_store_is_ignored(self):
        root = temp_root(self)
        app = make_app(root)
        path = Path(app.lib.root) / events.CALENDAR_FILE
        path.parent.mkdir(parents=True, exist_ok=True)
        bad = [{"id": "x", "kind": "fomc", "start": "2026-13-01", "end": "2026-13-01", "source": "https://a"},
               {"id": "y", "kind": "other", "start": "2026-01-01", "end": "2026-01-01", "source": "https://a"},
               {"id": "z", "kind": "cbc", "start": "2026-02-02", "end": "2026-02-01", "source": "https://a"},
               {"id": "w", "kind": "cbc", "start": "2026-02-02", "end": "2026-02-02", "source": "javascript:alert(1)"},
               "not a dict"]
        path.write_text(json.dumps({"events": bad, "checked": {"fomc": 5, "evil": "x"}}), encoding="utf-8")
        self.assertEqual(events.load(app), {"events": [], "checked": {}})
        path.write_text("{not json", encoding="utf-8")
        with self.assertLogs("easyread", "WARNING"):
            self.assertEqual(events.load(app)["events"], [])
        with self.assertLogs("easyread", "WARNING"):
            self.assertTrue(events.events(app))  # 用內建的

    def test_merge_keeps_other_years_and_caps(self):
        old = [events.cbc_event(date(2025, 3, 20), RELEASE), events.cbc_event(date(2026, 1, 1), RELEASE)]
        new = [events.cbc_event(date(2026, 3, 19), RELEASE)]
        self.assertEqual([e["id"] for e in events._merge(old, "cbc", new)], ["cbc-2025-03-20", "cbc-2026-03-19"])
        many = [events.cbc_event(date(1800 + i, 1, 1), RELEASE) for i in range(events.MAX_EVENTS + 10)]
        merged = events._merge([], "cbc", many)
        self.assertEqual(len(merged), events.MAX_EVENTS)
        self.assertEqual(merged[-1]["id"], many[-1]["id"])  # 留最新的


class ApiTest(unittest.TestCase):
    def test_grid_pads_to_whole_weeks(self):
        self.assertEqual(events._grid("2026-12"), (date(2026, 11, 29), date(2027, 1, 2)))
        self.assertEqual(events._grid("2026-02"), (date(2026, 2, 1), date(2026, 2, 28)))  # 剛好四週
        self.assertEqual(events._grid("2024-02"), (date(2024, 1, 28), date(2024, 3, 2)))
        for bad in ("2026-13", "2026-00", "26-12", "2026-1", "", "0001-01", "2026-12-01", "２０２６-12"):
            with self.assertRaises(events.QueryError, msg=bad):
                events._grid(bad)

    def test_month_with_fed_decision_on_the_taiwan_day(self):
        app = make_app(temp_root(self))
        got = events.api_get(app, {"month": "2026-12"}, NOW)
        self.assertEqual((got["month"], got["start"], got["end"], got["today"]), ("2026-12", "2026-11-29", "2027-01-02", "2026-12-05"))
        by_id = {e["id"]: e for e in got["events"]}
        self.assertEqual(by_id["fomc-2026-12-09"]["decision_day"], "2026-12-10")  # 美東 12/9 14:00 = 台北 12/10 03:00
        self.assertEqual(by_id["cbc-2026-12-17"]["decision_day"], "2026-12-17")
        self.assertEqual(got["checked"], {})
        self.assertEqual(got["news"], {})  # 還沒有資料庫

    def test_decision_day_in_the_next_month_still_shows(self):
        app = make_app(temp_root(self))
        # 2027-01 的格子從 2026-12-27 開始；一月的會議 1/26–27，決議台北 1/28
        got = events.api_get(app, {"month": "2027-01"}, NOW)
        self.assertIn("fomc-2027-01-27", [e["id"] for e in got["events"]])
        self.assertNotIn("fomc-2026-12-09", [e["id"] for e in got["events"]])

    def test_default_month_is_taipei_today(self):
        app = make_app(temp_root(self))
        late = datetime(2026, 11, 30, 17, 0, tzinfo=timezone.utc)  # 台北 12/1 01:00
        self.assertEqual(events.api_get(app, {}, late)["month"], "2026-12")

    def seed_days(self, app, rows):
        with closing(sqlite3.connect(app.ledger_path)) as db:
            db.execute("CREATE TABLE item_days (item_id TEXT PRIMARY KEY, day TEXT NOT NULL)")
            db.executemany("INSERT INTO item_days VALUES (?, ?)", rows)
            db.commit()
        for item_id, _ in rows:
            if not item_id.startswith("gone"):
                folder = Path(app.lib.root) / item_id
                folder.mkdir(parents=True)
                (folder / "paper.json").write_text("{}", encoding="utf-8")

    def test_news_counts_by_day(self):
        app = make_app(temp_root(self))
        self.seed_days(app, [("item1", "2026-12-01"), ("item2", "2026-12-01"), ("item3", "2026-12-05"), ("item4", "2027-03-01"),
                             ("gone1", "2026-12-01"), ("gone2", "2026-12-05")])  # gone：丟進垃圾桶或在別的書庫，紀錄還在
        self.assertEqual(events.api_get(app, {"month": "2026-12"}, NOW)["news"], {"2026-12-01": 2, "2026-12-05": 1})

    def test_news_counts_cap(self):
        app = make_app(temp_root(self))
        self.seed_days(app, [("item1", "2026-12-01"), ("item2", "2026-12-02"), ("item3", "2026-12-03")])
        with mock.patch.object(events, "MAX_COUNT_ROWS", 2), self.assertLogs("easyread", "WARNING"):
            self.assertEqual(events.news_counts(app, date(2026, 12, 1), date(2026, 12, 31)), {"2026-12-01": 1, "2026-12-02": 1})

    def test_news_counts_without_table(self):
        root = temp_root(self)
        app = make_app(root)
        sqlite3.connect(app.ledger_path).close()
        with self.assertLogs("easyread", "WARNING"):
            self.assertEqual(events.news_counts(app, date(2026, 12, 1), date(2026, 12, 31)), {})


class CalendarRouteTest(ApiTestCase):
    def make_app(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        return {"lib": Library(root / "lib"), "ledger_path": root / "newsread.sqlite3"}

    def test_page_and_api(self):
        status, page = self.get("/calendar")
        self.assertEqual(status, 200)
        self.assertIn("/web/js/calendar/app.js", page)
        status, data = self.get("/api/calendar?month=2026-12")
        self.assertEqual((status, data["start"]), (200, "2026-11-29"))
        status, data = self.get("/api/calendar?month=2026-99")
        self.assertEqual((status, data), (400, {"error": "bad month"}))


if __name__ == "__main__":
    unittest.main()
