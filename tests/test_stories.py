"""Ticket 20：不同媒體報導同一件事時合併成一個 Story；同一個 Story 只計一次；今日新聞同一件事只列一次。"""
from __future__ import annotations

import sqlite3
from unittest import mock

from easyread import ingest, ledger, stories
from tests.test_today import TodayBase, ago, rated

WIRE = "範例通訊社：範例科技十月營收年增三成創同期新高"  # i18n-ok 測試資料
OTHER = "範例銀行宣布調降房貸利率半碼即日生效"  # i18n-ok 測試資料


class StoryTest(TodayBase):
    def news(self, title: str, site: str, hours: float = 1, n: int | None = None, publisher: str = "") -> str:
        self.n += 1
        body = {"text": f"第 {self.n} 則範例新聞內容。\n\n第二段（範例）。", "title": title,  # i18n-ok 測試資料
                "url": f"https://{site}/news/{n or self.n}", "published_at": ledger.iso(ago(hours))}
        if publisher:
            body["publisher"] = publisher
        return ingest.from_text(self.app, body)["id"]

    def story(self, item_id: str) -> str:
        return self.index.story_of(item_id)


class Matching(StoryTest):
    def test_the_same_wire_story_on_two_sites_becomes_one_story(self):
        a = self.news(WIRE, "www.example-wire.test", hours=3)
        b = self.news(WIRE, "news.example-portal.test", hours=1)
        self.assertEqual(self.story(a), self.story(b))
        row = self.rows("SELECT first_item_id FROM stories WHERE id=?", self.story(a))[0]
        self.assertEqual(row["first_item_id"], a)

    def test_a_lightly_reworded_title_still_matches(self):
        a = self.news("範例影城受託經營範例廣場影城　公平會放行", "a.example.test")  # i18n-ok 測試資料
        b = self.news("範例影城公司受託經營範例廣場影城　公平會點頭通過", "b.example.test")  # i18n-ok 測試資料
        self.assertEqual(self.story(a), self.story(b))

    def test_different_events_stay_apart(self):
        a = self.news(WIRE, "a.example.test")
        b = self.news(OTHER, "b.example.test")
        self.assertNotEqual(self.story(a), self.story(b))

    def test_look_alike_series_titles_on_one_site_stay_apart(self):
        a = self.news("《強勢美股特報》AAA,BBB,CCC,DDD等10檔", "a.example.test")  # i18n-ok 測試資料
        b = self.news("《強勢美股特報》EEE,FFF,GGG,HHH等10檔", "a.example.test")  # i18n-ok 測試資料
        c = self.news(WIRE, "a.example.test", n=99)
        d = self.news(WIRE, "www.a.example.test", n=98)  # 同一個網站（www. 不算不同）
        self.assertNotEqual(self.story(a), self.story(b))
        self.assertNotEqual(self.story(c), self.story(d))

    def test_template_titles_about_different_companies_or_days_stay_apart(self):  # gate F1
        pairs = [("甲興電子10月營收年增三成創同期新高", "乙聯科技10月營收年增三成創同期新高"),  # i18n-ok 測試資料
                 ("台股盤前要聞 11/12 範例外資動向", "台股盤前要聞 11/13 範例外資動向"),  # i18n-ok 測試資料
                 ("ExampleCo shares rise 3% after earnings beat", "OtherCo shares rise 3% after earnings beat")]
        for k, (one, two) in enumerate(pairs):
            a = self.news(one, f"a{k}.example.test")
            b = self.news(two, f"b{k}.example.test")
            self.assertNotEqual(self.story(a), self.story(b), (one, two))
        for one, two in pairs:
            self.assertGreaterEqual(stories.similarity(stories.tokens(one), stories.tokens(two)), stories.THRESHOLD)  # 只看相似度會合錯
        self.assertEqual(stories.lead("《範例特報》範例科技營收"), "範例")  # i18n-ok 開頭的欄目標籤不算主詞
        self.assertEqual(stories.lead("【公告】The Example Co"), "example")  # i18n-ok 測試資料
        self.assertEqual(stories.lead("《》"), "")

    def test_numbers_must_not_conflict_but_one_side_may_add_detail(self):
        same = stories.score({"範例", "10", "營收"}, "範例", {"範例", "10", "38%", "營收"}, "範例")  # i18n-ok 測試資料
        clash = stories.score({"範例", "10", "營收"}, "範例", {"範例", "11", "營收"}, "範例")  # i18n-ok 測試資料
        self.assertGreater(same, 0)
        self.assertEqual(clash, 0)

    def test_a_site_series_does_not_chain_through_a_portal_copy(self):  # gate F2
        first = "《強勢美股特報》AAA,BBB,CCC,DDD等10檔"  # i18n-ok 測試資料
        a = self.news(first, "a.example.test", hours=5)
        b = self.news(first, "portal.example.test", hours=4)  # 入口網站轉載：跟 a 合併
        self.assertEqual(self.story(a), self.story(b))
        c = self.news("《強勢美股特報》AAA,EEE,FFF,GGG等10檔", "a.example.test", hours=1)  # i18n-ok 同站的下一期
        self.assertNotEqual(self.story(c), self.story(a))
        self.assertFalse(self.index.join_story(c, self.story(a), source="a.example.test"))  # 寫入前再查一次
        self.assertTrue(self.index.join_story(c, self.story(a)))  # 沒給網站時照舊

    def test_reports_more_than_a_day_apart_stay_apart(self):
        a = self.news(WIRE, "a.example.test", hours=30)
        b = self.news(WIRE, "b.example.test", hours=1)
        self.assertNotEqual(self.story(a), self.story(b))

    def test_unknown_time_or_short_title_is_not_matched(self):
        a = self.news(WIRE, "a.example.test")
        b = ingest.from_text(self.app, {"text": "時間不明的範例內容。", "title": WIRE, "url": "https://b.example.test/x"})["id"]  # i18n-ok 測試資料
        c = self.news("營收", "c.example.test")  # i18n-ok 測試資料
        d = self.news("營收", "d.example.test")  # i18n-ok 測試資料
        self.assertNotEqual(self.story(a), self.story(b))
        self.assertNotEqual(self.story(c), self.story(d))
        self.assertEqual({r["item_id"] for r in self.rows("SELECT item_id FROM story_keys")}, {a})

    def test_pasted_text_without_a_url_uses_the_publisher(self):
        a = ingest.from_text(self.app, {"text": "貼上的範例內容一。", "title": WIRE, "publisher": "範例日報",  # i18n-ok 測試資料
                                        "published_at": ledger.iso(ago(2))})["id"]
        b = self.news(WIRE, "b.example.test")
        self.assertEqual(self.story(a), self.story(b))

    def test_an_earlier_report_found_later_becomes_the_first_of_the_story(self):
        late = self.news(WIRE, "a.example.test", hours=1)
        early = self.news(WIRE, "b.example.test", hours=5)
        row = self.rows("SELECT first_item_id, first_published_at FROM stories WHERE id=?", self.story(late))[0]
        self.assertEqual(row["first_item_id"], early)
        self.assertEqual(ledger.parse_time(row["first_published_at"]), ago(5))

    def test_the_candidate_cap_is_respected(self):
        far = self.news(WIRE, "a.example.test", hours=10)
        self.news(OTHER, "b.example.test", hours=2)  # 時間最接近，但不是同一件事
        with mock.patch.object(stories, "MAX_CANDIDATES", 1):
            new = self.news(WIRE, "c.example.test", hours=1)
        self.assertNotEqual(self.story(new), self.story(far))
        meta = self.app.lib.ws(new).load("paper")["meta"]
        self.assertEqual(stories.link(self.index, new, meta), self.story(far))  # 沒有上限時找得到
        self.assertEqual(self.story(new), self.story(far))

    def test_an_item_already_grouped_is_not_moved(self):
        a = self.news(WIRE, "a.example.test")
        b = self.news(WIRE, "b.example.test")
        c = self.news(OTHER, "c.example.test")
        self.assertFalse(self.index.join_story(b, self.story(c)))  # b 已經跟 a 在一起
        self.assertEqual(self.story(b), self.story(a))
        self.assertTrue(self.index.join_story(c, self.story(a)))
        self.assertFalse(self.index.join_story(c, self.story(a)))  # 已經在裡面
        self.assertFalse(self.index.join_story("missing", self.story(a)))
        self.assertFalse(self.index.join_story(c, "S-missing"))

    def test_a_database_error_does_not_block_the_import(self):
        with mock.patch.object(stories, "link", side_effect=sqlite3.OperationalError("locked /secret/path")), \
                self.assertLogs("easyread.stories", "WARNING") as logs:
            a = self.news(WIRE, "a.example.test")
        self.assertTrue(self.index.story_of(a))
        self.assertIn("OperationalError", logs.output[0])
        self.assertNotIn("secret", logs.output[0])


class CountOnce(StoryTest):
    def test_one_per_story_keeps_the_first_of_each_story(self):
        a = self.news(WIRE, "a.example.test")
        b = self.news(WIRE, "b.example.test")
        c = self.news(OTHER, "c.example.test")
        self.assertEqual(self.index.one_per_story([b, c, a, "no-story", "no-story"]), [b, c, "no-story"])
        self.assertEqual(self.index.stories_of([a, b, "no-story"]), {a: self.story(a), b: self.story(a)})
        self.assertEqual(self.index.one_per_story([]), [])

    def test_merging_keeps_ledger_judgments_on_their_own_items(self):
        a = self.item("high", title=WIRE)
        judged = [(r["id"], r["payload"]) for r in self.rows("SELECT id, payload FROM ledger WHERE kind='judgment'")]
        self.assertTrue(judged)
        b = self.news(WIRE, "b.example.test")
        # a 沒有網址、沒有來源：不記特徵，b 不會自動合進去；直接合併，看帳本有沒有被動到
        self.assertNotEqual(self.story(a), self.story(b))
        self.assertTrue(self.index.join_story(b, self.story(a)))
        self.assertEqual([(r["id"], r["payload"]) for r in self.rows("SELECT id, payload FROM ledger WHERE kind='judgment'")], judged)
        self.assertEqual(self.index.verify()["broken"], [])


class TodayStories(StoryTest):
    def rate(self, importance: str, ents=None):
        counts = self.triage_round(self.answer(entities=ents or [rated("@範例科技", importance)], theses=[], points=[]))
        self.assertGreaterEqual(counts["done"], 1)

    def test_one_event_from_several_sites_is_listed_once_with_its_sources(self):
        a = self.news(WIRE, "a.example.test", hours=3, publisher="範例通訊社")  # i18n-ok 測試資料
        self.rate("mid")
        b = self.news(WIRE, "b.example.test", hours=1, publisher="範例入口網")  # i18n-ok 測試資料
        self.rate("high")
        c = self.news(OTHER, "c.example.test", hours=2)
        self.rate("mid")
        out = self.build()
        self.assertEqual([i["id"] for i in out["items"]], [b, c])  # 顯示重要度高的那則
        self.assertEqual([s["id"] for s in out["items"][0]["sources"]], [a, b])  # 依時間
        self.assertEqual([s["publisher"] for s in out["items"][0]["sources"]], ["範例通訊社", "範例入口網"])  # i18n-ok 測試資料
        self.assertEqual(out["items"][0]["sources"][0]["reader_url"], f"/read/{a}")
        self.assertEqual([s["id"] for s in out["items"][1]["sources"]], [c])
        self.assertEqual(out["counts"]["high"], 1)
        self.assertEqual(out["counts"]["mid"], 1)  # a 合進 b 了，不另算
        self.assertEqual(out["total"], 2)
        self.assertEqual(self.exposed(), {b, c})  # 只有顯示了 AI 看法的那則算揭露

    def test_a_story_matches_an_entity_filter_through_any_of_its_reports(self):
        other = self.ents.create({"type": "company", "name": "範例銀行"})["id"]  # i18n-ok 測試資料
        a = self.news(WIRE, "a.example.test", hours=3)
        self.rate("mid", [rated("@範例銀行", "mid")])  # i18n-ok 測試資料
        b = self.news(WIRE, "b.example.test", hours=1)
        self.rate("high")
        out = self.build(entity=other)
        self.assertEqual([i["id"] for i in out["items"]], [b])
        self.assertEqual({e["id"] for e in self.build()["entities"]}, {self.company, other})
        self.assertNotEqual(a, b)

    def test_pending_counts_every_report(self):
        self.news(WIRE, "a.example.test")
        self.news(WIRE, "b.example.test")
        out = self.build(importance="none")
        self.assertEqual(out["pending"], 2)
        self.assertEqual(len(out["items"]), 1)
        self.assertEqual(len(out["items"][0]["sources"]), 2)

