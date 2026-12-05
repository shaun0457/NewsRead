"""Ticket 22：X 貼文匯入。網址辨識、三個服務依序備援（FxTwitter → vxTwitter → 官方 oEmbed）、欄位的防呆、
接進 ingest 之後的建立、重複、手動貼過全文、全部失敗時的錯誤。fixture 都是編的範例內容。"""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest import mock

from easyread import fetch, ingest, xpost
from tests.doubles import FakeResponse, fixture
from tests.test_ingest import make_app

POST = "https://x.com/example_desk/status/1890000000000000001"


def opts(*steps):
    from tests.doubles import FakeTransport
    return {"transport": FakeTransport(*steps), "budget": fetch.Budget(), "sleep": lambda s: None}


class MatchTest(unittest.TestCase):
    def test_post_urls(self):
        for url, want in [
            (POST, ("example_desk", "1890000000000000001")),
            ("https://twitter.com/Example_Desk/status/123", ("Example_Desk", "123")),
            ("https://mobile.twitter.com/example/status/123/photo/1", ("example", "123")),
            ("https://www.x.com/example/statuses/123?s=20&t=abc", ("example", "123")),
            ("https://x.com/i/status/123", ("", "123")),
            ("https://x.com/i/web/status/123", ("", "123")),
        ]:
            self.assertEqual(xpost.match(url), want, url)

    def test_other_urls(self):
        for url in ["https://x.com/example", "https://x.com/example/likes", "https://x.com/example/status/abc",
                    "https://news.example.com/example/status/123", "https://x.com.example.com/a/status/1",
                    "https://x.com/a_name_that_is_too_long/status/1"]:
            self.assertIsNone(xpost.match(url), url)


class GetTest(unittest.TestCase):
    def test_fxtwitter_gives_text_author_time_and_quote(self):
        o = opts(fixture("x-fx.json"))
        post = xpost.get("example_desk", "1890000000000000001", **o)
        self.assertEqual(o["transport"].requests[0]["url"], "https://api.fxtwitter.com/example_desk/status/1890000000000000001")
        self.assertEqual((post["handle"], post["name"], post["via"], post["url"]),
                         ("example_desk", "Example Desk", "api.fxtwitter.com", POST))
        self.assertEqual(post["published_at"], "2026-11-10T05:30:00+00:00")
        self.assertEqual(post["quote"]["handle"], "other_desk")
        self.assertEqual(xpost.paragraphs(post), [
            "(Example) The central bank kept its policy rate at 2.0%.",
            "It said inflation is cooling but rents are still rising.",
            "↪ @other_desk: (Example) Rate decision due at 13:30 local time."])
        self.assertEqual(xpost.title(post), "(Example) The central bank kept its policy rate at 2.0%.")

    def test_falls_back_to_vxtwitter_then_oembed(self):
        o = opts(FakeResponse(status=404), fixture("x-vx.json"))
        post = xpost.get("", "1890000000000000001", **o)
        self.assertEqual([r["url"] for r in o["transport"].requests],
                         ["https://api.fxtwitter.com/i/status/1890000000000000001",
                          "https://api.vxtwitter.com/i/status/1890000000000000001"])
        self.assertEqual((post["via"], post["url"], post["quote"]), ("api.vxtwitter.com", POST, None))
        self.assertEqual(post["published_at"], "2026-11-10T05:30:00+00:00")

        o = opts(FakeResponse(status=404), FakeResponse(body="not json", headers={"Content-Type": "application/json"}),
                 fixture("x-oembed.json"))
        post = xpost.get("example_desk", "1890000000000000001", **o)
        self.assertTrue(o["transport"].requests[2]["url"].startswith(
            "https://publish.twitter.com/oembed?url=https%3A%2F%2Fx.com%2Fexample_desk%2Fstatus%2F1890000000000000001&"))
        self.assertEqual(post["via"], "publish.twitter.com")
        self.assertIsNone(post["published_at"], "oEmbed has only a date")
        self.assertEqual(post["published_raw"], "November 10, 2026")
        self.assertEqual(xpost.paragraphs(post), ["(Example) The central bank kept its policy rate at 2.0%.",
                                                  "Rents are still rising & so is food."])

    def test_all_services_failing_raises_the_last_error(self):
        o = opts(FakeResponse(status=404), FakeResponse(status=404), FakeResponse(status=403))
        with self.assertRaises(fetch.FetchError) as e:
            xpost.get("example_desk", "1", **o)
        self.assertEqual(e.exception.kind, "blocked")
        o = opts(*[FakeResponse(body='{"code": 404}', headers={"Content-Type": "application/json"}) for _ in range(3)])
        with self.assertRaises(fetch.FetchError) as e:
            xpost.get("example_desk", "1", **o)
        self.assertEqual(e.exception.kind, "upstream", "JSON without a post")

    def test_odd_fields_are_not_trusted(self):
        bad = {"tweet": {"text": "Hello", "author": {"screen_name": "bad name!", "name": "X"}, "created_timestamp": 1}}
        self.assertIsNone(xpost._from_fx(bad), "a handle that is not a handle")
        for ts in (True, "1794288600", -5, 10**12, None):
            post = xpost._from_fx({"tweet": {"text": "Hello", "author": {"screen_name": "ok"}, "created_timestamp": ts}})
            self.assertIsNone(post["published_at"], ts)
            self.assertEqual(post["name"], "ok", "no name: the handle")
        self.assertIsNone(xpost._from_fx({"tweet": {"text": "", "author": {"screen_name": "ok"}}}))
        self.assertIsNone(xpost._from_fx([]))
        self.assertIsNone(xpost._from_vx("x"))
        self.assertIsNone(xpost._from_oembed({"html": 5}))
        long = xpost._from_fx({"tweet": {"text": "y" * (xpost.MAX_TEXT + 10), "author": {"screen_name": "ok"}}})
        self.assertEqual(len(long["text"]), xpost.MAX_TEXT)
        self.assertEqual(len(xpost.title(long)), xpost.TITLE_CHARS)
        art = xpost._from_fx({"tweet": {"text": "", "author": {"screen_name": "ok"},
                                        "article": {"title": "A long post", "preview_text": "Its opening."}}})
        self.assertEqual(xpost.paragraphs(art), ["A long post", "Its opening."])


class IngestXTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        patcher = mock.patch.object(ingest.config, "load", lambda: {"auto_translate": True})
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_a_post_is_imported_once(self):
        app = make_app(self.root, fixture("x-fx.json"), fixture("x-fx.json"))
        r = ingest.handle(app, {"url": "https://twitter.com/example_desk/status/1890000000000000001?s=20"})
        self.assertEqual((r["status"], r["publisher"], r["time_source"], r["published_at"], r["url"], r["paragraphs"]),
                         ("created", "Example Desk (@example_desk)", "metadata", "2026-11-10T05:30:00+00:00", POST, 3))
        meta = app.lib.ws(r["id"]).load("paper")["meta"]
        self.assertEqual((meta["x_author"], meta["x_via"]), ("example_desk", "api.fxtwitter.com"))
        again = ingest.handle(app, {"url": POST})
        self.assertEqual((again["id"], again["status"]), (r["id"], "unchanged"))

    def test_oembed_only_gives_an_unknown_time_with_the_date_kept(self):
        app = make_app(self.root, FakeResponse(status=404), FakeResponse(status=404), fixture("x-oembed.json"))
        r = ingest.handle(app, {"url": POST})
        self.assertEqual((r["status"], r["time_source"], r["published_raw"]), ("created", "unknown", "November 10, 2026"))

    def test_failure_says_why_and_keeps_an_earlier_import(self):
        app = make_app(self.root, *[FakeResponse(status=404)] * 3)
        with self.assertRaises(ingest.IngestError) as e:
            ingest.handle(app, {"url": POST})
        self.assertEqual(e.exception.kind, "not_found")
        self.assertIn("X", e.exception.message)
        app = make_app(self.root, fixture("x-fx.json"), *[FakeResponse(status=404)] * 3)
        first = ingest.handle(app, {"url": POST})
        kept = ingest.handle(app, {"url": POST})
        self.assertEqual((kept["id"], kept["status"], kept["refetch"]["kind"]), (first["id"], "exists", "not_found"))

    def test_a_manually_pasted_post_is_not_refetched(self):
        app = make_app(self.root)
        manual = ingest.handle(app, {"url": POST, "text": "(Example) Pasted by hand."})
        r = ingest.handle(app, {"url": "https://twitter.com/example_desk/status/1890000000000000001"})
        self.assertEqual((r["id"], r["status"], r["refetch"]["kind"]), (manual["id"], "exists", "manual"))
        self.assertEqual(app.fetch_options["transport"].requests, [])


if __name__ == "__main__":
    unittest.main()
