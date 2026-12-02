"""Ticket 19：新聞 RSS。解析、第一輪只拿最新幾則、不重複匯入、暫時性錯誤重試、各項上限、RSS 時間、API。"""
from __future__ import annotations

import sqlite3
import tempfile
import types
import unittest
from contextlib import closing
from pathlib import Path
from unittest import mock

from easyread import feeds, fetch, ingest
from easyread.library import Library
from tests.doubles import ApiTestCase, FakeResponse

FEED = "https://news.example.com/rss"


def rss(*items, title="Example Markets") -> str:
    body = "".join(f"<item><title>{t}</title><link>{link}</link>" + (f"<pubDate>{d}</pubDate>" if d else "") + "</item>"
                   for link, t, d in items)
    return f'<?xml version="1.0"?><rss version="2.0"><channel><title>{title}</title>{body}</channel></rss>'


def article(link: str, published: str | None = "2026-11-11T08:00:00+08:00") -> str:
    meta = f'<meta property="article:published_time" content="{published}">' if published else ""
    return (f"<html><head><title>Story at {link}</title>{meta}</head><body><article>"
            f"<p>This is the body of the story published at {link}, long enough to be kept.</p></article></body></html>")


class Routes:
    """依網址回應；值是 FakeResponse、例外，或回傳它們的函式。記下每次請求的網址。"""

    def __init__(self, routes: dict):
        self.routes = routes
        self.requests: list[str] = []

    def open(self, url, headers, timeout, max_redirects):
        self.requests.append(url)
        step = self.routes.get(url)
        if callable(step) and not isinstance(step, BaseException):
            step = step()
        if step is None:
            step = FakeResponse(status=404)
        if isinstance(step, BaseException):
            raise step
        if isinstance(step, str):
            ctype = "application/rss+xml" if step.lstrip().startswith("<?xml") else "text/html; charset=utf-8"
            step = FakeResponse(body=step, headers={"Content-Type": ctype})
        step.url = step.url or url
        return step


class FakeJobs:
    def enqueue(self, ws, **kw):
        pass


def make_app(root: Path, routes: Routes):
    return types.SimpleNamespace(lib=Library(root / "lib"), ledger_path=root / "newsread.sqlite3", jobs=FakeJobs(),
                                 fetch_options={"transport": routes, "budget": fetch.Budget(), "sleep": lambda s: None})


class FeedTestCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        patcher = mock.patch.object(ingest.config, "load", lambda: {"auto_translate": False})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.routes = Routes({})
        self.app = make_app(self.root, self.routes)

    def links(self, n: int, start: int = 0) -> list[str]:
        return [f"https://news.example.com/story/{i}" for i in range(start, start + n)]

    def serve(self, links: list[str], dates: list[str] | None = None):
        dates = dates or [f"Wed, 11 Nov 2026 {10 - i % 10:02d}:00:00 +0000" for i in range(len(links))]
        self.routes.routes[FEED] = rss(*[(link, f"Story {i}", d) for i, (link, d) in enumerate(zip(links, dates))])
        for link in links:
            self.routes.routes.setdefault(link, article(link))

    def add(self, url: str = FEED) -> dict:
        return feeds.api_post(self.app, feeds.PREFIX, {"url": url})["feed"]

    def article_requests(self) -> list[str]:
        return [u for u in self.routes.requests if u != FEED]

    def seen(self) -> list[tuple]:
        with closing(sqlite3.connect(self.app.ledger_path)) as db:
            return db.execute("SELECT link, done, attempts, result FROM feed_seen ORDER BY link").fetchall()


class ParseTest(unittest.TestCase):
    def test_rss_atom_and_rdf(self):
        r = feeds.parse(rss(("https://a.example.com/1", "One", "Wed, 11 Nov 2026 08:00:00 +0800"),
                            ("javascript:alert(1)", "Bad", None)).encode())
        self.assertEqual(r["title"], "Example Markets")
        self.assertEqual(r["entries"], [{"link": "https://a.example.com/1", "title": "One", "published": "2026-11-11T08:00:00+08:00"}])
        atom = ('<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom news</title><entry><title>A</title>'
                '<link rel="self" href="https://a.example.com/self"/><link href="https://a.example.com/a"/>'
                "<updated>2026-11-11T01:00:00Z</updated></entry></feed>")
        self.assertEqual(feeds.parse(atom.encode())["entries"],
                         [{"link": "https://a.example.com/a", "title": "A", "published": "2026-11-11T01:00:00+00:00"}])
        rdf = ('<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/">'
               '<channel><title>RDF news</title></channel><item><title>R</title><link>https://a.example.com/r</link></item></rdf:RDF>')
        self.assertEqual(feeds.parse(rdf.encode())["entries"][0]["link"], "https://a.example.com/r")

    def test_times_without_a_zone_are_not_used(self):
        r = feeds.parse(rss(("https://a.example.com/1", "One", "2026-11-11 08:00")).encode())
        self.assertIsNone(r["entries"][0]["published"])

    def test_not_a_feed(self):
        for body in (b"<html><body>hi</body></html>", b"not xml at all", b"<?xml version='1.0'?><other/>",
                     b'<!DOCTYPE rss [<!ENTITY a "aaaa">]><rss><channel><title>&a;</title></channel></rss>'):
            with self.assertRaises(feeds.FeedError) as ctx:
                feeds.parse(body)
            self.assertEqual(ctx.exception.kind, "bad_feed")

    def test_entries_are_capped(self):
        with mock.patch.object(feeds, "MAX_ENTRIES", 3):
            r = feeds.parse(rss(*[(f"https://a.example.com/{i}", str(i), None) for i in range(10)]).encode())
        self.assertEqual(len(r["entries"]), 3)


class PollTest(FeedTestCase):
    def test_first_round_takes_only_the_newest_then_only_new_ones(self):
        links = self.links(4)
        self.serve(links)
        self.add()
        with mock.patch.object(feeds, "FIRST_POLL_NEW", 2):
            out = feeds.run(self.app)
        self.assertEqual((out["imported"], out["failed"]), (2, 0))
        self.assertEqual(self.article_requests(), links[:2], "newest two (by pubDate)")
        self.assertEqual([r[3] for r in self.seen()], ["created", "created", "skipped", "skipped"])
        self.routes.requests.clear()
        new = self.links(1, start=10)
        self.serve(new + links)
        out = feeds.run(self.app)
        self.assertEqual(out["imported"], 1)
        self.assertEqual(self.article_requests(), new, "seen links are not fetched again")

    def test_items_already_in_the_library_are_not_fetched_again(self):
        links = self.links(2)
        self.serve(links)
        ingest.from_url(self.app, links[0])
        self.routes.requests.clear()
        self.add()
        feeds.run(self.app)
        self.assertEqual(self.article_requests(), [links[1]])
        self.assertIn((links[0], 1, 1, "exists"), self.seen())

    def test_transient_errors_retry_up_to_the_limit_and_others_do_not(self):
        links = self.links(2)
        self.serve(links)
        self.routes.routes[links[0]] = lambda: fetch.FetchError("timeout")
        self.routes.routes[links[1]] = "<html><body><nav>menu only</nav></body></html>"  # no_text：不重試
        self.add()
        for _ in range(feeds.MAX_LINK_ATTEMPTS + 2):
            feeds.run(self.app)
        self.assertEqual(self.article_requests().count(links[0]), feeds.MAX_LINK_ATTEMPTS * (fetch.DEFAULT.retries + 1),
                         "fetch also retries inside each attempt")
        self.assertEqual(self.article_requests().count(links[1]), 1)
        self.assertEqual(self.seen(), [(links[0], 1, feeds.MAX_LINK_ATTEMPTS, "timeout"), (links[1], 1, 1, "no_text")])

    def test_each_round_imports_at_most_the_cap_across_feeds(self):
        other = "https://other.example.com/feed"
        a, b = self.links(3), self.links(3, start=20)
        self.serve(a)
        self.routes.routes[other] = rss(*[(link, "x", None) for link in b])
        for link in b:
            self.routes.routes[link] = article(link)
        self.add()
        feeds.api_post(self.app, feeds.PREFIX, {"url": other})
        with mock.patch.object(feeds, "MAX_NEW_PER_ROUND", 4):
            self.assertEqual(feeds.run(self.app)["imported"], 4)
            self.assertEqual(feeds.run(self.app)["imported"], 2, "the rest come in the next round")

    def test_a_round_stops_at_its_time_budget(self):
        self.serve(self.links(3))
        self.add()
        ticks = iter([0.0, 0.0, 0.0])  # 開始、第一個 feed、第一則；之後時間就到了
        out = feeds.run(self.app, clock=lambda: next(ticks, 10_000.0))
        self.assertEqual(out["imported"], 1)

    def test_feed_status_records_failures_and_clears_them(self):
        self.serve(self.links(1))
        feed = self.add()
        self.routes.routes[FEED] = lambda: fetch.FetchError("timeout")
        feeds.run(self.app)
        feeds.run(self.app)
        got = feeds.api_get(self.app, feeds.PREFIX)["feeds"][0]
        self.assertEqual((got["failures"], got["error"], got["error_message"]), (2, "timeout", fetch.FetchError("timeout").message))
        self.assertIsNone(got["last_success"])
        self.assertIsNotNone(got["next_at"])
        self.serve(self.links(1))
        feeds.run(self.app)
        got = feeds.store(self.app).get(feed["id"])
        self.assertEqual((got["failures"], got["error"]), (0, None))
        self.assertIsNotNone(got["last_success"])

    def test_the_rss_time_is_used_only_when_the_page_has_none(self):
        links = self.links(2)
        self.serve(links, dates=["Wed, 11 Nov 2026 03:00:00 +0000", "Wed, 11 Nov 2026 02:00:00 +0000"])
        self.routes.routes[links[1]] = article(links[1], published=None)
        self.add()
        feeds.run(self.app)
        metas = {}
        for link in links:
            ws = ingest._existing(self.app, ingest.normalize(link))
            metas[link] = ws.load("paper")["meta"]
        self.assertEqual((metas[links[0]]["time_source"], metas[links[0]]["published_at"]), ("metadata", "2026-11-11T08:00:00+08:00"))
        self.assertEqual((metas[links[1]]["time_source"], metas[links[1]]["published_at"]), ("rss", "2026-11-11T02:00:00+00:00"))

    def test_seen_links_are_pruned(self):
        self.serve(self.links(5))
        self.add()
        with mock.patch.object(feeds, "MAX_SEEN", 3):
            feeds.run(self.app)
        self.assertEqual(len(self.seen()), 3)

    def test_rounds_do_not_overlap(self):
        self.serve(self.links(1))
        self.add()
        with feeds._RUN_LOCK:
            self.assertEqual(feeds.run(self.app), {"skipped": True})

    def test_a_broken_import_does_not_stop_the_round(self):
        links = self.links(2)
        self.serve(links)
        self.add()
        real = ingest.from_url
        calls = []

        def flaky(app, link, feed_time=None):
            calls.append(link)
            if link == links[0]:
                raise OSError("disk")
            return real(app, link, feed_time=feed_time)
        with mock.patch.object(ingest, "from_url", flaky):
            out = feeds.run(self.app)
        self.assertEqual((out["imported"], calls), (1, links))
        self.assertIn((links[0], 0, 1, "internal"), self.seen())


class ApiTest(ApiTestCase, FeedTestCase):
    def make_app(self):
        FeedTestCase.setUp(self)
        return vars(self.app)

    def setUp(self):
        ApiTestCase.setUp(self)

    def test_add_list_retry_remove(self):
        self.serve(self.links(2))
        status, data = self.post(feeds.PREFIX, {"url": FEED})
        self.assertEqual((status, data["feed"]["title"], data["entries"]), (200, "Example Markets", 2))
        fid = data["feed"]["id"]
        self.assertEqual(self.post(feeds.PREFIX, {"url": FEED})[1]["kind"], "exists")
        status, data = self.get(feeds.PREFIX)
        self.assertEqual((status, [f["id"] for f in data["feeds"]], data["interval"]), (200, [fid], feeds.INTERVAL))
        status, data = self.post(f"{feeds.PREFIX}/{fid}/retry")
        self.assertEqual((status, data["imported"]), (200, 2))
        self.assertIsNotNone(data["feed"]["last_success"])
        self.assertEqual(self.post(f"{feeds.PREFIX}/{fid}/remove")[0], 200)
        self.assertEqual(self.post(f"{feeds.PREFIX}/{fid}/retry")[0], 404)
        self.assertEqual(self.get(feeds.PREFIX)[1]["feeds"], [])

    def test_bad_input(self):
        self.routes.routes["https://news.example.com/page"] = article("x")
        cases = [({"url": ""}, 400, "bad_input"), ({"url": "ftp://news.example.com/rss"}, 400, "bad_input"),
                 ({"url": "https://news.example.com/page"}, 400, "bad_feed"),
                 ({"url": "https://news.example.com/missing"}, 400, "not_found"), (["x"], 400, "bad_input")]
        for body, code, kind in cases:
            status, data = self.post(feeds.PREFIX, body)
            self.assertEqual((status, data.get("kind")), (code, kind), body)
        self.assertEqual(self.post(feeds.PREFIX, {"url": FEED}, token="wrong")[0], 403)
        self.assertEqual(self.post(f"{feeds.PREFIX}/nope/explode")[0], 404)

    def test_the_list_is_capped(self):
        self.serve(self.links(1))
        with mock.patch.object(feeds, "MAX_FEEDS", 1):
            self.assertEqual(self.post(feeds.PREFIX, {"url": FEED})[0], 200)
            self.routes.routes["https://other.example.com/feed"] = rss()
            status, data = self.post(feeds.PREFIX, {"url": "https://other.example.com/feed"})
        self.assertEqual((status, data["kind"]), (400, "too_many"))


if __name__ == "__main__":
    unittest.main()
