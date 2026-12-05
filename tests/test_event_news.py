"""Ticket 187：大事月曆的相關新聞。AI 分類掛到會議的新聞怎麼列、「不相關」怎麼記、伺服器的路由。
分類用假的 AI adapter（tests.test_triage），資料都是虛構的範例。"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from unittest import mock

from easyread import events, triage
from tests.doubles import ApiTestCase
from tests.test_triage import PARAS, Base

FOMC = "fomc-2026-12-09"
WEEK = datetime(2026, 12, 3, 2, 0, tzinfo=timezone.utc)  # 內建日期：FOMC 12/8–9、央行 12/17


class RelatedNewsTest(Base):
    def setUp(self):
        super().setUp()
        patcher = mock.patch.object(events, "LINK_NEWS", True)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_the_list_says_whether_linking_is_on(self):
        self.assertTrue(events.api_news(self.app, {"event": FOMC})["enabled"])
        with mock.patch.object(events, "LINK_NEWS", False):
            self.assertFalse(events.api_news(self.app, {"event": FOMC})["enabled"])

    def linked(self, title: str, at: datetime, event: str = "v1", **answer) -> str:
        item = self.add(at, title=title, text="\n\n".join([title, *PARAS]))  # 內文不同才是不同的一則
        self.triage_round(self.answer(event=event, **answer))
        return item

    def test_lists_linked_news_newest_first_with_topic(self):
        older = self.linked("（範例）Fed 會前：市場押注按兵不動", WEEK, topic="macro")
        newer = self.linked("（範例）美債殖利率在 Fed 會議前走升", WEEK + timedelta(hours=5), topic="markets")
        self.linked("（範例）央行理監事會前瞻", WEEK, event="v2")
        self.linked("（範例）沒掛上的新聞", WEEK, event=None)
        got = events.api_news(self.app, {"event": FOMC})
        self.assertEqual((got["event"], got["total"]), (FOMC, 2))
        self.assertEqual([i["id"] for i in got["items"]], [newer, older])
        first = got["items"][0]
        self.assertEqual((first["title_en"], first["topic"], first["time_known"], first["reader_url"]),
                         ("（範例）美債殖利率在 Fed 會議前走升", "markets", True, f"/read/{newer}"))
        self.assertEqual(datetime.fromisoformat(first["at"].replace("Z", "+00:00")), WEEK + timedelta(hours=5))
        self.assertEqual(events.api_news(self.app, {"event": "cbc-2026-12-17"})["total"], 1)

    def test_user_topic_wins_over_the_ai_topic(self):
        item = self.linked("（範例）Fed 前瞻", WEEK, topic="macro")
        self.app.lib.ws(item).update("item", lambda i: i.__setitem__("topic", "policy"))
        self.assertEqual(events.api_news(self.app, {"event": FOMC})["items"][0]["topic"], "policy")

    def test_latest_triage_decides(self):
        item = self.linked("（範例）Fed 前瞻", WEEK)
        self.assertEqual(events.api_news(self.app, {"event": FOMC})["total"], 1)
        with self.index.write() as db:  # 重新分類（結果只能新增），這次沒掛
            db.execute("UPDATE triage_state SET state='pending' WHERE item_id=?", (item,))
        self.triage_round(self.answer(event=None))
        self.assertEqual(events.api_news(self.app, {"event": FOMC})["total"], 0)

    def test_unrelated_hides_the_item_for_that_event_only(self):
        item = self.linked("（範例）Fed 前瞻", WEEK)
        got = events.api_unrelated(self.app, {"item": item, "event": FOMC})
        self.assertEqual(got["event_unrelated"], [FOMC])
        self.assertEqual(events.api_news(self.app, {"event": FOMC})["total"], 0)
        events.api_unrelated(self.app, {"item": item, "event": FOMC})  # 重複按不會重複記
        self.assertEqual((self.app.lib.ws(item).load("item") or {})["event_unrelated"], [FOMC])

    def test_unrelated_list_is_capped(self):
        item = self.linked("（範例）Fed 前瞻", WEEK)
        for n in range(events.MAX_UNRELATED + 5):
            events.api_unrelated(self.app, {"item": item, "event": f"cbc-{2000 + n}-01-01"})
        events.api_unrelated(self.app, {"item": item, "event": FOMC})
        marks = (self.app.lib.ws(item).load("item") or {})["event_unrelated"]
        self.assertEqual((len(marks), marks[-1]), (events.MAX_UNRELATED, FOMC))

    def test_unrelated_rejects_bad_input(self):
        item = self.linked("（範例）Fed 前瞻", WEEK)
        for data, field in (({"item": item, "event": "fomc-2026-12"}, "event"), ({"item": item, "event": 3}, "event"),
                            ({"item": "../x", "event": FOMC}, "item"), ({"item": "nope1234", "event": FOMC}, "item"),
                            ([], "body")):
            with self.assertRaises(triage.EntityError, msg=repr(data)) as ctx:
                events.api_unrelated(self.app, data)
            self.assertEqual(ctx.exception.field, field)

    def test_trashed_items_are_not_listed(self):
        item = self.linked("（範例）Fed 前瞻", WEEK)
        self.app.lib.trash(item)
        self.assertEqual(events.api_news(self.app, {"event": FOMC}), {"event": FOMC, "enabled": True, "items": [], "total": 0})

    def test_bad_event_id(self):
        for bad in ("", "fomc", "fomc-2026-12-9", "x-2026-12-09", "fomc-2026-12-09' OR 1=1"):
            with self.assertRaises(events.QueryError, msg=bad):
                events.api_news(self.app, {"event": bad})

    def test_cap(self):
        for n in range(3):
            self.linked(f"（範例）Fed 前瞻 {n}", WEEK + timedelta(minutes=n))
        with mock.patch.object(events, "MAX_NEWS", 2):
            got = events.api_news(self.app, {"event": FOMC})
        self.assertEqual((len(got["items"]), got["total"]), (2, 3))


class RelatedNewsRouteTest(ApiTestCase):
    def make_app(self):
        import tempfile
        from pathlib import Path

        from easyread.library import Library
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        lib = Library(root / "lib")
        (lib.root / "item0001").mkdir(parents=True)
        (lib.root / "item0001" / "paper.json").write_text("{}", encoding="utf-8")
        self.lib = lib
        return {"lib": lib, "ledger_path": root / "newsread.sqlite3"}

    def test_routes(self):
        status, data = self.get(f"/api/calendar/news?event={FOMC}")
        self.assertEqual((status, data), (200, {"event": FOMC, "enabled": False, "items": [], "total": 0}))
        status, data = self.get("/api/calendar/news?event=bad")
        self.assertEqual((status, data), (400, {"error": "bad event"}))
        status, data = self.post("/api/calendar/unrelated", {"item": "item0001", "event": FOMC})
        self.assertEqual((status, data["event_unrelated"]), (200, [FOMC]))
        status, _ = self.post("/api/calendar/unrelated", {"item": "item0001", "event": FOMC}, token="wrong")
        self.assertEqual(status, 403)
        status, data = self.post("/api/calendar/unrelated", {"item": "missing1", "event": FOMC})
        self.assertEqual((status, data["field"]), (400, "item"))
        status, _ = self.request("POST", "/api/calendar/unrelated", b"x" * (events.MAX_BODY + 1))
        self.assertEqual(status, 413)
        status, _ = self.request("POST", "/api/calendar/unrelated", b"{not json")
        self.assertEqual(status, 400)
        self.assertEqual(json.loads((self.lib.root / "item0001" / "item.json").read_text(encoding="utf-8"))["event_unrelated"], [FOMC])
